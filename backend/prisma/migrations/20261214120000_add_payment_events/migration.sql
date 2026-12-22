-- Increment 2: auditable payment events and explicit payment currency.
-- Additive only; existing payment rows keep their values and gain ETB currency.

ALTER TABLE "Payment" ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'ETB';

CREATE TABLE "PaymentEvent" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "transactionRef" TEXT,
    "paymentId" TEXT,
    "actorUserId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "amount" DOUBLE PRECISION,
    "currency" TEXT DEFAULT 'ETB',
    "message" TEXT,
    "payloadHash" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PaymentEvent_provider_eventId_key" ON "PaymentEvent"("provider", "eventId");
CREATE INDEX "PaymentEvent_paymentId_idx" ON "PaymentEvent"("paymentId");
CREATE INDEX "PaymentEvent_transactionRef_idx" ON "PaymentEvent"("transactionRef");
CREATE INDEX "PaymentEvent_status_idx" ON "PaymentEvent"("status");

CREATE INDEX "Payment_studentId_idx" ON "Payment"("studentId");
CREATE INDEX "Payment_invoiceId_idx" ON "Payment"("invoiceId");
CREATE INDEX "Payment_status_idx" ON "Payment"("status");
CREATE INDEX "Payment_createdAt_idx" ON "Payment"("createdAt");

ALTER TABLE "PaymentEvent" ADD CONSTRAINT "PaymentEvent_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
