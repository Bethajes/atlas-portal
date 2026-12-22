const crypto = require('crypto');
const awashService = require('./providers/awashService');
const prisma = require('./prisma');
const {
  PAYMENT_CURRENCY,
  MONEY_EPSILON,
  isSettledPaymentStatus,
  roundMoney,
} = require('./finance.constants');

/**
 * PaymentService is the legacy provider-intent abstraction used by the
 * ArifPay/Awash checkout page. It only manages provider payment intents that
 * are not linked to an invoice. Invoice settlement always goes through
 * paymentSettlement.service / paymentProvider.service.
 */
class PaymentService {
  constructor() {
    this.providers = {
      AWASH: awashService,
    };
  }

  async initiate(data) {
    const { studentId, amount, phoneNumber, provider } = data;
    const normalizedProvider = String(provider || '').toUpperCase();
    const providerService = this.providers[normalizedProvider];
    if (!providerService) {
      throw new Error(`Unsupported payment provider: ${provider}`);
    }
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      throw new Error('Payment amount must be positive');
    }

    const timestamp = Date.now();
    const reference = `ATLAS-${normalizedProvider}-${studentId}-${timestamp}`;

    const payment = await prisma.payment.create({
      data: {
        studentId,
        amount: roundMoney(numericAmount),
        currency: PAYMENT_CURRENCY,
        phoneNumber,
        provider: normalizedProvider,
        reference,
        status: 'PENDING',
        expiresAt: new Date(timestamp + 30 * 60 * 1000),
      },
    });

