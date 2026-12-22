/**
 * Provider verification for invoice-backed payments.
 *
 * No bank adapter is registered by default. Integrations must register a real,
 * documented adapter at startup; until then this path fails closed with 503.
 * Tests inject a fictional adapter directly; production never uses a fake one.
 *
 * Adapter contract:
 *   verifyTransaction({ transactionRef, payment }) -> {
 *     provider, transactionRef, invoiceReference, status,
 *     amount, currency, paidAt, raw?
 *   }
 */

const prisma = require('./prisma');
const logAction = require('../utils/audit');
const { hashPayload } = require('./providerSignature.service');
const {
  PaymentSettlementError,
  lockInvoice,
  recomputeInvoiceSettlement,
  newReceiptNumber,
} = require('./paymentSettlement.service');
const {
  PAYMENT_CURRENCY,
  MONEY_EPSILON,
  isSettledPaymentStatus,
  isReviewablePaymentStatus,
  roundMoney,
} = require('./finance.constants');

class ProviderVerificationError extends Error {
  constructor(statusCode, message, code = 'PROVIDER_VERIFICATION_ERROR') {
    super(message);
    this.name = 'ProviderVerificationError';
    this.statusCode = statusCode;
    this.status = statusCode;
    this.code = code;
  }
}

const adapters = new Map();

function registerProviderAdapter(provider, adapter) {
  const name = String(provider || '').trim().toUpperCase();
  if (!name) throw new Error('Provider name is required');
  if (!adapter || typeof adapter.verifyTransaction !== 'function') {
    throw new Error(`Provider adapter for ${name} must implement verifyTransaction`);
  }
  adapters.set(name, adapter);
}

function getProviderAdapter(provider) {
  return adapters.get(String(provider || '').trim().toUpperCase()) || null;
}

function clearProviderAdapters() {
  adapters.clear();
}

function parseOccurredAt(value) {
  if (value === undefined || value === null || value === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ProviderVerificationError(400, 'Invalid provider event timestamp', 'INVALID_EVENT_TIMESTAMP');
  }
  return date;
}

function assertEventTimestamp(occurredAt) {
  if (!occurredAt) return;
  const toleranceSeconds = Number(process.env.PAYMENT_EVENT_TOLERANCE_SECONDS || 900);
  const toleranceMs = Math.max(60, toleranceSeconds) * 1000;
  const age = Date.now() - occurredAt.getTime();
  if (age > toleranceMs) {
    throw new ProviderVerificationError(
      409,
      'Provider event is expired and cannot be replayed',
      'EXPIRED_PROVIDER_EVENT'
    );
  }
  if (age < -60_000) {
    throw new ProviderVerificationError(
      409,
      'Provider event timestamp is too far in the future',
      'FUTURE_PROVIDER_EVENT'
    );
  }
}

async function markEvent(eventId, status, message, processedAt = null) {
  if (!eventId) return;
  try {
    await prisma.paymentEvent.update({
      where: { id: eventId },
      data: {
        status,
        message: message ? String(message).slice(0, 1000) : null,
        ...(processedAt ? { processedAt } : {}),
      },
    });
  } catch (error) {
    console.error('Payment event update failed:', error.message);
  }
}

async function loadPayment(paymentId) {
  return prisma.payment.findUnique({
    where: { id: paymentId },
    include: {
      invoice: true,
      student: { select: { id: true, studentId: true, userId: true } },
    },
  });
}

function validateProviderResult({ result, provider, transactionRef, payment, invoice }) {
  if (!result || typeof result !== 'object') {
    throw new ProviderVerificationError(502, 'Provider returned an invalid verification response', 'INVALID_PROVIDER_RESPONSE');
  }

  const resultProvider = String(result.provider || '').trim().toUpperCase();
  if (!resultProvider || resultProvider !== provider) {
    throw new ProviderVerificationError(409, 'Provider identity mismatch', 'PROVIDER_MISMATCH');
  }

  const resultTransactionRef = String(result.transactionRef || '').trim();
  if (!resultTransactionRef || resultTransactionRef !== String(transactionRef)) {
    throw new ProviderVerificationError(409, 'Provider transaction reference mismatch', 'TRANSACTION_REFERENCE_MISMATCH');
  }

  const resultStatus = String(result.status || '').trim().toUpperCase();
  const successStatuses = ['SUCCESS', 'SUCCESSFUL', 'PAID', 'VERIFIED'];
  const failureStatuses = ['FAILED', 'REJECTED', 'EXPIRED', 'CANCELLED'];
  if (!successStatuses.includes(resultStatus) && !failureStatuses.includes(resultStatus)) {
    throw new ProviderVerificationError(409, `Provider returned an unsupported status: ${resultStatus || 'none'}`, 'UNSUPPORTED_PROVIDER_STATUS');
  }

  if (failureStatuses.includes(resultStatus)) {
    return { status: 'FAILED' };
  }

  const paymentCurrency = String(payment.currency || PAYMENT_CURRENCY).trim().toUpperCase();
  const resultCurrency = String(result.currency || '').trim().toUpperCase();
  if (paymentCurrency !== PAYMENT_CURRENCY || resultCurrency !== PAYMENT_CURRENCY) {
    throw new ProviderVerificationError(409, 'Currency mismatch', 'CURRENCY_MISMATCH');
  }

  const resultAmount = Number(result.amount);
  if (!Number.isFinite(resultAmount)) {
    throw new ProviderVerificationError(409, 'Provider did not return a valid amount', 'INVALID_PROVIDER_AMOUNT');
  }
  if (Math.abs(roundMoney(resultAmount) - roundMoney(payment.amount)) > MONEY_EPSILON) {
    throw new ProviderVerificationError(409, 'Payment amount does not match the verified transaction', 'AMOUNT_MISMATCH');
  }

  const invoiceReference = String(result.invoiceReference || '').trim();
  const acceptedInvoiceRefs = [
    invoice?.invoiceNumber,
    invoice?.id,
    payment.invoiceId,
  ].filter(Boolean).map((value) => String(value));
  if (!invoiceReference || !acceptedInvoiceRefs.includes(invoiceReference)) {
    throw new ProviderVerificationError(409, 'Invoice reference does not match the payment', 'INVOICE_MISMATCH');
  }

  return { status: 'SUCCESSFUL' };
}

