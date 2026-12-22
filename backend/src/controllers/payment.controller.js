const prisma = require('../services/prisma');
const crypto = require('crypto');
const { applyOverdueIfNeeded } = require('../utils/payment.utils');
const chapaService = require('../services/chapa.service');
const paymentService = require('../services/paymentService');
const awashService = require('../services/providers/awashService');
const { sendNotification, sendNotifications } = require('../services/notification.service');
const {
  DOCUMENT_CATEGORIES,
  registerDocument,
  toPublicDocumentUrl,
} = require('../services/documentAsset.service');
const {
  PaymentSettlementError,
  lockInvoice,
  recomputeInvoiceSettlement,
  reviewPayment,
  reversePayment,
} = require('../services/paymentSettlement.service');
const {
  ProviderVerificationError,
  verifyProviderPayment,
} = require('../services/paymentProvider.service');
const { verifyHmacSignature, hashPayload } = require('../services/providerSignature.service');
const {
  SETTLED_PAYMENT_STATUSES,
  PAYMENT_CURRENCY,
  MONEY_EPSILON,
  isSettledPaymentStatus,
  roundMoney,
  toWorkflowState,
} = require('../services/finance.constants');
const logAction = require('../utils/audit');

// ─── SHARED HELPERS ──────────────────────────────────────────
function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length) return forwarded.split(',')[0].trim();
  return req.ip || null;
}

function respondError(res, error, fallback = 'Payment operation failed') {
  const status =
    error?.statusCode ||
    (error?.code === 'P2002' ? 409 : 500);
  if (status >= 500) {
    console.error(fallback, error?.message || error);
  }
  return res.status(status).json({
    success: false,
    code: error?.code || null,
    message: status >= 500 ? fallback : error.message,
  });
}

function generateStudentReference() {
  return `ATL-${new Date().getFullYear()}-${crypto
    .randomBytes(4)
    .toString('hex')
    .toUpperCase()}`;
}

function generateInvoiceReference(studentId) {
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  return `${studentId}-${now.getFullYear()}-${mm}-${crypto
    .randomBytes(2)
    .toString('hex')
    .toUpperCase()}`;
}

async function loadActorNames(ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const users = await prisma.user.findMany({
    where: { id: { in: unique } },
    select: { id: true, name: true },
  });
  return new Map(users.map((user) => [user.id, user.name]));
}

function formatEvent(event, names) {
  return {
    id: event.id,
    provider: event.provider,
    eventType: event.eventType,
    transactionRef: event.transactionRef,
    status: event.status,
    amount: event.amount,
    currency: event.currency,
    message: event.message,
    receivedAt: event.receivedAt,
    processedAt: event.processedAt,
    actorName: event.actorUserId ? names.get(event.actorUserId) || null : null,
  };
}

async function formatAdminPayment(payment) {
  const names = await loadActorNames([
    payment.verifiedBy,
    ...(payment.paymentEvent || []).map((event) => event.actorUserId),
  ]);

  return {
    id: payment.id,
    studentName: payment.student?.user?.name ?? null,
    studentId: payment.student?.studentId ?? null,
    invoiceId: payment.invoice?.id ?? null,
    invoiceNumber: payment.invoice?.invoiceNumber ?? null,
    invoiceReference:
      payment.invoice?.referenceNumber ?? payment.invoice?.invoiceNumber ?? null,
    semesterName: payment.invoice?.academicSemester?.name ?? null,
    invoiceTotal: payment.invoice?.totalAmount ?? null,
    invoicePaid: payment.invoice?.paidAmount ?? null,
    invoiceDue: payment.invoice?.dueAmount ?? null,
    invoiceStatus: payment.invoice?.status ?? null,
    internalReference: payment.reference,
    referenceNumber: payment.referenceNumber || payment.reference,
    transactionRef: payment.bankTransactionId || payment.externalId || null,
    amount: payment.amount,
    currency: payment.currency || PAYMENT_CURRENCY,
    proofUrl: toPublicDocumentUrl(payment.proofUrl) || payment.proofUrl,
    paymentMethod: payment.paymentMethod,
    status: payment.status,
    workflowState: toWorkflowState(payment.status),
    notes: payment.notes,
    verificationMethod: payment.verificationMethod,
    verifiedAt: payment.verifiedAt,
    verifiedBy: payment.verifiedBy,
    verifiedByName: payment.verifiedBy ? names.get(payment.verifiedBy) || null : null,
    receiptNumber: payment.receiptNumber,
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt,
    history: (payment.paymentEvent || []).map((event) => formatEvent(event, names)),
  };
}

function reviewDecisionFromBody(body = {}) {
  const raw = String(body.decision || body.status || '').toUpperCase();
  if (['VERIFIED', 'APPROVED', 'SUCCESS', 'SUCCESSFUL'].includes(raw)) return 'VERIFIED';
  if (['REJECTED', 'REJECT', 'FAILED'].includes(raw)) return 'REJECTED';
  return null;
}

// ─── UNIFIED PROVIDER PAYMENT INITIALIZATION ─────────────────
// This legacy provider flow creates an unlinked payment intent for the
// ArifPay/Awash checkout page. It never changes invoice balances; only the
// invoice-backed provider/manual flows can settle tuition.
const initiateUnifiedPayment = async (req, res) => {
  try {
    const { amount, phoneNumber, provider } = req.body;
    const userId = req.user.id;

    if (!amount || Number(amount) <= 0) {
      return res.status(400).json({ success: false, message: 'Valid amount is required' });
    }
    if (!phoneNumber) {
      return res.status(400).json({ success: false, message: 'Phone number is required' });
    }
    if (!provider) {
      return res.status(400).json({ success: false, message: 'Payment provider is required' });
    }

    const student = await prisma.student.findUnique({ where: { userId } });
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student profile not found' });
    }

    const payment = await paymentService.initiate({
      studentId: student.id,
      amount,
      phoneNumber,
      provider,
    });

    return res.status(200).json({
      success: true,
      message: 'Payment initiated successfully',
      data: {
        reference: payment.reference,
        status: payment.status,
        amount: payment.amount,
        expiresAt: payment.expiresAt,
      },
    });
  } catch (error) {
    console.error('Unified Payment Initiation Error:', error.message);
    return respondError(res, error, 'Unable to initiate payment');
  }
};

