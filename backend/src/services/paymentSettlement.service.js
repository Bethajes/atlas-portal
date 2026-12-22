/**
 * Canonical payment settlement and manual finance review.
 *
 * All invoice balance changes go through this service. A payment only becomes
 * settled after an authorized finance officer reviews documentary evidence or
 * a configured provider adapter returns an authoritative verification result.
 * Every action is recorded in PaymentEvent; financial rows are never deleted.
 */

const crypto = require('crypto');
const prisma = require('./prisma');
const logAction = require('../utils/audit');
const { sendNotification } = require('./notification.service');
const {
  SETTLED_PAYMENT_STATUSES,
  REVIEWABLE_PAYMENT_STATUSES,
  PAYMENT_CURRENCY,
  MONEY_EPSILON,
  isSettledPaymentStatus,
  isReviewablePaymentStatus,
  roundMoney,
} = require('./finance.constants');

class PaymentSettlementError extends Error {
  constructor(statusCode, message, code = 'PAYMENT_SETTLEMENT_ERROR') {
    super(message);
    this.name = 'PaymentSettlementError';
    this.statusCode = statusCode;
    this.status = statusCode;
    this.code = code;
  }
}

function newReference(prefix) {
  return `${prefix}-${crypto.randomUUID()}`;
}

function newReceiptNumber() {
  return `RCP-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function cleanNote(value, max = 1000) {
  if (value === undefined || value === null) return null;
  const text = String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (!text) return null;
  return text.slice(0, max);
}

async function lockInvoice(tx, invoiceId) {
  // Serialize balance changes for one invoice. This prevents two concurrent
  // verifications from both reading the same outstanding balance.
  await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "id" = ${invoiceId} FOR UPDATE`;
}

async function syncSemesterRegistration(tx, invoice) {
  const aggregate = await tx.invoice.aggregate({
    where: {
      studentId: invoice.studentId,
      semesterId: invoice.semesterId,
    },
    _sum: { dueAmount: true },
  });
  const outstanding = roundMoney(aggregate._sum.dueAmount || 0);
  await tx.semesterRegistration.updateMany({
    where: {
      studentId: invoice.studentId,
      semesterId: invoice.semesterId,
    },
    data: { isPaid: outstanding <= MONEY_EPSILON },
  });
}

/**
 * Recompute an invoice from its settled payments. Discounts are applied to the
 * gross total before subtracting settled money, so a discounted invoice is not
 * accidentally reopened after a full payment.
 */
async function recomputeInvoiceSettlement(tx, invoiceId, now = new Date()) {
  await lockInvoice(tx, invoiceId);

  const invoice = await tx.invoice.findUnique({
    where: { id: invoiceId },
    include: {
      payment: {
        select: { id: true, amount: true, status: true },
      },
    },
  });
  if (!invoice) {
    throw new PaymentSettlementError(404, 'Invoice not found', 'INVOICE_NOT_FOUND');
  }

  const paidAmount = roundMoney(
    invoice.payment
      .filter((payment) => SETTLED_PAYMENT_STATUSES.includes(payment.status))
      .reduce((sum, payment) => sum + Number(payment.amount || 0), 0)
  );
  const discountAmount = roundMoney(invoice.discountAmount || 0);
  // applyOverdueIfNeeded records the 5% late fee on the invoice. Recompute must
  // preserve it, otherwise any later verification would erase the fee.
  const lateFeeAmount = invoice.lateFeeApplied
    ? roundMoney(Number(invoice.totalAmount || 0) * 0.05)
    : 0;
  const netTotal = Math.max(
    roundMoney(roundMoney(invoice.totalAmount) - discountAmount + lateFeeAmount),
    0
  );
  const dueAmount = Math.max(roundMoney(netTotal - paidAmount), 0);

  let status = 'PENDING';
  if (dueAmount <= MONEY_EPSILON) status = 'PAID';
  else if (invoice.dueDate && new Date(invoice.dueDate) < now) status = 'OVERDUE';

  const updated = await tx.invoice.update({
    where: { id: invoiceId },
    data: {
      paidAmount,
      dueAmount,
      status,
      updatedAt: now,
    },
  });

  await syncSemesterRegistration(tx, invoice);
  return updated;
}