/**
 * Verify one provider event and settle its payment exactly once.
 *
 * Event identity is enforced by PaymentEvent's unique (provider, eventId)
 * constraint. Balance changes additionally lock the invoice row and use a
 * conditional payment status update, so concurrent calls cannot double-credit.
 */
async function verifyProviderPayment({
  paymentId,
  provider,
  eventId,
  transactionRef,
  occurredAt,
  adapter = null,
  actor = null,
  ipAddress = null,
}) {
  const providerName = String(provider || '').trim().toUpperCase();
  if (!providerName) {
    throw new ProviderVerificationError(400, 'Provider is required', 'PROVIDER_REQUIRED');
  }
  if (!eventId) {
    throw new ProviderVerificationError(400, 'Provider event id is required', 'EVENT_ID_REQUIRED');
  }
  if (!transactionRef) {
    throw new ProviderVerificationError(400, 'Transaction reference is required', 'TRANSACTION_REF_REQUIRED');
  }

  const providerAdapter = adapter || getProviderAdapter(providerName);
  if (!providerAdapter) {
    throw new ProviderVerificationError(
      503,
      `No verified provider adapter is configured for ${providerName}`,
      'PROVIDER_NOT_CONFIGURED'
    );
  }

  const payment = await loadPayment(paymentId);
  if (!payment) {
    throw new ProviderVerificationError(404, 'Payment not found', 'PAYMENT_NOT_FOUND');
  }
  if (!payment.invoice) {
    throw new ProviderVerificationError(400, 'Payment is not linked to an invoice', 'PAYMENT_WITHOUT_INVOICE');
  }
  if (payment.provider && String(payment.provider).toUpperCase() !== providerName) {
    throw new ProviderVerificationError(409, 'Payment provider mismatch', 'PROVIDER_MISMATCH');
  }

  const acceptedRefs = [
    payment.externalId,
    payment.bankTransactionId,
    payment.reference,
    payment.referenceNumber,
  ].filter(Boolean).map((value) => String(value));
  if (!acceptedRefs.includes(String(transactionRef))) {
    throw new ProviderVerificationError(
      409,
      'Transaction reference does not belong to this payment',
      'TRANSACTION_REFERENCE_MISMATCH'
    );
  }

  const occurredAtDate = parseOccurredAt(occurredAt);

  let event;
  try {
    event = await prisma.paymentEvent.create({
      data: {
        provider: providerName,
        eventId: String(eventId),
        eventType: 'PROVIDER_VERIFICATION',
        transactionRef: String(transactionRef),
        paymentId: payment.id,
        actorUserId: actor?.id || null,
        status: 'RECEIVED',
        amount: payment.amount,
        currency: payment.currency || PAYMENT_CURRENCY,
        payloadHash: hashPayload({
          provider: providerName,
          eventId,
          transactionRef,
          occurredAt: occurredAt || null,
        }),
      },
    });
  } catch (error) {
    if (error?.code === 'P2002') {
      const existing = await prisma.paymentEvent.findUnique({
        where: { provider_eventId: { provider: providerName, eventId: String(eventId) } },
      });
      if (existing && ['PROCESSED', 'IGNORED'].includes(existing.status)) {
        return {
          idempotent: true,
          payment,
          event: existing,
        };
      }
      throw new ProviderVerificationError(
        409,
        'This provider event has already been received and is not safe to replay',
        'PROVIDER_EVENT_DUPLICATE'
      );
    }
    throw error;
  }

  try {
    assertEventTimestamp(occurredAtDate);

    if (isSettledPaymentStatus(payment.status)) {
      await markEvent(event.id, 'IGNORED', 'Payment was already settled', new Date());
      return { idempotent: true, payment, event: await prisma.paymentEvent.findUnique({ where: { id: event.id } }) };
    }
    if (!isReviewablePaymentStatus(payment.status)) {
      throw new ProviderVerificationError(
        409,
        `Payment cannot be verified from status ${payment.status}`,
        'INVALID_PAYMENT_TRANSITION'
      );
    }

    let result;
    try {
      result = await providerAdapter.verifyTransaction({
        transactionRef: String(transactionRef),
        payment,
      });
    } catch (error) {
      throw new ProviderVerificationError(
        502,
        `Provider verification failed: ${error.message}`,
        'PROVIDER_LOOKUP_FAILED'
      );
    }

    const validation = validateProviderResult({
      result,
      provider: providerName,
      transactionRef: String(transactionRef),
      payment,
      invoice: payment.invoice,
    });

    if (validation.status === 'FAILED') {
      const now = new Date();
      await prisma.$transaction(async (tx) => {
        await tx.payment.updateMany({
          where: { id: payment.id, status: { in: ['PENDING', 'PROCESSING'] } },
          data: {
            status: 'FAILED',
            verifiedAt: now,
            verificationMethod: 'BANK_API',
            updatedAt: now,
          },
        });
        await tx.paymentEvent.update({
          where: { id: event.id },
          data: { status: 'PROCESSED', message: 'Provider reported failure', processedAt: now },
        });
      });
      return {
        idempotent: false,
        payment: await loadPayment(payment.id),
        event: await prisma.paymentEvent.findUnique({ where: { id: event.id } }),
      };
    }

    const settled = await prisma.$transaction(async (tx) => {
      await lockInvoice(tx, payment.invoiceId);
      const fresh = await tx.payment.findUnique({
        where: { id: payment.id },
        include: { invoice: true },
      });
      if (!fresh) {
        throw new PaymentSettlementError(404, 'Payment not found', 'PAYMENT_NOT_FOUND');
      }
      if (isSettledPaymentStatus(fresh.status)) {
        await tx.paymentEvent.update({
          where: { id: event.id },
          data: { status: 'IGNORED', message: 'Payment was already settled', processedAt: new Date() },
        });
        return { idempotent: true, payment: fresh };
      }
      if (!isReviewablePaymentStatus(fresh.status)) {
        throw new PaymentSettlementError(
          409,
          `Payment cannot be verified from status ${fresh.status}`,
          'INVALID_PAYMENT_TRANSITION'
        );
      }

      const currentInvoice = await recomputeInvoiceSettlement(tx, fresh.invoiceId);
      if (Number(fresh.amount) > Number(currentInvoice.dueAmount) + MONEY_EPSILON) {
        throw new PaymentSettlementError(
          400,
          'Payment amount exceeds the outstanding invoice balance',
          'PAYMENT_EXCEEDS_BALANCE'
        );
      }

      const now = new Date();
      let update;
      try {
        update = await tx.payment.updateMany({
          where: { id: fresh.id, status: { in: ['PENDING', 'PROCESSING'] } },
          data: {
            status: 'SUCCESSFUL',
            paymentDate: now,
            paidAt: now,
            verifiedAt: now,
            verificationMethod: 'BANK_API',
            externalId: String(transactionRef),
            bankTransactionId: String(transactionRef),
            receiptNumber: fresh.receiptNumber || newReceiptNumber(),
            currency: fresh.currency || PAYMENT_CURRENCY,
            updatedAt: now,
          },
        });
      } catch (error) {
        if (error?.code === 'P2002') {
          throw new PaymentSettlementError(
            409,
            'A payment with this provider transaction reference already exists',
            'DUPLICATE_TRANSACTION_REFERENCE'
          );
        }
        throw error;
      }
      if (update.count !== 1) {
        throw new PaymentSettlementError(
          409,
          'Payment was already processed by another verification',
          'PAYMENT_ALREADY_PROCESSED'
        );
      }

      await tx.paymentEvent.update({
        where: { id: event.id },
        data: {
          status: 'PROCESSED',
          message: 'Verified by provider adapter',
          processedAt: now,
        },
      });

      const invoice = await recomputeInvoiceSettlement(tx, fresh.invoiceId, now);
      const refreshed = await tx.payment.findUnique({
        where: { id: fresh.id },
        include: { invoice: true },
      });
      return { idempotent: false, payment: refreshed, invoice };
    });

    if (!settled.idempotent) {
      await logAction(
        actor?.id || null,
        'PAYMENT_VERIFIED_BY_PROVIDER',
        'Payment',
        {
          paymentId: payment.id,
          provider: providerName,
          transactionRef,
          eventId,
          invoiceId: settled.invoice?.id,
          amount: settled.payment.amount,
        },
        ipAddress
      );
    }

    return {
      ...settled,
      event: await prisma.paymentEvent.findUnique({ where: { id: event.id } }),
    };
  } catch (error) {
    await markEvent(event.id, 'REJECTED', error.message || 'Provider verification rejected');
    if (error instanceof ProviderVerificationError || error instanceof PaymentSettlementError) {
      throw error;
    }
    throw new ProviderVerificationError(
      502,
      `Provider verification failed: ${error.message}`,
      'PROVIDER_VERIFICATION_FAILED'
    );
  }
}

module.exports = {
  ProviderVerificationError,
  registerProviderAdapter,
  getProviderAdapter,
  clearProviderAdapters,
  verifyProviderPayment,
};