// ─── UNIFIED PROVIDER PAYMENT STATUS ─────────────────────────
const getUnifiedPaymentStatus = async (req, res) => {
  try {
    const { reference } = req.params;
    if (!reference) {
      return res.status(400).json({ success: false, message: 'Reference is required' });
    }

    const student = await prisma.student.findUnique({
      where: { userId: req.user.id },
      select: { id: true },
    });
    const owned = await prisma.payment.findUnique({ where: { reference } });
    if (!owned || !student || owned.studentId !== student.id) {
      return res.status(404).json({ success: false, message: 'Payment not found' });
    }

    const payment = await paymentService.getStatus(reference);

    return res.status(200).json({
      success: true,
      data: {
        reference: payment.reference,
        status: payment.status,
        workflowState: toWorkflowState(payment.status),
        amount: payment.amount,
        currency: payment.currency || PAYMENT_CURRENCY,
        paidAt: payment.paidAt,
        provider: payment.provider,
      },
    });
  } catch (error) {
    console.error('Unified Payment Status Error:', error.message);
    return respondError(res, error, 'Unable to read payment status');
  }
};

// ─── AWASH / ARIFPAY WEBHOOK ─────────────────────────────────
// The webhook only proves that the caller knows the shared secret. A provider
// lookup is still required before any payment state changes.
const awashWebhook = async (req, res) => {
  try {
    const secret = process.env.ARIFPAY_WEBHOOK_SECRET;
    if (!secret) {
      return res.status(503).json({
        success: false,
        code: 'WEBHOOK_NOT_CONFIGURED',
        message: 'This payment webhook is not configured.',
      });
    }

    const signature = req.headers['x-arifpay-signature'] || req.headers['arifpay-signature'];
    if (!verifyHmacSignature(req.rawBody, signature, secret)) {
      console.warn('Rejected Awash webhook with invalid signature');
      return res.status(401).json({ success: false, message: 'Invalid webhook signature' });
    }

    const payload = req.body || {};
    const data = payload.data || payload;
    const reference = data.reference || data.tx_ref || data.transactionReference;
    const externalId = data.transactionId || data.id || data.externalId;
    if (!reference && !externalId) {
      return res.status(400).json({ success: false, message: 'Invalid webhook payload' });
    }

    const payment = await prisma.payment.findFirst({
      where: {
        OR: [
          ...(reference ? [{ reference: String(reference) }, { referenceNumber: String(reference) }] : []),
          ...(externalId ? [{ externalId: String(externalId) }] : []),
        ],
      },
      include: { invoice: true },
    });
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Reference not found' });
    }

    const eventId = String(payload.eventId || data.eventId || externalId || reference);
    const transactionRef = String(externalId || payment.externalId || reference);
    const occurredAt = payload.timestamp || data.timestamp || data.paidAt || data.createdAt || null;

    if (payment.invoiceId) {
      // Invoice-linked provider settlement requires a documented adapter that
      // returns the invoice reference, amount, and currency. None is configured
      // by default, so this fails closed instead of trusting the webhook body.
      const result = await verifyProviderPayment({
        paymentId: payment.id,
        provider: 'AWASH',
        eventId,
        transactionRef,
        occurredAt,
        actor: null,
        ipAddress: clientIp(req),
      });
      return res.status(200).json({
        success: true,
        idempotent: Boolean(result.idempotent),
        workflowState: result.payment ? toWorkflowState(result.payment.status) : null,
      });
    }

    // Unlinked provider intent: verify with the provider API before changing
    // status, and never touch invoice balances from this path.
    const alreadySettled = isSettledPaymentStatus(payment.status);
    if (alreadySettled) {
      return res.status(200).json({ success: true, idempotent: true });
    }

    const verification = await awashService.verifyTransaction(
      transactionRef || payment.externalId
    );
    if (!verification || verification.success !== true) {
      return res.status(200).json({ success: true, ignored: true });
    }
    if (
      verification.amount !== undefined &&
      Math.abs(roundMoney(verification.amount) - roundMoney(payment.amount)) > MONEY_EPSILON
    ) {
      return res.status(409).json({ success: false, message: 'Amount mismatch' });
    }
    if (
      verification.reference &&
      ![
        payment.reference,
        payment.referenceNumber,
        payment.externalId,
      ].filter(Boolean).includes(String(verification.reference))
    ) {
      return res.status(409).json({ success: false, message: 'Reference mismatch' });
    }
    if (
      verification.currency &&
      String(verification.currency).toUpperCase() !== PAYMENT_CURRENCY
    ) {
      return res.status(409).json({ success: false, message: 'Currency mismatch' });
    }

    const now = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.payment.updateMany({
        where: { id: payment.id, status: { in: ['PENDING', 'PROCESSING'] } },
        data: {
          status: 'SUCCESSFUL',
          paidAt: now,
          paymentDate: now,
          verifiedAt: now,
          verificationMethod: 'BANK_API',
          externalId: transactionRef || payment.externalId,
          currency: payment.currency || PAYMENT_CURRENCY,
          updatedAt: now,
        },
      });
      await tx.paymentEvent.create({
        data: {
          provider: 'AWASH',
          eventId,
          eventType: 'PROVIDER_WEBHOOK',
          transactionRef,
          paymentId: payment.id,
          status: 'PROCESSED',
          amount: payment.amount,
          currency: payment.currency || PAYMENT_CURRENCY,
          payloadHash: hashPayload({ reference, externalId }),
          processedAt: now,
        },
      });
    });

    return res.status(200).json({ success: true });
  } catch (error) {
    if (error instanceof ProviderVerificationError) {
      return respondError(res, error, 'Provider verification failed');
    }
    console.error('Awash Webhook Error:', error.message);
    return res.status(200).json({ success: false, message: 'Webhook ignored' });
  }
};

