-- CreateEnum
CREATE TYPE "IntegrationProvider" AS ENUM ('MINISTRY_OF_EDUCATION');

-- CreateEnum
CREATE TYPE "IntegrationDirection" AS ENUM ('OUTBOUND', 'INBOUND');

-- CreateEnum
CREATE TYPE "IntegrationStatus" AS ENUM ('PENDING', 'SUCCESS', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "IntegrationLog" (
    "id" TEXT NOT NULL,
    "provider" "IntegrationProvider" NOT NULL,
    "action" TEXT NOT NULL,
    "direction" "IntegrationDirection" NOT NULL DEFAULT 'OUTBOUND',
    "status" "IntegrationStatus" NOT NULL DEFAULT 'PENDING',
    "referenceType" TEXT,
    "referenceId" TEXT,
    "requestPayload" JSONB,
    "responsePayload" JSONB,
    "errorMessage" TEXT,
    "attemptCount" INTEGER NOT NULL DEFAULT 1,
    "triggeredById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntegrationLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IntegrationLog_provider_idx" ON "IntegrationLog"("provider");
CREATE INDEX "IntegrationLog_status_idx" ON "IntegrationLog"("status");
CREATE INDEX "IntegrationLog_action_idx" ON "IntegrationLog"("action");
CREATE INDEX "IntegrationLog_createdAt_idx" ON "IntegrationLog"("createdAt");
CREATE INDEX "IntegrationLog_referenceType_referenceId_idx" ON "IntegrationLog"("referenceType", "referenceId");

-- AddForeignKey
ALTER TABLE "IntegrationLog" ADD CONSTRAINT "IntegrationLog_triggeredById_fkey" FOREIGN KEY ("triggeredById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
