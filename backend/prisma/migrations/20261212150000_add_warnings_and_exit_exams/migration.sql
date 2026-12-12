-- CreateEnum
CREATE TYPE "WarningType" AS ENUM ('ACADEMIC', 'ATTENDANCE', 'CONDUCT', 'FINANCIAL', 'OTHER');

-- CreateEnum
CREATE TYPE "WarningSeverity" AS ENUM ('INFO', 'WARNING', 'PROBATION_RISK', 'FINAL');

-- CreateEnum
CREATE TYPE "WarningStatus" AS ENUM ('ACTIVE', 'ACKNOWLEDGED', 'RESOLVED');

-- CreateEnum
CREATE TYPE "ExitExamStatus" AS ENUM ('NOT_SCHEDULED', 'SCHEDULED', 'PASSED', 'FAILED', 'EXEMPT');

-- CreateTable
CREATE TABLE "AcademicWarning" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "issuedById" TEXT NOT NULL,
    "semesterId" TEXT,
    "type" "WarningType" NOT NULL DEFAULT 'ACADEMIC',
    "severity" "WarningSeverity" NOT NULL DEFAULT 'WARNING',
    "status" "WarningStatus" NOT NULL DEFAULT 'ACTIVE',
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "resolutionNotes" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcademicWarning_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExitExamRecord" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "recordedById" TEXT NOT NULL,
    "examName" TEXT NOT NULL,
    "examDate" TIMESTAMP(3),
    "score" DOUBLE PRECISION,
    "maxScore" DOUBLE PRECISION NOT NULL DEFAULT 100,
    "passed" BOOLEAN,
    "status" "ExitExamStatus" NOT NULL DEFAULT 'SCHEDULED',
    "attemptNumber" INTEGER NOT NULL DEFAULT 1,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExitExamRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AcademicWarning_studentId_idx" ON "AcademicWarning"("studentId");
CREATE INDEX "AcademicWarning_issuedById_idx" ON "AcademicWarning"("issuedById");
CREATE INDEX "AcademicWarning_status_idx" ON "AcademicWarning"("status");
CREATE INDEX "AcademicWarning_createdAt_idx" ON "AcademicWarning"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ExitExamRecord_studentId_attemptNumber_key" ON "ExitExamRecord"("studentId", "attemptNumber");
CREATE INDEX "ExitExamRecord_studentId_idx" ON "ExitExamRecord"("studentId");
CREATE INDEX "ExitExamRecord_status_idx" ON "ExitExamRecord"("status");

-- AddForeignKey
ALTER TABLE "AcademicWarning" ADD CONSTRAINT "AcademicWarning_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AcademicWarning" ADD CONSTRAINT "AcademicWarning_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AcademicWarning" ADD CONSTRAINT "AcademicWarning_semesterId_fkey" FOREIGN KEY ("semesterId") REFERENCES "AcademicSemester"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ExitExamRecord" ADD CONSTRAINT "ExitExamRecord_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExitExamRecord" ADD CONSTRAINT "ExitExamRecord_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