// ─── CHAPA PAYMENT INITIALIZATION ────────────────────────────
const initializeChapaPayment = async (req, res) => {
  try {
    const { amount } = req.body;
    const userId = req.user.id;

    if (!amount || isNaN(amount) || Number(amount) <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid amount' });
    }

    const student = await prisma.student.findUnique({
      where: { userId },
      include: { user: { select: { name: true, institutionalEmail: true } } },
    });
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student profile not found' });
    }

    const tx_ref = `ATLAS-${student.studentId}-${Date.now()}`;

    await prisma.studentPayment.create({
      data: {
        studentId: student.id,
        reference: tx_ref,
        amount: parseFloat(amount),
        status: 'PENDING',
        isPaid: false,
      },
    });

    const backendBase = process.env.BACKEND_URL
      ? process.env.BACKEND_URL.startsWith('http')
        ? process.env.BACKEND_URL
        : `${process.env.BACKEND_URL.includes('localhost') ? 'http://' : 'https://'}${process.env.BACKEND_URL}`
      : process.env.RENDER_EXTERNAL_URL || 'http://localhost:5000';
    const frontendBase = process.env.FRONTEND_URL
      ? process.env.FRONTEND_URL.startsWith('http')
        ? process.env.FRONTEND_URL
        : `${process.env.FRONTEND_URL.includes('localhost') ? 'http://' : 'https://'}${process.env.FRONTEND_URL}`
      : 'http://localhost:5173';

    const chapaData = {
      amount: String(amount),
      currency: 'ETB',
      email: student.user.institutionalEmail,
      first_name: student.firstName || student.user.name.split(' ')[0],
      last_name: student.user.name.split(' ')[1] || '',
      tx_ref,
      callback_url: `${backendBase}/api/payments/webhook`,
      return_url: `${frontendBase}/payment-status?tx_ref=${tx_ref}`,
      customization: {
        title: 'Tuition Fee Payment',
        description: 'Payment for New Generation University College Portal',
      },
    };

    const response = await chapaService.initializePayment(chapaData);
    if (response.status === 'success') {
      return res.status(200).json({
        success: true,
        checkout_url: response.data.checkout_url,
        tx_ref,
      });
    }
    throw new Error(response.message || 'Chapa initialization failed');
  } catch (error) {
    console.error('Initialize Chapa Payment Error:', error.message);
    return respondError(res, error, 'Unable to initialize Chapa payment');
  }
};

// ─── CHAPA WEBHOOK ───────────────────────────────────────────
// Raw-body HMAC. The body status is never trusted; the transaction is always
// re-verified against the Chapa API before StudentPayment is updated.
const chapaWebhook = async (req, res) => {
  try {
    const secret = process.env.CHAPA_WEBHOOK_SECRET;
    if (!secret) {
      return res.status(503).json({
        success: false,
        code: 'WEBHOOK_NOT_CONFIGURED',
        message: 'This payment webhook is not configured.',
      });
    }

    const signature =
      req.headers['x-chapa-signature'] || req.headers['chapa-signature'];
    if (!verifyHmacSignature(req.rawBody, signature, secret)) {
      console.warn('Rejected Chapa webhook with invalid signature');
      return res.status(401).json({ success: false, message: 'Invalid webhook signature' });
    }

    const { tx_ref } = req.body || {};
    if (!tx_ref) {
      return res.status(400).json({ success: false, message: 'No reference provided' });
    }

    const payment = await prisma.studentPayment.findUnique({
      where: { reference: String(tx_ref) },
    });
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Reference not found' });
    }
    if (payment.isPaid) {
      return res.status(200).json({ success: true, idempotent: true });
    }

    const verification = await chapaService.verifyTransaction(String(tx_ref));
    const verifiedData = verification?.data || {};
    const verified =
      verification?.status === 'success' &&
      String(verifiedData.status || '').toLowerCase() === 'success';

    if (!verified) {
      await prisma.studentPayment.updateMany({
        where: { id: payment.id, isPaid: false },
        data: { status: 'FAILED' },
      });
      return res.status(200).json({ success: true, verified: false });
    }

    if (
      verifiedData.amount !== undefined &&
      Math.abs(roundMoney(verifiedData.amount) - roundMoney(payment.amount)) > MONEY_EPSILON
    ) {
      return res.status(409).json({ success: false, message: 'Amount mismatch' });
    }
    if (verifiedData.currency && String(verifiedData.currency).toUpperCase() !== 'ETB') {
      return res.status(409).json({ success: false, message: 'Currency mismatch' });
    }
    if (verifiedData.tx_ref && String(verifiedData.tx_ref) !== String(tx_ref)) {
      return res.status(409).json({ success: false, message: 'Reference mismatch' });
    }

    await prisma.studentPayment.updateMany({
      where: { id: payment.id, isPaid: false },
      data: {
        status: 'SUCCESS',
        isPaid: true,
        paidAt: new Date(),
      },
    });

    return res.status(200).json({ success: true, verified: true });
  } catch (error) {
    console.error('Chapa Webhook Error:', error.message);
    return res.status(502).json({ success: false, message: 'Provider verification failed' });
  }
};

