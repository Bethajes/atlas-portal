-- AlterTable
ALTER TABLE "RegistrationCourse" ADD COLUMN     "sectionId" TEXT;

-- CreateIndex
CREATE INDEX "RegistrationCourse_sectionId_idx" ON "RegistrationCourse"("sectionId");

-- AddForeignKey
ALTER TABLE "RegistrationCourse" ADD CONSTRAINT "RegistrationCourse_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "Section"("id") ON DELETE SET NULL ON UPDATE CASCADE;
