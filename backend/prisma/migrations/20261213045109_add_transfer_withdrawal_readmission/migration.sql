-- CreateEnum
CREATE TYPE "WithdrawalType" AS ENUM ('TEMPORARY', 'PERMANENT');

-- CreateEnum
CREATE TYPE "ClearanceStatus" AS ENUM ('PENDING', 'VERIFIED', 'REJECTED', 'NOT_REQUIRED');

-- CreateEnum
CREATE TYPE "TransferApprovalStage" AS ENUM ('CURRENT_DEPARTMENT', 'RECEIVING_DEPARTMENT', 'COURSE_EQUIVALENCY', 'FINAL_DECISION', 'FINALIZATION');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "RequestStatus" ADD VALUE 'UNDER_REVIEW';
ALTER TYPE "RequestStatus" ADD VALUE 'CLEARANCE_PENDING';
ALTER TYPE "RequestStatus" ADD VALUE 'COMPLETED';

-- AlterTable
ALTER TABLE "Department" ADD COLUMN     "capacity" INTEGER;

-- AlterTable
ALTER TABLE "Student" ADD COLUMN     "readmittedAt" TIMESTAMP(3),
ADD COLUMN     "withdrawnAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "DepartmentTransferRequest" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "fromDepartmentId" TEXT NOT NULL,
    "toDepartmentId" TEXT NOT NULL,
    "fromProgramId" TEXT NOT NULL,
    "toProgramId" TEXT NOT NULL,
    "academicYear" TEXT NOT NULL,
    "semester" "SemesterType" NOT NULL,
    "reason" TEXT NOT NULL,
    "requestDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "RequestStatus" NOT NULL DEFAULT 'PENDING',
    "reviewComments" TEXT,
    "activeStudentId" TEXT,
    "transferableCredits" INTEGER NOT NULL DEFAULT 0,
    "eligibilitySnapshot" JSONB,
    "deficiencySnapshot" JSONB,
    "registrationEligibility" JSONB,
    "finalDecisionById" TEXT,
    "finalDecisionAt" TIMESTAMP(3),
    "finalDecisionNote" TEXT,
    "finalizedById" TEXT,
    "finalizedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DepartmentTransferRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransferApproval" (
    "id" TEXT NOT NULL,
    "transferRequestId" TEXT NOT NULL,
    "stage" "TransferApprovalStage" NOT NULL,
    "status" "RequestStatus" NOT NULL DEFAULT 'APPROVED',
    "reviewedById" TEXT NOT NULL,
    "comments" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TransferApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourseEquivalency" (
    "id" TEXT NOT NULL,
    "transferRequestId" TEXT NOT NULL,
    "sourceCourseId" TEXT NOT NULL,
    "targetCourseId" TEXT NOT NULL,
    "status" "RequestStatus" NOT NULL DEFAULT 'PENDING',
    "creditsAwarded" INTEGER NOT NULL DEFAULT 0,
    "sourceCourseCode" TEXT,
    "sourceCourseTitle" TEXT,
    "targetCourseCode" TEXT,
    "targetCourseTitle" TEXT,
    "notes" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourseEquivalency_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransferHistory" (
    "id" TEXT NOT NULL,
    "transferRequestId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "fromDepartmentId" TEXT NOT NULL,
    "toDepartmentId" TEXT NOT NULL,
    "fromProgramId" TEXT NOT NULL,
    "toProgramId" TEXT NOT NULL,
    "fromDepartmentName" TEXT NOT NULL,
    "toDepartmentName" TEXT NOT NULL,
    "fromProgramName" TEXT NOT NULL,
    "toProgramName" TEXT NOT NULL,
    "academicYear" TEXT NOT NULL,
    "semester" "SemesterType" NOT NULL,
    "transferableCredits" INTEGER NOT NULL DEFAULT 0,
    "deficiencySnapshot" JSONB,
    "registrationEligibility" JSONB,
    "completedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finalizedById" TEXT,

    CONSTRAINT "TransferHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WithdrawalRequest" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "departmentId" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "type" "WithdrawalType" NOT NULL,
    "reason" TEXT NOT NULL,
    "supportingDocumentUrl" TEXT,
    "status" "RequestStatus" NOT NULL DEFAULT 'PENDING',
    "activeStudentId" TEXT,
    "effectiveDate" TIMESTAMP(3),
    "expectedReturnDate" TIMESTAMP(3),
    "departmentReviewedById" TEXT,
    "departmentReviewedAt" TIMESTAMP(3),
    "departmentReviewNote" TEXT,
    "clearanceStatus" "ClearanceStatus" NOT NULL DEFAULT 'PENDING',
    "clearanceReviewedById" TEXT,
    "clearanceReviewedAt" TIMESTAMP(3),
    "clearanceNote" TEXT,
    "finalDecisionById" TEXT,
    "finalDecisionAt" TIMESTAMP(3),
    "finalDecisionNote" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WithdrawalRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReadmissionRequest" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "previousStatus" "StudentStatus",
    "targetDepartmentId" TEXT NOT NULL,
    "targetProgramId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "RequestStatus" NOT NULL DEFAULT 'PENDING',
    "activeStudentId" TEXT,
    "academicYear" TEXT,
    "semester" "SemesterType",
    "recordsVerifiedById" TEXT,
    "recordsVerifiedAt" TIMESTAMP(3),
    "recordSnapshot" JSONB,
    "deficiencySnapshot" JSONB,
    "registrationEligibility" JSONB,
    "departmentReviewedById" TEXT,
    "departmentReviewedAt" TIMESTAMP(3),
    "departmentReviewNote" TEXT,
    "clearanceStatus" "ClearanceStatus" NOT NULL DEFAULT 'PENDING',
    "clearanceReviewedById" TEXT,
    "clearanceReviewedAt" TIMESTAMP(3),
    "clearanceNote" TEXT,
    "finalDecisionById" TEXT,
    "finalDecisionAt" TIMESTAMP(3),
    "finalDecisionNote" TEXT,
    "readmittedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReadmissionRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DepartmentTransferRequest_activeStudentId_key" ON "DepartmentTransferRequest"("activeStudentId");

-- CreateIndex
CREATE INDEX "DepartmentTransferRequest_studentId_status_idx" ON "DepartmentTransferRequest"("studentId", "status");

-- CreateIndex
CREATE INDEX "DepartmentTransferRequest_status_createdAt_idx" ON "DepartmentTransferRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "DepartmentTransferRequest_fromDepartmentId_status_idx" ON "DepartmentTransferRequest"("fromDepartmentId", "status");

-- CreateIndex
CREATE INDEX "DepartmentTransferRequest_toDepartmentId_status_idx" ON "DepartmentTransferRequest"("toDepartmentId", "status");

-- CreateIndex
CREATE INDEX "DepartmentTransferRequest_toProgramId_idx" ON "DepartmentTransferRequest"("toProgramId");

-- CreateIndex
CREATE INDEX "TransferApproval_transferRequestId_stage_idx" ON "TransferApproval"("transferRequestId", "stage");

-- CreateIndex
CREATE INDEX "TransferApproval_reviewedById_idx" ON "TransferApproval"("reviewedById");

-- CreateIndex
CREATE INDEX "TransferApproval_createdAt_idx" ON "TransferApproval"("createdAt");

-- CreateIndex
CREATE INDEX "CourseEquivalency_targetCourseId_idx" ON "CourseEquivalency"("targetCourseId");

-- CreateIndex
CREATE INDEX "CourseEquivalency_status_idx" ON "CourseEquivalency"("status");

-- CreateIndex
CREATE UNIQUE INDEX "CourseEquivalency_transferRequestId_sourceCourseId_key" ON "CourseEquivalency"("transferRequestId", "sourceCourseId");

-- CreateIndex
CREATE UNIQUE INDEX "TransferHistory_transferRequestId_key" ON "TransferHistory"("transferRequestId");

-- CreateIndex
CREATE INDEX "TransferHistory_studentId_idx" ON "TransferHistory"("studentId");

-- CreateIndex
CREATE INDEX "TransferHistory_completedAt_idx" ON "TransferHistory"("completedAt");

-- CreateIndex
CREATE UNIQUE INDEX "WithdrawalRequest_activeStudentId_key" ON "WithdrawalRequest"("activeStudentId");

-- CreateIndex
CREATE INDEX "WithdrawalRequest_studentId_status_idx" ON "WithdrawalRequest"("studentId", "status");

-- CreateIndex
CREATE INDEX "WithdrawalRequest_status_createdAt_idx" ON "WithdrawalRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "WithdrawalRequest_departmentId_status_idx" ON "WithdrawalRequest"("departmentId", "status");

-- CreateIndex
CREATE INDEX "WithdrawalRequest_type_idx" ON "WithdrawalRequest"("type");

-- CreateIndex
CREATE UNIQUE INDEX "ReadmissionRequest_activeStudentId_key" ON "ReadmissionRequest"("activeStudentId");

-- CreateIndex
CREATE INDEX "ReadmissionRequest_studentId_status_idx" ON "ReadmissionRequest"("studentId", "status");

-- CreateIndex
CREATE INDEX "ReadmissionRequest_status_createdAt_idx" ON "ReadmissionRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ReadmissionRequest_targetDepartmentId_status_idx" ON "ReadmissionRequest"("targetDepartmentId", "status");

-- CreateIndex
CREATE INDEX "ReadmissionRequest_targetProgramId_idx" ON "ReadmissionRequest"("targetProgramId");

-- AddForeignKey
ALTER TABLE "DepartmentTransferRequest" ADD CONSTRAINT "DepartmentTransferRequest_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepartmentTransferRequest" ADD CONSTRAINT "DepartmentTransferRequest_fromDepartmentId_fkey" FOREIGN KEY ("fromDepartmentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepartmentTransferRequest" ADD CONSTRAINT "DepartmentTransferRequest_toDepartmentId_fkey" FOREIGN KEY ("toDepartmentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepartmentTransferRequest" ADD CONSTRAINT "DepartmentTransferRequest_fromProgramId_fkey" FOREIGN KEY ("fromProgramId") REFERENCES "Program"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepartmentTransferRequest" ADD CONSTRAINT "DepartmentTransferRequest_toProgramId_fkey" FOREIGN KEY ("toProgramId") REFERENCES "Program"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepartmentTransferRequest" ADD CONSTRAINT "DepartmentTransferRequest_finalDecisionById_fkey" FOREIGN KEY ("finalDecisionById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepartmentTransferRequest" ADD CONSTRAINT "DepartmentTransferRequest_finalizedById_fkey" FOREIGN KEY ("finalizedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferApproval" ADD CONSTRAINT "TransferApproval_transferRequestId_fkey" FOREIGN KEY ("transferRequestId") REFERENCES "DepartmentTransferRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferApproval" ADD CONSTRAINT "TransferApproval_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseEquivalency" ADD CONSTRAINT "CourseEquivalency_transferRequestId_fkey" FOREIGN KEY ("transferRequestId") REFERENCES "DepartmentTransferRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseEquivalency" ADD CONSTRAINT "CourseEquivalency_sourceCourseId_fkey" FOREIGN KEY ("sourceCourseId") REFERENCES "Course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseEquivalency" ADD CONSTRAINT "CourseEquivalency_targetCourseId_fkey" FOREIGN KEY ("targetCourseId") REFERENCES "Course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseEquivalency" ADD CONSTRAINT "CourseEquivalency_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferHistory" ADD CONSTRAINT "TransferHistory_transferRequestId_fkey" FOREIGN KEY ("transferRequestId") REFERENCES "DepartmentTransferRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferHistory" ADD CONSTRAINT "TransferHistory_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferHistory" ADD CONSTRAINT "TransferHistory_fromDepartmentId_fkey" FOREIGN KEY ("fromDepartmentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferHistory" ADD CONSTRAINT "TransferHistory_toDepartmentId_fkey" FOREIGN KEY ("toDepartmentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferHistory" ADD CONSTRAINT "TransferHistory_fromProgramId_fkey" FOREIGN KEY ("fromProgramId") REFERENCES "Program"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferHistory" ADD CONSTRAINT "TransferHistory_toProgramId_fkey" FOREIGN KEY ("toProgramId") REFERENCES "Program"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferHistory" ADD CONSTRAINT "TransferHistory_finalizedById_fkey" FOREIGN KEY ("finalizedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WithdrawalRequest" ADD CONSTRAINT "WithdrawalRequest_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WithdrawalRequest" ADD CONSTRAINT "WithdrawalRequest_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WithdrawalRequest" ADD CONSTRAINT "WithdrawalRequest_programId_fkey" FOREIGN KEY ("programId") REFERENCES "Program"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WithdrawalRequest" ADD CONSTRAINT "WithdrawalRequest_departmentReviewedById_fkey" FOREIGN KEY ("departmentReviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WithdrawalRequest" ADD CONSTRAINT "WithdrawalRequest_clearanceReviewedById_fkey" FOREIGN KEY ("clearanceReviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WithdrawalRequest" ADD CONSTRAINT "WithdrawalRequest_finalDecisionById_fkey" FOREIGN KEY ("finalDecisionById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReadmissionRequest" ADD CONSTRAINT "ReadmissionRequest_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReadmissionRequest" ADD CONSTRAINT "ReadmissionRequest_targetDepartmentId_fkey" FOREIGN KEY ("targetDepartmentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReadmissionRequest" ADD CONSTRAINT "ReadmissionRequest_targetProgramId_fkey" FOREIGN KEY ("targetProgramId") REFERENCES "Program"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReadmissionRequest" ADD CONSTRAINT "ReadmissionRequest_recordsVerifiedById_fkey" FOREIGN KEY ("recordsVerifiedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReadmissionRequest" ADD CONSTRAINT "ReadmissionRequest_departmentReviewedById_fkey" FOREIGN KEY ("departmentReviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReadmissionRequest" ADD CONSTRAINT "ReadmissionRequest_clearanceReviewedById_fkey" FOREIGN KEY ("clearanceReviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReadmissionRequest" ADD CONSTRAINT "ReadmissionRequest_finalDecisionById_fkey" FOREIGN KEY ("finalDecisionById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