async function notifyStudent(studentUserId, title, message, type, meta = {}) {
  if (!studentUserId) return;
  try {
    await sendNotification(studentUserId, title, message, type, meta);
  } catch (error) {
    console.error('Payment notification failed:', error.message);
  }
}

/**
 * Authorized manual review of a pending payment proof or bank reference.
 * decision: VERIFIED | REJECTED
 */
async function reviewPayment({
  paymentId,
  decision,
  notes,
  actor,
  ipAddress = null,
}) {
  if (!actor?.id) {
    throw new PaymentSettlementError(401, 'Authentication required', 'AUTH_REQUIRED');
  }
  if (!['VERIFIED', 'REJECTED'].includes(decision)) {
    throw new PaymentSettlementError(
      400,
      'decision must be VERIFIED or REJECTED',
      'INVALID_DECISION'
    );
  }

  const note = cleanNote(notes);
  if (decision === 'REJECTED' && !note) {
    throw new PaymentSettlementError(
      400,
      'A rejection reason is required',
      'REJECTION_REASON_REQUIRED'
    );
  }

  const initial = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: { id: true, invoiceId: true, studentId: true },
  });
  if (!initial) {
    throw new PaymentSettlementError(404, 'Payment not found', 'PAYMENT_NOT_FOUND');
  }
  if (!initial.invoiceId) {
    throw new PaymentSettlementError(
      400,
      'Payment is not linked to an invoice and cannot settle a balance',
      'PAYMENT_WITHOUT_INVOICE'
    );
  }

  const result = await prisma.$transaction(async (tx) => {
    await lockInvoice(tx, initial.invoiceId);

    const payment = await tx.payment.findUnique({
      where: { id: paymentId },
      include: {
        invoice: true,
        student: { select: { id: true, studentId: true, userId: true } },
      },
    });
    if (!payment) {
      throw new PaymentSettlementError(404, 'Payment not found', 'PAYMENT_NOT_FOUND');
    }
    if (payment.student?.userId === actor.id) {
      throw new PaymentSettlementError(
        403,
        'You cannot verify or reject your own payment',
        'SELF_APPROVAL_BLOCKED'
      );
    }

    if (isSettledPaymentStatus(payment.status)) {
      throw new PaymentSettlementError(
        409,
        'Payment has already been verified',
        'PAYMENT_ALREADY_SETTLED'
      );
    }
    if (!isReviewablePaymentStatus(payment.status)) {
      throw new PaymentSettlementError(
        409,
        `Payment cannot be reviewed from status ${payment.status}`,
        'INVALID_PAYMENT_TRANSITION'
      );
    }

    const now = new Date();

    if (decision === 'REJECTED') {
      const updated = await tx.payment.updateMany({
        where: { id: paymentId, status: { in: REVIEWABLE_PAYMENT_STATUSES } },
        data: {
          status: 'REJECTED',
          notes: note,
          verifiedAt: now,
          verifiedBy: actor.id,
          verificationMethod: 'MANUAL',
          updatedAt: now,
        },
      });
      if (updated.count !== 1) {
        throw new PaymentSettlementError(
          409,
          'Payment was already processed by another reviewer',
          'PAYMENT_ALREADY_PROCESSED'
        );
      }

      await tx.paymentEvent.create({
        data: {
          provider: 'MANUAL',
          eventType: 'MANUAL_REJECTION',
          transactionRef: payment.bankTransactionId || payment.referenceNumber || payment.reference,
          paymentId: payment.id,
          actorUserId: actor.id,
          status: 'ACCEPTED',
          amount: payment.amount,
          currency: payment.currency || PAYMENT_CURRENCY,
          message: note,
        },
      });

      const invoice = await recomputeInvoiceSettlement(tx, payment.invoiceId, now);
      const refreshed = await tx.payment.findUnique({
        where: { id: paymentId },
        include: { invoice: true },
      });

      return {
        decision,
        payment: refreshed,
        invoice,
        studentUserId: payment.student?.userId || null,
      };
    }

    // VERIFIED
    if (!(Number(payment.amount) > 0)) {
      throw new PaymentSettlementError(
        400,
        'Payment amount must be greater than zero',
        'INVALID_PAYMENT_AMOUNT'
      );
    }

    // Recompute first so the check uses the current outstanding balance rather
    // than a possibly stale Invoice.dueAmount.
    const currentInvoice = await recomputeInvoiceSettlement(tx, payment.invoiceId, now);
    if (Number(payment.amount) > Number(currentInvoice.dueAmount) + MONEY_EPSILON) {
      throw new PaymentSettlementError(
        400,
        `Payment amount ETB ${payment.amount} exceeds the outstanding balance ETB ${currentInvoice.dueAmount}`,
        'PAYMENT_EXCEEDS_BALANCE'
      );
    }

    const receiptNumber = payment.receiptNumber || newReceiptNumber();
    const updated = await tx.payment.updateMany({
      where: { id: paymentId, status: { in: REVIEWABLE_PAYMENT_STATUSES } },
      data: {
        status: 'SUCCESSFUL',
        notes: note ?? payment.notes,
        paymentDate: now,
        paidAt: now,
        verifiedAt: now,
        verifiedBy: actor.id,
        verificationMethod: 'MANUAL',
        receiptNumber,
        currency: payment.currency || PAYMENT_CURRENCY,
        updatedAt: now,
      },
    });
    if (updated.count !== 1) {
      throw new PaymentSettlementError(
        409,
        'Payment was already processed by another reviewer',
        'PAYMENT_ALREADY_PROCESSED'
      );
    }

    await tx.paymentEvent.create({
      data: {
        provider: 'MANUAL',
        eventType: 'MANUAL_VERIFICATION',
        transactionRef: payment.bankTransactionId || payment.referenceNumber || payment.reference,
        paymentId: payment.id,
        actorUserId: actor.id,
        status: 'ACCEPTED',
        amount: payment.amount,
        currency: payment.currency || PAYMENT_CURRENCY,
        message: note,
        processedAt: now,
      },
    });

    const invoice = await recomputeInvoiceSettlement(tx, payment.invoiceId, now);
    const refreshed = await tx.payment.findUnique({
      where: { id: paymentId },
      include: { invoice: true },
    });

    return {
      decision,
      payment: refreshed,
      invoice,
      studentUserId: payment.student?.userId || null,
    };
  });

  await logAction(
    actor.id,
    decision === 'VERIFIED' ? 'PAYMENT_VERIFIED' : 'PAYMENT_REJECTED',
    'Payment',
    {
      paymentId,
      invoiceId: result.invoice.id,
      amount: result.payment.amount,
      receiptNumber: result.payment.receiptNumber || null,
      notes: note,
    },
    ipAddress
  );

  if (decision === 'VERIFIED') {
    await notifyStudent(
      result.studentUserId,
      'Payment Verified',
      `Your payment of ETB ${result.payment.amount} for invoice ${result.invoice.invoiceNumber} has been verified. Receipt: ${result.payment.receiptNumber}.`,
      'SUCCESS',
      { link: '/payment' }
    );
  } else {
    await notifyStudent(
      result.studentUserId,
      'Payment Rejected',
      `Your payment proof for invoice ${result.invoice.invoiceNumber} was rejected.${note ? ` Reason: ${note}` : ''} Please contact the registrar's office.`,
      'WARNING',
      { link: '/payment' }
    );
  }

  return result;
}

