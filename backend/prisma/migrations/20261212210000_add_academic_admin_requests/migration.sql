-- CreateEnum
CREATE TYPE "StudyMode" AS ENUM ('REGULAR', 'EXTENSION');

-- CreateEnum
CREATE TYPE "RequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CourseChangeType" AS ENUM ('ADD', 'DROP');

-- AlterTable
ALTER TABLE "Student" ADD COLUMN "studyMode" "StudyMode" NOT NULL DEFAULT 'REGULAR';

-- AlterTable
ALTER TABLE "FeeStructure" ADD COLUMN "studyMode" "StudyMode" NOT NULL DEFAULT 'REGULAR';

-- DropIndex
DROP INDEX IF EXISTS "FeeStructure_programId_semesterId_key";

-- CreateIndex
CREATE UNIQUE INDEX "FeeStructure_programId_semesterId_studyMode_key" ON "FeeStructure"("programId", "semesterId", "studyMode");

-- CreateTable
CREATE TABLE "LateRegistrationRequest" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "semesterId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "RequestStatus" NOT NULL DEFAULT 'PENDING',
    "lateFeeAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LateRegistrationRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourseChangeRequest" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "semesterId" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "sectionId" TEXT,
    "type" "CourseChangeType" NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "RequestStatus" NOT NULL DEFAULT 'PENDING',
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourseChangeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LateRegistrationRequest_studentId_semesterId_key" ON "LateRegistrationRequest"("studentId", "semesterId");
CREATE INDEX "LateRegistrationRequest_studentId_idx" ON "LateRegistrationRequest"("studentId");
CREATE INDEX "LateRegistrationRequest_semesterId_idx" ON "LateRegistrationRequest"("semesterId");
CREATE INDEX "LateRegistrationRequest_status_idx" ON "LateRegistrationRequest"("status");

CREATE INDEX "CourseChangeRequest_studentId_semesterId_idx" ON "CourseChangeRequest"("studentId", "semesterId");
CREATE INDEX "CourseChangeRequest_status_idx" ON "CourseChangeRequest"("status");
CREATE INDEX "CourseChangeRequest_type_idx" ON "CourseChangeRequest"("type");

-- AddForeignKey
ALTER TABLE "LateRegistrationRequest" ADD CONSTRAINT "LateRegistrationRequest_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LateRegistrationRequest" ADD CONSTRAINT "LateRegistrationRequest_semesterId_fkey" FOREIGN KEY ("semesterId") REFERENCES "AcademicSemester"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LateRegistrationRequest" ADD CONSTRAINT "LateRegistrationRequest_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "CourseChangeRequest" ADD CONSTRAINT "CourseChangeRequest_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourseChangeRequest" ADD CONSTRAINT "CourseChangeRequest_semesterId_fkey" FOREIGN KEY ("semesterId") REFERENCES "AcademicSemester"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CourseChangeRequest" ADD CONSTRAINT "CourseChangeRequest_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CourseChangeRequest" ADD CONSTRAINT "CourseChangeRequest_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
