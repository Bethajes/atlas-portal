-- Additive document metadata table. Existing upload files and legacy URL
-- columns are preserved; this migration only registers known references so
-- /uploads can enforce per-document authorization without deleting anything.

CREATE TABLE "DocumentAsset" (
    "id" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "originalUrl" TEXT,
    "category" TEXT NOT NULL,
    "subCategory" TEXT,
    "ownerUserId" TEXT,
    "studentId" TEXT,
    "admissionId" TEXT,
    "entityType" TEXT,
    "entityId" TEXT,
    "uploadedBy" TEXT,
    "mimeType" TEXT,
    "sizeBytes" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentAsset_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DocumentAsset_storagePath_key" ON "DocumentAsset"("storagePath");
CREATE INDEX "DocumentAsset_category_idx" ON "DocumentAsset"("category");
CREATE INDEX "DocumentAsset_ownerUserId_idx" ON "DocumentAsset"("ownerUserId");
CREATE INDEX "DocumentAsset_studentId_idx" ON "DocumentAsset"("studentId");
CREATE INDEX "DocumentAsset_admissionId_idx" ON "DocumentAsset"("admissionId");
CREATE INDEX "DocumentAsset_entityType_entityId_idx" ON "DocumentAsset"("entityType", "entityId");

-- Admission uploads: photo, transcript, and identity document.
-- If the application has already been converted to a student, link ownership.
INSERT INTO "DocumentAsset" (
    "id", "storagePath", "originalUrl", "category", "subCategory",
    "ownerUserId", "studentId", "admissionId", "entityType", "entityId",
    "createdAt", "updatedAt"
)
SELECT
    gen_random_uuid()::text,
    substring(doc.url from '/uploads/(.*)$'),
    doc.url,
    'ADMISSION_DOCUMENT',
    doc.sub_category,
    s."userId",
    s."id",
    a."id",
    'AdmissionApplication',
    a."id",
    a."createdAt",
    a."updatedAt"
FROM "AdmissionApplication" a
CROSS JOIN LATERAL (
    VALUES
        (a."documents"->>'photoUrl', 'PHOTO'),
        (a."documents"->>'transcriptUrl', 'TRANSCRIPT'),
        (a."documents"->>'idDocumentUrl', 'ID_DOCUMENT')
) AS doc(url, sub_category)
LEFT JOIN "Student" s ON s."admissionId" = a."id"
WHERE doc.url LIKE '%/uploads/%' OR doc.url LIKE '/uploads/%'
ON CONFLICT ("storagePath") DO UPDATE SET
    "ownerUserId" = COALESCE(EXCLUDED."ownerUserId", "DocumentAsset"."ownerUserId"),
    "studentId" = COALESCE(EXCLUDED."studentId", "DocumentAsset"."studentId"),
    "admissionId" = COALESCE(EXCLUDED."admissionId", "DocumentAsset"."admissionId"),
    "updatedAt" = EXCLUDED."updatedAt";

-- Student profile photos (Student.photoUrl and User.profileImage). Category is
-- only set on insert so an admission photo keeps its ADMISSION_DOCUMENT access
-- path while still gaining the student owner.
INSERT INTO "DocumentAsset" (
    "id", "storagePath", "originalUrl", "category", "subCategory",
    "ownerUserId", "studentId", "admissionId", "entityType", "entityId",
    "uploadedBy", "createdAt", "updatedAt"
)
SELECT
    gen_random_uuid()::text,
    substring(s."photoUrl" from '/uploads/(.*)$'),
    s."photoUrl",
    'STUDENT_PHOTO',
    NULL,
    s."userId",
    s."id",
    s."admissionId",
    'Student',
    s."id",
    s."userId",
    s."createdAt",
    s."updatedAt"
FROM "Student" s
WHERE s."photoUrl" LIKE '%/uploads/%' OR s."photoUrl" LIKE '/uploads/%'
ON CONFLICT ("storagePath") DO UPDATE SET
    "ownerUserId" = COALESCE(EXCLUDED."ownerUserId", "DocumentAsset"."ownerUserId"),
    "studentId" = COALESCE(EXCLUDED."studentId", "DocumentAsset"."studentId"),
    "uploadedBy" = COALESCE(EXCLUDED."uploadedBy", "DocumentAsset"."uploadedBy"),
    "updatedAt" = EXCLUDED."updatedAt";

INSERT INTO "DocumentAsset" (
    "id", "storagePath", "originalUrl", "category", "subCategory",
    "ownerUserId", "studentId", "entityType", "entityId", "uploadedBy",
    "createdAt", "updatedAt"
)
SELECT
    gen_random_uuid()::text,
    substring(u."profileImage" from '/uploads/(.*)$'),
    u."profileImage",
    'PROFILE_PHOTO',
    NULL,
    u."id",
    s."id",
    'User',
    u."id",
    u."id",
    u."createdAt",
    u."updatedAt"
FROM "User" u
LEFT JOIN "Student" s ON s."userId" = u."id"
WHERE u."profileImage" LIKE '%/uploads/%' OR u."profileImage" LIKE '/uploads/%'
ON CONFLICT ("storagePath") DO UPDATE SET
    "ownerUserId" = COALESCE(EXCLUDED."ownerUserId", "DocumentAsset"."ownerUserId"),
    "studentId" = COALESCE(EXCLUDED."studentId", "DocumentAsset"."studentId"),
    "uploadedBy" = COALESCE(EXCLUDED."uploadedBy", "DocumentAsset"."uploadedBy"),
    "updatedAt" = EXCLUDED."updatedAt";

-- Withdrawal supporting documents.
INSERT INTO "DocumentAsset" (
    "id", "storagePath", "originalUrl", "category", "subCategory",
    "ownerUserId", "studentId", "entityType", "entityId", "uploadedBy",
    "createdAt", "updatedAt"
)
SELECT
    gen_random_uuid()::text,
    substring(w."supportingDocumentUrl" from '/uploads/(.*)$'),
    w."supportingDocumentUrl",
    'WITHDRAWAL_DOCUMENT',
    NULL,
    s."userId",
    s."id",
    'WithdrawalRequest',
    w."id",
    s."userId",
    w."createdAt",
    w."updatedAt"
FROM "WithdrawalRequest" w
JOIN "Student" s ON s."id" = w."studentId"
WHERE w."supportingDocumentUrl" LIKE '%/uploads/%' OR w."supportingDocumentUrl" LIKE '/uploads/%'
ON CONFLICT ("storagePath") DO UPDATE SET
    "ownerUserId" = COALESCE(EXCLUDED."ownerUserId", "DocumentAsset"."ownerUserId"),
    "studentId" = COALESCE(EXCLUDED."studentId", "DocumentAsset"."studentId"),
    "uploadedBy" = COALESCE(EXCLUDED."uploadedBy", "DocumentAsset"."uploadedBy"),
    "updatedAt" = EXCLUDED."updatedAt";

-- Payment proofs and registration receipts. Older records stored an absolute
-- filesystem path, so the suffix after /uploads/ is extracted.
INSERT INTO "DocumentAsset" (
    "id", "storagePath", "originalUrl", "category", "subCategory",
    "ownerUserId", "studentId", "entityType", "entityId", "uploadedBy",
    "createdAt", "updatedAt"
)
SELECT
    gen_random_uuid()::text,
    substring(p."proofUrl" from '/uploads/(.*)$'),
    p."proofUrl",
    CASE WHEN p."notes" = 'Registration payment proof'
         THEN 'REGISTRATION_RECEIPT'
         ELSE 'PAYMENT_PROOF'
    END,
    NULL,
    s."userId",
    s."id",
    'Payment',
    p."id",
    s."userId",
    p."createdAt",
    p."updatedAt"
FROM "Payment" p
JOIN "Student" s ON s."id" = p."studentId"
WHERE p."proofUrl" LIKE '%/uploads/%' OR p."proofUrl" LIKE '/uploads/%'
ON CONFLICT ("storagePath") DO UPDATE SET
    "ownerUserId" = COALESCE(EXCLUDED."ownerUserId", "DocumentAsset"."ownerUserId"),
    "studentId" = COALESCE(EXCLUDED."studentId", "DocumentAsset"."studentId"),
    "uploadedBy" = COALESCE(EXCLUDED."uploadedBy", "DocumentAsset"."uploadedBy"),
    "updatedAt" = EXCLUDED."updatedAt";

-- Course materials.
INSERT INTO "DocumentAsset" (
    "id", "storagePath", "originalUrl", "category", "subCategory",
    "entityType", "entityId", "uploadedBy", "createdAt"
)
SELECT
    gen_random_uuid()::text,
    substring(m."fileUrl" from '/uploads/(.*)$'),
    m."fileUrl",
    'MATERIAL',
    NULL,
    'Material',
    m."id",
    m."uploadedBy",
    m."uploadedAt"
FROM "Material" m
WHERE m."fileUrl" LIKE '%/uploads/%' OR m."fileUrl" LIKE '/uploads/%'
ON CONFLICT ("storagePath") DO UPDATE SET
    "uploadedBy" = COALESCE(EXCLUDED."uploadedBy", "DocumentAsset"."uploadedBy"),
    "updatedAt" = CURRENT_TIMESTAMP;

-- Assignment submissions. Submission.studentId references User.id.
INSERT INTO "DocumentAsset" (
    "id", "storagePath", "originalUrl", "category", "subCategory",
    "ownerUserId", "studentId", "entityType", "entityId", "uploadedBy",
    "createdAt"
)
SELECT
    gen_random_uuid()::text,
    substring(sub."fileUrl" from '/uploads/(.*)$'),
    sub."fileUrl",
    'SUBMISSION',
    NULL,
    sub."studentId",
    s."id",
    'Submission',
    sub."id",
    sub."studentId",
    sub."submittedAt"
FROM "Submission" sub
LEFT JOIN "Student" s ON s."userId" = sub."studentId"
WHERE sub."fileUrl" LIKE '%/uploads/%' OR sub."fileUrl" LIKE '/uploads/%'
ON CONFLICT ("storagePath") DO UPDATE SET
    "ownerUserId" = COALESCE(EXCLUDED."ownerUserId", "DocumentAsset"."ownerUserId"),
    "studentId" = COALESCE(EXCLUDED."studentId", "DocumentAsset"."studentId"),
    "uploadedBy" = COALESCE(EXCLUDED."uploadedBy", "DocumentAsset"."uploadedBy"),
    "updatedAt" = CURRENT_TIMESTAMP;