/**
 * Record a manual cash/bank payment after finance has seen the money. This is
 * distinct from reviewing an uploaded proof, but both settle through the same
 * invoice recomputation and audit event path.
 */
async function recordManualPayment({
  invoiceId,
  amount,
  paymentMethod,
  transactionRef,
  notes,
  actor,
  ipAddress = null,
}) {
  if (!actor?.id) {
    throw new PaymentSettlementError(401, 'Authentication required', 'AUTH_REQUIRED');
  }
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    throw new PaymentSettlementError(
      400,
      'Payment amount must be a positive number',
      'INVALID_PAYMENT_AMOUNT'
    );
  }
  const note = cleanNote(notes);
  const cleanTransactionRef = cleanNote(transactionRef, 120);

  const result = await prisma.$transaction(async (tx) => {
    await lockInvoice(tx, invoiceId);
    const invoice = await tx.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        student: { select: { id: true, userId: true, studentId: true } },
        academicSemester: { select: { name: true } },
      },
    });
    if (!invoice) {
      throw new PaymentSettlementError(404, 'Invoice not found', 'INVOICE_NOT_FOUND');
    }
    if (invoice.student?.userId === actor.id) {
      throw new PaymentSettlementError(
        403,
        'You cannot record a payment for yourself',
        'SELF_APPROVAL_BLOCKED'
      );
    }

    // Ensure the outstanding balance is derived from settled payments before
    // testing the requested amount.
    const currentInvoice = await recomputeInvoiceSettlement(tx, invoiceId);
    const normalizedAmount = roundMoney(numericAmount);
    if (normalizedAmount > Number(currentInvoice.dueAmount) + MONEY_EPSILON) {
      throw new PaymentSettlementError(
        400,
        `Payment amount ETB ${normalizedAmount} exceeds the outstanding balance ETB ${currentInvoice.dueAmount}`,
        'PAYMENT_EXCEEDS_BALANCE'
      );
    }

    const now = new Date();
    const referenceNumber = cleanTransactionRef || newReference('REG');
    let payment;
    try {
      payment = await tx.payment.create({
        data: {
          id: crypto.randomUUID(),
          studentId: invoice.studentId,
          invoiceId,
          amount: normalizedAmount,
          reference: newReference('REG'),
          referenceNumber,
          bankTransactionId: cleanTransactionRef || null,
          provider: 'MANUAL',
          currency: PAYMENT_CURRENCY,
          paymentMethod: paymentMethod || 'CASH',
          status: 'SUCCESSFUL',
          paymentDate: now,
          paidAt: now,
          verifiedAt: now,
          verifiedBy: actor.id,
          verificationMethod: 'MANUAL',
          receiptNumber: newReceiptNumber(),
          notes: note,
          updatedAt: now,
        },
      });
    } catch (error) {
      if (error?.code === 'P2002') {
        throw new PaymentSettlementError(
          409,
          'A payment with this transaction reference already exists',
          'DUPLICATE_TRANSACTION_REFERENCE'
        );
      }
      throw error;
    }

    await tx.paymentEvent.create({
      data: {
        provider: 'MANUAL',
        eventType: 'MANUAL_PAYMENT_RECORDED',
        transactionRef: cleanTransactionRef || payment.referenceNumber,
        paymentId: payment.id,
        actorUserId: actor.id,
        status: 'ACCEPTED',
        amount: normalizedAmount,
        currency: PAYMENT_CURRENCY,
        message: note,
        processedAt: now,
      },
    });

    const invoiceAfter = await recomputeInvoiceSettlement(tx, invoiceId, now);
    return {
      payment,
      invoice: invoiceAfter,
      studentUserId: invoice.student?.userId || null,
    };
  });

  await logAction(
    actor.id,
    'PAYMENT_RECORDED',
    'Payment',
    {
      paymentId: result.payment.id,
      invoiceId,
      amount: result.payment.amount,
      transactionRef: result.payment.bankTransactionId,
      receiptNumber: result.payment.receiptNumber,
    },
    ipAddress
  );

  await notifyStudent(
    result.studentUserId,
    'Payment Recorded',
    `Your payment of ETB ${result.payment.amount} was recorded (receipt ${result.payment.receiptNumber}) for invoice ${result.invoice.invoiceNumber}. Outstanding balance: ETB ${result.invoice.dueAmount}.`,
    'SUCCESS',
    { link: '/payment' }
  );

  return result;
}