    try {
      const result = await providerService.initiatePayment({
        amount: numericAmount,
        phoneNumber,
        reference,
        studentId,
      });

      return await prisma.payment.update({
        where: { id: payment.id },
        data: {
          externalId: result.externalId,
          status: result.status || 'PROCESSING',
        },
      });
    } catch (error) {
      console.error(`Payment initiation failed for ${reference}:`, error.message);
      await prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: 'FAILED',
          notes: error.message,
        },
      });
      throw error;
    }
  }

  async getStatus(reference) {
    const payment = await prisma.payment.findUnique({ where: { reference } });
    if (!payment) {
      throw new Error('Payment record not found');
    }

    if (isSettledPaymentStatus(payment.status)) return payment;
    if (payment.status === 'FAILED') return payment;

    if (payment.expiresAt && new Date() > payment.expiresAt) {
      return prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'EXPIRED' },
      });
    }

    if (payment.status === 'PROCESSING' && payment.externalId) {
      const providerService = this.providers[String(payment.provider || '').toUpperCase()];
      if (!providerService) throw new Error('Unsupported payment provider');

      const verification = await providerService.verifyTransaction(payment.externalId);
      if (verification?.success) {
        if (
          verification.amount !== undefined &&
          Math.abs(roundMoney(verification.amount) - roundMoney(payment.amount)) > MONEY_EPSILON
        ) {
          throw new Error('Provider amount does not match the payment intent');
        }
        if (
          verification.reference &&
          ![
            payment.reference,
            payment.referenceNumber,
            payment.externalId,
          ].filter(Boolean).includes(String(verification.reference))
        ) {
          throw new Error('Provider reference does not match the payment intent');
        }
        if (
          verification.currency &&
          String(verification.currency).toUpperCase() !== PAYMENT_CURRENCY
        ) {
          throw new Error('Provider currency does not match the payment intent');
        }

        // Conditional transition only: a concurrent lookup/webhook that
        // already settled this intent wins; never double-record the event.
        const now = new Date();
        const settled = await prisma.$transaction(async (tx) => {
          const updated = await tx.payment.updateMany({
            where: { id: payment.id, status: { in: ['PENDING', 'PROCESSING'] } },
            data: {
              status: 'SUCCESSFUL',
              paidAt: now,
              paymentDate: now,
              verifiedAt: now,
              verificationMethod: 'BANK_API',
              currency: payment.currency || PAYMENT_CURRENCY,
              updatedAt: now,
            },
          });
          if (updated.count !== 1) {
            return tx.payment.findUnique({ where: { id: payment.id } });
          }
          await tx.paymentEvent.create({
            data: {
              provider: String(payment.provider || 'AWASH').toUpperCase(),
              eventId: `status-${payment.id}-${now.getTime()}`,
              eventType: 'PROVIDER_STATUS_LOOKUP',
              transactionRef: payment.externalId,
              paymentId: payment.id,
              status: 'PROCESSED',
              amount: payment.amount,
              currency: payment.currency || PAYMENT_CURRENCY,
              message: 'Verified through provider status lookup',
              processedAt: now,
            },
          });
          return tx.payment.findUnique({ where: { id: payment.id } });
        });

        return settled;
      }
    }

    return payment;
  }

  async handleWebhook(provider, payload, signature, rawBody) {
    const providerName = String(provider || '').toUpperCase();
    const providerService = this.providers[providerName];
    if (!providerService) {
      throw new Error(`Unsupported provider for webhook: ${provider}`);
    }

    const isValid = providerService.verifyWebhookSignature(payload, signature, rawBody);
    if (!isValid) {
      throw new Error('Invalid webhook signature');
    }

    const { reference, externalId } = this.extractDetailsFromPayload(providerName, payload);
    const payment = await prisma.payment.findFirst({
      where: {
        OR: [
          ...(reference ? [{ reference: String(reference) }] : []),
          ...(externalId ? [{ externalId: String(externalId) }] : []),
        ],
      },
    });
    if (!payment) throw new Error('Payment not found for webhook');
    if (isSettledPaymentStatus(payment.status)) return payment;

    // Never trust the webhook status; ask the provider directly.
    const verification = await providerService.verifyTransaction(
      externalId || payment.externalId
    );
    if (!verification?.success) return payment;
    if (
      verification.amount !== undefined &&
      Math.abs(roundMoney(verification.amount) - roundMoney(payment.amount)) > MONEY_EPSILON
    ) {
      throw new Error('Provider amount does not match the payment');
    }
    if (
      verification.reference &&
      ![
        payment.reference,
        payment.referenceNumber,
        payment.externalId,
      ].filter(Boolean).includes(String(verification.reference))
    ) {
      throw new Error('Provider reference does not match the payment');
    }
    if (
      verification.currency &&
      String(verification.currency).toUpperCase() !== PAYMENT_CURRENCY
    ) {
      throw new Error('Provider currency does not match the payment');
    }

    const now = new Date();
    return prisma.$transaction(async (tx) => {
      const updated = await tx.payment.updateMany({
        where: { id: payment.id, status: { in: ['PENDING', 'PROCESSING'] } },
        data: {
          status: 'SUCCESSFUL',
          paidAt: now,
          paymentDate: now,
          verifiedAt: now,
          verificationMethod: 'BANK_API',
          externalId: externalId || payment.externalId,
          currency: payment.currency || PAYMENT_CURRENCY,
        },
      });
      if (updated.count === 1) {
        await tx.paymentEvent.create({
          data: {
            provider: providerName,
            eventId: `webhook-${crypto.randomUUID()}`,
            eventType: 'PROVIDER_WEBHOOK',
            transactionRef: externalId || payment.externalId,
            paymentId: payment.id,
            status: 'PROCESSED',
            amount: payment.amount,
            currency: payment.currency || PAYMENT_CURRENCY,
            processedAt: now,
          },
        });
      }
      return tx.payment.findUnique({ where: { id: payment.id } });
    });
  }

  extractDetailsFromPayload(provider, payload) {
    if (provider === 'AWASH') {
      return {
        reference: payload.reference || payload.data?.reference,
        externalId:
          payload.transactionId ||
          payload.data?.transactionId ||
          payload.data?.id,
      };
    }
    return {};
  }
}

module.exports = new PaymentService();