// ─── CHAPA PAYMENT STATUS ────────────────────────────────────
const getPaymentStatus = async (req, res) => {
  try {
    const { tx_ref } = req.params;

    const student = await prisma.student.findUnique({
      where: { userId: req.user.id },
      select: { id: true },
    });
    const payment = await prisma.studentPayment.findUnique({
      where: { reference: tx_ref },
      select: {
        studentId: true,
        status: true,
        isPaid: true,
        amount: true,
        paidAt: true,
      },
    });

    if (!payment || !student || payment.studentId !== student.id) {
      return res.status(404).json({ success: false, message: 'Payment not found' });
    }

    return res.status(200).json({
      success: true,
      status: payment.status,
      isPaid: payment.isPaid,
      amount: payment.amount,
      paidAt: payment.paidAt,
    });
  } catch (error) {
    console.error('Get Payment Status Error:', error.message);
    return respondError(res, error, 'Unable to read payment status');
  }
};

// ─── CREATE INVOICE + PENDING PAYMENT (student) ──────────────
const initiatePayment = async (req, res) => {
  try {
    const { semesterId } = req.body;
    if (!semesterId) {
      return res.status(400).json({ success: false, message: 'semesterId is required' });
    }
    const userId = req.user.id;
    const student = await prisma.student.findUnique({
      where: { userId },
      include: { program: true },
    });
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student profile not found' });
    }

    const feeStructure =
      (await prisma.feeStructure.findFirst({
        where: {
          programId: student.programId,
          semesterId,
          studyMode: student.studyMode || 'REGULAR',
        },
      })) ||
      (await prisma.feeStructure.findFirst({
        where: { programId: student.programId, semesterId },
      }));
    if (!feeStructure) {
      return res
        .status(404)
        .json({ success: false, message: 'No fee structure found for your program this semester' });
    }

    const result = await prisma.$transaction(async (tx) => {
      let invoice = await tx.invoice.findFirst({
        where: { studentId: student.id, semesterId },
      });
      if (!invoice) {
        const now = new Date();
        invoice = await tx.invoice.create({
          data: {
            id: crypto.randomUUID(),
            invoiceNumber: `INV-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
            studentId: student.id,
            semesterId,
            feeStructureId: feeStructure.id,
            totalAmount: feeStructure.totalFee,
            paidAmount: 0,
            dueAmount: feeStructure.totalFee,
            dueDate: new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000),
            status: 'PENDING',
            referenceNumber: generateInvoiceReference(student.studentId),
            updatedAt: now,
          },
        });
      }

      await lockInvoice(tx, invoice.id);
      const currentInvoice = await recomputeInvoiceSettlement(tx, invoice.id);
      if (Number(currentInvoice.dueAmount) <= MONEY_EPSILON) {
        throw new PaymentSettlementError(409, 'This invoice is already fully paid', 'INVOICE_ALREADY_PAID');
      }

      let payment = await tx.payment.findFirst({
        where: {
          invoiceId: invoice.id,
          studentId: student.id,
          status: { in: ['PENDING', 'PROCESSING'] },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (!payment) {
        const now = new Date();
        payment = await tx.payment.create({
          data: {
            id: crypto.randomUUID(),
            studentId: student.id,
            invoiceId: invoice.id,
            amount: currentInvoice.dueAmount,
            currency: PAYMENT_CURRENCY,
            reference: `PAY-${crypto.randomUUID()}`,
            referenceNumber: generateStudentReference(),
            provider: 'MANUAL',
            paymentMethod: 'BANK_TRANSFER',
            status: 'PENDING',
            notes: 'Reference generated for bank/telebirr payment',
            updatedAt: now,
          },
        });
      }

      return { payment, invoice: currentInvoice };
    });

    return res.status(201).json({
      success: true,
      message: 'Payment initiated. Use the reference number at your bank, then submit proof in the portal.',
      payment: {
        id: result.payment.id,
        referenceNumber: result.payment.referenceNumber,
        amount: result.payment.amount,
        currency: result.payment.currency,
        status: result.payment.status,
        workflowState: toWorkflowState(result.payment.status),
        invoiceNumber: result.invoice.invoiceNumber,
        invoiceDue: result.invoice.dueAmount,
      },
      instructions: {
        step1: `Note your reference number: ${result.payment.referenceNumber}`,
        step2: 'Pay the exact amount at Awash Bank, Telebirr, or another supported channel',
        step3: 'Keep the bank transaction ID and receipt image',
        step4: 'Upload the receipt and transaction ID in the portal',
        step5: 'Finance will verify the payment; it is not confirmed until then',
      },
    });
  } catch (error) {
    console.error('Initiate payment error:', error.message);
    return respondError(res, error, 'Unable to initiate payment');
  }
};

// ─── LEGACY STUDENT VERIFICATION — DISABLED ─────────────────
const verifyPayment = async (req, res) => {
  const supplied = req.body?.referenceNumber || req.body?.bankTransactionId;
  console.warn('Rejected disabled legacy student verification request', {
    referenceHash: supplied ? hashPayload(String(supplied)) : null,
  });
  return res.status(410).json({
    success: false,
    code: 'LEGACY_VERIFICATION_DISABLED',
    message:
      'Self-service bank verification is disabled. Submit your bank transaction reference and proof; a finance officer will verify the payment.',
  });
};

// ─── LEGACY PUBLIC WEBHOOK — DISABLED ────────────────────────
const paymentWebhook = async (req, res) => {
  const supplied = req.body?.referenceNumber || req.body?.bankTransactionId || req.body?.reference;
  console.warn('Rejected disabled legacy payment webhook request', {
    referenceHash: supplied ? hashPayload(String(supplied)) : null,
  });
  return res.status(410).json({
    success: false,
    code: 'LEGACY_WEBHOOK_DISABLED',
    message:
      'The legacy payment webhook is disabled. Use a signed provider webhook or manual finance verification.',
  });
};

// ─── GET MY INVOICES (student) ───────────────────────────────
const getMyInvoices = async (req, res) => {
  try {
    const student = await prisma.student.findUnique({ where: { userId: req.user.id } });
    if (!student) return res.status(404).json({ success: false, message: 'Student not found' });

    const invoices = await prisma.invoice.findMany({
      where: { studentId: student.id },
      include: { academicSemester: { select: { name: true } } },
      orderBy: { dueDate: 'desc' },
    });

    if (invoices.length === 0) return res.status(200).json({ success: true, invoices: [] });

    const processed = await Promise.all(
      invoices.map(async (inv) => {
        const updated = applyOverdueIfNeeded(inv);
        if (updated.status !== inv.status || updated.dueAmount !== inv.dueAmount) {
          await prisma.invoice.update({
            where: { id: inv.id },
            data: {
              status: updated.status,
              dueAmount: updated.dueAmount,
              lateFeeApplied: updated.lateFeeApplied,
              updatedAt: new Date(),
            },
          });
        }
        return {
          id: updated.id,
          invoiceNumber: updated.invoiceNumber,
          referenceNumber: updated.referenceNumber,
          totalAmount: updated.totalAmount,
          paidAmount: updated.paidAmount,
          dueAmount: updated.dueAmount,
          currency: PAYMENT_CURRENCY,
          dueDate: updated.dueDate,
          status: updated.status,
          semesterName: inv.academicSemester?.name ?? null,
        };
      })
    );

    return res.status(200).json({ success: true, invoices: processed });
  } catch (error) {
    console.error('Get my invoices error:', error.message);
    return respondError(res, error, 'Unable to load invoices');
  }
};

// ─── UPLOAD PAYMENT EVIDENCE (student) ───────────────────────
const uploadProof = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Proof image is required' });
    }

    const { invoiceId, paymentId, paymentMethod, transactionRef, notes } = req.body;
    if (!invoiceId) {
      return res.status(400).json({ success: false, message: 'invoiceId is required' });
    }

    const student = await prisma.student.findUnique({ where: { userId: req.user.id } });
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    const requestedAmount =
      req.body.amount === undefined || req.body.amount === ''
        ? null
        : Number(req.body.amount);
    if (requestedAmount !== null && (!Number.isFinite(requestedAmount) || requestedAmount <= 0)) {
      return res.status(400).json({ success: false, message: 'Payment amount must be positive' });
    }

    const proofUrl = `/uploads/receipts/${req.file.filename}`;
    const cleanTransactionRef =
      transactionRef === undefined || transactionRef === null
        ? null
        : String(transactionRef).trim().slice(0, 120) || null;

    const payment = await prisma.$transaction(async (tx) => {
      await lockInvoice(tx, invoiceId);
      const invoice = await tx.invoice.findFirst({
        where: { id: invoiceId, studentId: student.id },
      });
      if (!invoice) {
        throw new PaymentSettlementError(404, 'Invoice not found', 'INVOICE_NOT_FOUND');
      }

      const currentInvoice = await recomputeInvoiceSettlement(tx, invoice.id);
      if (requestedAmount !== null) {
        if (requestedAmount > Number(currentInvoice.dueAmount) + MONEY_EPSILON) {
          throw new PaymentSettlementError(
            400,
            `Payment amount ETB ${requestedAmount} exceeds the outstanding balance ETB ${currentInvoice.dueAmount}`,
            'PAYMENT_EXCEEDS_BALANCE'
          );
        }
      }

      let target = null;
      if (paymentId) {
        target = await tx.payment.findFirst({
          where: {
            id: paymentId,
            studentId: student.id,
            invoiceId: invoice.id,
          },
        });
        if (!target) {
          throw new PaymentSettlementError(404, 'Payment not found', 'PAYMENT_NOT_FOUND');
        }
        if (!['PENDING', 'PROCESSING'].includes(target.status)) {
          throw new PaymentSettlementError(
            409,
            'Only a pending payment can receive new evidence',
            'INVALID_PAYMENT_TRANSITION'
          );
        }
      } else {
        target = await tx.payment.findFirst({
          where: {
            invoiceId: invoice.id,
            studentId: student.id,
            status: { in: ['PENDING', 'PROCESSING'] },
          },
          orderBy: { createdAt: 'desc' },
        });
      }

      const data = {
        proofUrl,
        paymentMethod: paymentMethod || undefined,
        notes: notes ? String(notes).slice(0, 1000) : undefined,
        currency: PAYMENT_CURRENCY,
        updatedAt: new Date(),
      };
      if (cleanTransactionRef) data.bankTransactionId = cleanTransactionRef;
      if (requestedAmount !== null) data.amount = roundMoney(requestedAmount);

      if (target) {
        return tx.payment.update({ where: { id: target.id }, data });
      }

      return tx.payment.create({
        data: {
          id: crypto.randomUUID(),
          studentId: student.id,
          invoiceId: invoice.id,
          amount: requestedAmount !== null ? roundMoney(requestedAmount) : currentInvoice.dueAmount,
          currency: PAYMENT_CURRENCY,
          reference: `PAY-${crypto.randomUUID()}`,
          referenceNumber: generateStudentReference(),
          bankTransactionId: cleanTransactionRef || null,
          provider: 'MANUAL',
          paymentMethod: paymentMethod || 'BANK_TRANSFER',
          status: 'PENDING',
          proofUrl,
          notes: notes ? String(notes).slice(0, 1000) : null,
          updatedAt: new Date(),
        },
      });
    });

    try {
      await registerDocument({
        storagePath: proofUrl,
        category: DOCUMENT_CATEGORIES.PAYMENT_PROOF,
        ownerUserId: req.user.id,
        studentId: student.id,
        entityType: 'Payment',
        entityId: payment.id,
        uploadedBy: req.user.id,
        mimeType: req.file.mimetype,
        sizeBytes: req.file.size,
      });
    } catch (documentError) {
      // Keep the payment record; an unregistered file stays inaccessible
      // until metadata is repaired by an administrator.
      console.error('Payment proof registration failed:', documentError.message);
    }

    const reviewers = await prisma.user.findMany({
      where: { role: { in: ['ADMIN', 'REGISTRAR'] } },
      select: { id: true },
    });
    await sendNotifications(
      reviewers.map((reviewer) => reviewer.id),
      'Payment Proof Submitted',
      `${student.studentId} submitted payment evidence for invoice ${invoiceId}. Please verify it in Registrar Payments.`,
      'INFO',
      { link: '/registrar/payments' }
    );

    return res.status(201).json({
      success: true,
      message:
        'Payment evidence uploaded. The payment remains pending until a finance officer verifies it.',
      payment: {
        id: payment.id,
        referenceNumber: payment.referenceNumber,
        amount: payment.amount,
        currency: payment.currency,
        status: payment.status,
        workflowState: toWorkflowState(payment.status),
        proofUrl: toPublicDocumentUrl(payment.proofUrl) || payment.proofUrl,
      },
    });
  } catch (error) {
    console.error('Upload proof error:', error.message);
    return respondError(res, error, 'Unable to submit payment evidence');
  }
};

// ─── GET MY PAYMENTS (student) ───────────────────────────────
const getMyPayments = async (req, res) => {
  try {
    const student = await prisma.student.findUnique({ where: { userId: req.user.id } });
    if (!student) return res.status(404).json({ success: false, message: 'Student not found' });

    const payments = await prisma.payment.findMany({
      where: { studentId: student.id },
      include: {
        invoice: { include: { academicSemester: { select: { name: true } } } },
        paymentEvent: { orderBy: { receivedAt: 'desc' }, take: 25 },
      },
      orderBy: { createdAt: 'desc' },
    });

    return res.status(200).json({
      success: true,
      payments: payments.map((payment) => ({
        id: payment.id,
        reference: payment.referenceNumber || payment.reference,
        referenceNumber: payment.referenceNumber,
        amount: payment.amount,
        currency: payment.currency || PAYMENT_CURRENCY,
        status: payment.status,
        workflowState: toWorkflowState(payment.status),
        paymentMethod: payment.paymentMethod,
        transactionRef: payment.bankTransactionId || payment.externalId || null,
        receiptNumber: payment.receiptNumber,
        notes: payment.notes,
        proofUrl: toPublicDocumentUrl(payment.proofUrl) || payment.proofUrl,
        paidAt: payment.paidAt,
        verifiedAt: payment.verifiedAt,
        createdAt: payment.createdAt,
        invoice: payment.invoice
          ? {
              id: payment.invoice.id,
              invoiceNumber: payment.invoice.invoiceNumber,
              totalAmount: payment.invoice.totalAmount,
              paidAmount: payment.invoice.paidAmount,
              dueAmount: payment.invoice.dueAmount,
              status: payment.invoice.status,
              semesterName: payment.invoice.academicSemester?.name ?? null,
            }
          : null,
        history: payment.paymentEvent.map((event) => ({
          eventType: event.eventType,
          status: event.status,
          message: event.message,
          receivedAt: event.receivedAt,
          processedAt: event.processedAt,
        })),
      })),
    });
  } catch (error) {
    console.error('Get payments error:', error.message);
    return respondError(res, error, 'Unable to load payments');
  }
};

// ─── GET ALL PAYMENTS (admin/registrar) ──────────────────────
const getAllPayments = async (req, res) => {
  try {
    const payments = await prisma.payment.findMany({
      include: {
        student: { include: { user: { select: { name: true, institutionalEmail: true } } } },
        invoice: { include: { academicSemester: { select: { name: true } } } },
        paymentEvent: { orderBy: { receivedAt: 'desc' }, take: 20 },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return res.status(200).json({
      success: true,
      payments: await Promise.all(payments.map(formatAdminPayment)),
    });
  } catch (error) {
    console.error('Get all payments error:', error.message);
    return respondError(res, error, 'Unable to load payments');
  }
};

// ─── GET ALL PAYMENTS ADMIN (paged) ──────────────────────────
const getAllPaymentsAdmin = async (req, res) => {
  try {
    const { status, search, page = 1, limit = 20 } = req.query;
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const normalizedStatus = String(status || '').toUpperCase();
    const where = {};
    if (normalizedStatus && normalizedStatus !== 'ALL' && normalizedStatus !== 'UNPAID') {
      where.status =
        normalizedStatus === 'VERIFIED'
          ? { in: SETTLED_PAYMENT_STATUSES }
          : normalizedStatus;
    }
    if (search) {
      const text = String(search).trim();
      if (text) {
        where.OR = [
          { reference: { contains: text, mode: 'insensitive' } },
          { referenceNumber: { contains: text, mode: 'insensitive' } },
          { bankTransactionId: { contains: text, mode: 'insensitive' } },
          { student: { studentId: { contains: text, mode: 'insensitive' } } },
          { invoice: { invoiceNumber: { contains: text, mode: 'insensitive' } } },
        ];
      }
    }

    const [payments, total] = await Promise.all([
      prisma.payment.findMany({
        where,
        include: {
          student: { select: { studentId: true, user: { select: { name: true } } } },
          invoice: {
            select: {
              id: true,
              invoiceNumber: true,
              referenceNumber: true,
              totalAmount: true,
              paidAmount: true,
              dueAmount: true,
              status: true,
              academicSemester: { select: { name: true } },
            },
          },
          paymentEvent: { orderBy: { receivedAt: 'desc' }, take: 25 },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limitNum,
      }),
      prisma.payment.count({ where }),
    ]);

    return res.status(200).json({
      success: true,
      payments: await Promise.all(payments.map(formatAdminPayment)),
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (error) {
    console.error('Get all payments admin error:', error.message);
    return respondError(res, error, 'Unable to load payments');
  }
};

// ─── GET ONE PAYMENT + HISTORY (admin/registrar) ─────────────
const getPaymentDetail = async (req, res) => {
  try {
    const payment = await prisma.payment.findUnique({
      where: { id: req.params.id },
      include: {
        student: {
          select: {
            studentId: true,
            user: { select: { name: true, institutionalEmail: true } },
          },
        },
        invoice: {
          include: { academicSemester: { select: { name: true } } },
        },
        paymentEvent: { orderBy: { receivedAt: 'desc' } },
      },
    });
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment not found' });
    }
    return res.status(200).json({ success: true, payment: await formatAdminPayment(payment) });
  } catch (error) {
    console.error('Get payment detail error:', error.message);
    return respondError(res, error, 'Unable to load payment');
  }
};

// ─── MANUAL REVIEW (admin/registrar finance) ─────────────────
async function handleManualReview(req, res, forcedDecision) {
  try {
    const decision = forcedDecision || reviewDecisionFromBody(req.body);
    if (!decision) {
      return res.status(400).json({
        success: false,
        message: 'decision must be VERIFIED or REJECTED',
      });
    }
    const notes = req.body?.notes ?? req.body?.reason ?? null;
    const result = await reviewPayment({
      paymentId: req.params.id,
      decision,
      notes,
      actor: req.user,
      ipAddress: clientIp(req),
    });

    return res.status(200).json({
      success: true,
      message: decision === 'VERIFIED' ? 'Payment verified' : 'Payment rejected',
      data: {
        payment: {
          id: result.payment.id,
          status: result.payment.status,
          workflowState: toWorkflowState(result.payment.status),
          amount: result.payment.amount,
          currency: result.payment.currency,
          receiptNumber: result.payment.receiptNumber,
          verifiedAt: result.payment.verifiedAt,
          verifiedBy: result.payment.verifiedBy,
        },
        invoice: {
          id: result.invoice.id,
          status: result.invoice.status,
          totalAmount: result.invoice.totalAmount,
          paidAmount: result.invoice.paidAmount,
          dueAmount: result.invoice.dueAmount,
        },
      },
    });
  } catch (error) {
    console.error('Manual payment review error:', error.message);
    return respondError(res, error, 'Unable to review payment');
  }
}

const approvePayment = (req, res) => handleManualReview(req, res, 'VERIFIED');
const rejectPayment = (req, res) => handleManualReview(req, res, 'REJECTED');

const reversePaymentHandler = async (req, res) => {
  try {
    const result = await reversePayment({
      paymentId: req.params.id,
      reason: req.body?.reason ?? req.body?.notes,
      actor: req.user,
      ipAddress: clientIp(req),
    });
    return res.status(200).json({
      success: true,
      message: 'Payment reversed and invoice balance restored',
      data: {
        payment: {
          id: result.payment.id,
          status: result.payment.status,
          workflowState: toWorkflowState(result.payment.status),
          amount: result.payment.amount,
        },
        invoice: {
          id: result.invoice.id,
          status: result.invoice.status,
          paidAmount: result.invoice.paidAmount,
          dueAmount: result.invoice.dueAmount,
        },
      },
    });
  } catch (error) {
    console.error('Reverse payment error:', error.message);
    return respondError(res, error, 'Unable to reverse payment');
  }
};

// ─── SERVER-SIDE PROVIDER VERIFICATION (admin/registrar) ─────
const providerVerifyPayment = async (req, res) => {
  try {
    const { provider, eventId, transactionRef, occurredAt } = req.body || {};
    const result = await verifyProviderPayment({
      paymentId: req.params.id,
      provider,
      eventId,
      transactionRef,
      occurredAt,
      actor: req.user,
      ipAddress: clientIp(req),
    });
    return res.status(200).json({
      success: true,
      idempotent: Boolean(result.idempotent),
      payment: result.payment
        ? {
            id: result.payment.id,
            status: result.payment.status,
            workflowState: toWorkflowState(result.payment.status),
            amount: result.payment.amount,
          }
        : null,
      invoice: result.invoice
        ? {
            id: result.invoice.id,
            status: result.invoice.status,
            paidAmount: result.invoice.paidAmount,
            dueAmount: result.invoice.dueAmount,
          }
        : null,
    });
  } catch (error) {
    console.error('Provider verification error:', error.message);
    return respondError(res, error, 'Provider verification failed');
  }
};

// ─── GENERATE INVOICES (admin/registrar) ─────────────────────
const generateInvoices = async (req, res) => {
  try {
    const { semesterId } = req.body;
    if (!semesterId) {
      return res.status(400).json({ success: false, message: 'semesterId is required' });
    }

    const semesterRegistrations = await prisma.semesterRegistration.findMany({
      where: {
        semesterId,
        status: 'APPROVED',
        student: { status: 'ACTIVE' },
      },
      include: {
        student: { include: { program: true } },
      },
    });

    const now = new Date();
    const dueDate = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);

    let created = 0;
    const skipped = [];
    const errors = [];

    for (const reg of semesterRegistrations) {
      const { student } = reg;
      try {
        const existing = await prisma.invoice.findFirst({
          where: { studentId: student.id, semesterId },
        });
        if (existing) {
          skipped.push({ studentId: student.studentId, reason: 'invoice_exists' });
          continue;
        }

        const feeStructure =
          (await prisma.feeStructure.findFirst({
            where: {
              programId: student.programId,
              semesterId,
              studyMode: student.studyMode || 'REGULAR',
            },
          })) ||
          (await prisma.feeStructure.findFirst({
            where: { programId: student.programId, semesterId },
          }));
        if (!feeStructure) {
          skipped.push({ studentId: student.studentId, reason: 'no_fee_structure' });
          continue;
        }

        const invoiceNumber = `INV-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        await prisma.invoice.create({
          data: {
            id: crypto.randomUUID(),
            invoiceNumber,
            studentId: student.id,
            semesterId,
            feeStructureId: feeStructure.id,
            totalAmount: feeStructure.totalFee,
            paidAmount: 0,
            dueAmount: feeStructure.totalFee,
            dueDate,
            status: 'PENDING',
            referenceNumber: generateInvoiceReference(student.studentId),
            updatedAt: new Date(),
          },
        });

        await sendNotification(
          student.userId,
          'Invoice Generated',
          `Invoice ${invoiceNumber} for ETB ${feeStructure.totalFee} has been issued. Due date: ${dueDate.toISOString().slice(0, 10)}.`,
          'INFO',
          { link: '/payment' }
        );

        created++;
      } catch (err) {
        errors.push({ studentId: student.studentId, error: err.message });
      }
    }

    return res.status(207).json({
      success: true,
      message: 'Invoice generation complete',
      created,
      skipped,
      errors,
    });
  } catch (error) {
    console.error('Generate invoices error:', error.message);
    return respondError(res, error, 'Unable to generate invoices');
  }
};

// ─── APPLY DISCOUNT (admin/registrar) ────────────────────────
const applyDiscountEndpoint = async (req, res) => {
  try {
    const { id } = req.params;
    const { discountAmount, reason } = req.body;

    if (discountAmount === undefined || discountAmount === null) {
      return res.status(400).json({ success: false, message: 'discountAmount is required' });
    }

    const discount = Number(discountAmount);
    if (!Number.isFinite(discount) || discount < 0) {
      return res
        .status(400)
        .json({ success: false, message: 'discountAmount must be a non-negative number' });
    }

    const updated = await prisma.$transaction(async (tx) => {
      await lockInvoice(tx, id);
      const invoice = await tx.invoice.findUnique({ where: { id } });
      if (!invoice) {
        throw new PaymentSettlementError(404, 'Invoice not found', 'INVOICE_NOT_FOUND');
      }

      const settled = await tx.payment.aggregate({
        where: { invoiceId: id, status: { in: SETTLED_PAYMENT_STATUSES } },
        _sum: { amount: true },
      });
      const paid = roundMoney(settled._sum.amount || 0);
      const newDiscountAmount = roundMoney((invoice.discountAmount || 0) + discount);
      const lateFeeAmount = invoice.lateFeeApplied
        ? roundMoney(Number(invoice.totalAmount || 0) * 0.05)
        : 0;
      const netTotal = roundMoney(
        Number(invoice.totalAmount) - newDiscountAmount + lateFeeAmount
      );
      if (netTotal + MONEY_EPSILON < paid) {
        throw new PaymentSettlementError(
          400,
          'This discount would reduce the invoice below payments already verified',
          'DISCOUNT_BELOW_VERIFIED_PAYMENTS'
        );
      }

      const discountNote = `Discount applied: ${discount} (${reason || 'no reason provided'}) on ${new Date().toISOString()}`;
      const updatedNotes = invoice.notes ? `${invoice.notes}\n${discountNote}` : discountNote;
      await tx.invoice.update({
        where: { id },
        data: {
          discountAmount: newDiscountAmount,
          notes: updatedNotes,
          updatedAt: new Date(),
        },
      });

      return recomputeInvoiceSettlement(tx, id);
    });

    return res.status(200).json({
      success: true,
      message: 'Discount applied successfully',
      invoice: {
        id: updated.id,
        invoiceNumber: updated.invoiceNumber,
        totalAmount: updated.totalAmount,
        paidAmount: updated.paidAmount,
        dueAmount: updated.dueAmount,
        discountAmount: updated.discountAmount,
        status: updated.status,
        notes: updated.notes,
      },
    });
  } catch (error) {
    console.error('Apply discount error:', error.message);
    return respondError(res, error, 'Unable to apply discount');
  }
};

module.exports = {
  initiateUnifiedPayment,
  getUnifiedPaymentStatus,
  awashWebhook,
  initializeChapaPayment,
  chapaWebhook,
  getPaymentStatus,
  initiatePayment,
  verifyPayment,
  paymentWebhook,
  getMyInvoices,
  uploadProof,
  getMyPayments,
  getAllPayments,
  getAllPaymentsAdmin,
  getPaymentDetail,
  approvePayment,
  rejectPayment,
  reversePaymentHandler,
  providerVerifyPayment,
  generateInvoices,
  applyDiscountEndpoint,
};