/**
 * Reverse a settled payment without deleting history. The payment row remains
 * and is marked REFUNDED; the invoice is recomputed from the remaining settled
 * payments so outstanding balances and clearance are restored.
 */
async function reversePayment({
  paymentId,
  reason,
  actor,
  ipAddress = null,
}) {
  if (!actor?.id) {
    throw new PaymentSettlementError(401, 'Authentication required', 'AUTH_REQUIRED');
  }
  const note = cleanNote(reason);
  if (!note) {
    throw new PaymentSettlementError(
      400,
      'A reversal reason is required',
      'REVERSAL_REASON_REQUIRED'
    );
  }

  const initial = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: { id: true, invoiceId: true, status: true },
  });
  if (!initial) {
    throw new PaymentSettlementError(404, 'Payment not found', 'PAYMENT_NOT_FOUND');
  }
  if (!initial.invoiceId) {
    throw new PaymentSettlementError(
      400,
      'Payment is not linked to an invoice and cannot be reversed',
      'PAYMENT_WITHOUT_INVOICE'
    );
  }

  const result = await prisma.$transaction(async (tx) => {
    await lockInvoice(tx, initial.invoiceId);
    const payment = await tx.payment.findUnique({
      where: { id: paymentId },
      include: {
        invoice: true,
        student: { select: { id: true, userId: true, studentId: true } },
      },
    });
    if (!payment) {
      throw new PaymentSettlementError(404, 'Payment not found', 'PAYMENT_NOT_FOUND');
    }
    if (!isSettledPaymentStatus(payment.status)) {
      throw new PaymentSettlementError(
        409,
        'Only a verified payment can be reversed',
        'PAYMENT_NOT_REVERSIBLE'
      );
    }
    if (payment.student?.userId === actor.id) {
      throw new PaymentSettlementError(
        403,
        'You cannot reverse your own payment',
        'SELF_APPROVAL_BLOCKED'
      );
    }

    const now = new Date();
    const combinedNotes = [payment.notes, `Reversal: ${note}`].filter(Boolean).join('\n');
    const updated = await tx.payment.updateMany({
      where: { id: paymentId, status: { in: SETTLED_PAYMENT_STATUSES } },
      data: {
        status: 'REFUNDED',
        notes: combinedNotes,
        verifiedAt: now,
        verifiedBy: actor.id,
        verificationMethod: 'MANUAL',
        updatedAt: now,
      },
    });
    if (updated.count !== 1) {
      throw new PaymentSettlementError(
        409,
        'Payment was already reversed by another user',
        'PAYMENT_ALREADY_REVERSED'
      );
    }

    await tx.paymentEvent.create({
      data: {
        provider: 'MANUAL',
        eventType: 'MANUAL_REVERSAL',
        transactionRef: payment.bankTransactionId || payment.referenceNumber || payment.reference,
        paymentId: payment.id,
        actorUserId: actor.id,
        status: 'ACCEPTED',
        amount: payment.amount,
        currency: payment.currency || PAYMENT_CURRENCY,
        message: note,
        processedAt: now,
      },
    });

    const invoice = await recomputeInvoiceSettlement(tx, payment.invoiceId, now);
    const refreshed = await tx.payment.findUnique({
      where: { id: paymentId },
      include: { invoice: true },
    });

    return {
      payment: refreshed,
      invoice,
      studentUserId: payment.student?.userId || null,
    };
  });

  await logAction(
    actor.id,
    'PAYMENT_REVERSED',
    'Payment',
    {
      paymentId,
      invoiceId: result.invoice.id,
      amount: result.payment.amount,
      reason: note,
    },
    ipAddress
  );

  await notifyStudent(
    result.studentUserId,
    'Payment Reversed',
    `A payment of ETB ${result.payment.amount} for invoice ${result.invoice.invoiceNumber} was reversed. Outstanding balance: ETB ${result.invoice.dueAmount}.`,
    'WARNING',
    { link: '/payment' }
  );

  return result;
}

module.exports = {
  PaymentSettlementError,
  lockInvoice,
  recomputeInvoiceSettlement,
  reviewPayment,
  recordManualPayment,
  reversePayment,
  newReference,
  newReceiptNumber,
  cleanNote,
};
