/**
 * Document metadata and per-document authorization.
 *
 * Files under backend/uploads are never public. Every local file must have a
 * DocumentAsset row that records its category, owning user/student, and
 * related entity. Access is then decided from ownership, role, registrar
 * permissions, and the requester's actual course/section relationship.
 */

const path = require('path');
const prisma = require('./prisma');
const {
  getRegistrarPermissionMatrix,
  hasRegistrarPermission,
} = require('./settings.service');

const UPLOADS_ROOT = path.join(__dirname, '..', '..', 'uploads');

const DOCUMENT_CATEGORIES = Object.freeze({
  ADMISSION_DOCUMENT: 'ADMISSION_DOCUMENT',
  STUDENT_PHOTO: 'STUDENT_PHOTO',
  PROFILE_PHOTO: 'PROFILE_PHOTO',
  WITHDRAWAL_DOCUMENT: 'WITHDRAWAL_DOCUMENT',
  PAYMENT_PROOF: 'PAYMENT_PROOF',
  REGISTRATION_RECEIPT: 'REGISTRATION_RECEIPT',
  MATERIAL: 'MATERIAL',
  SUBMISSION: 'SUBMISSION',
  OTHER: 'OTHER',
});

const REGISTRAR_CATEGORY_PERMISSIONS = Object.freeze({
  ADMISSION_DOCUMENT: ['admissions.view'],
  STUDENT_PHOTO: ['students.view'],
  PROFILE_PHOTO: ['students.view'],
  WITHDRAWAL_DOCUMENT: ['withdrawals.view'],
  PAYMENT_PROOF: ['finance.view'],
  REGISTRATION_RECEIPT: ['finance.view', 'registrations.view'],
});

class DocumentAccessError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'DocumentAccessError';
    this.statusCode = statusCode;
    this.status = statusCode;
  }
}

/**
 * Convert a legacy URL, absolute filesystem path, or uploads-relative path to a
 * normalized POSIX path relative to backend/uploads. Returns null when the
 * value is not a safe local upload path.
 */
function normalizeDocumentPath(input) {
  if (typeof input !== 'string') return null;
  let value = input.trim();
  if (!value || value.includes('\0') || /[\r\n]/.test(value)) return null;

  // Query strings and fragments are never part of a stored filename.
  value = value.split('?')[0].split('#')[0];

  let decoded;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }

  if (/^[a-z][a-z0-9+.-]*:/i.test(decoded)) return null; // external URL/scheme
  decoded = decoded.replace(/\\/g, '/');

  const uploadsMarker = '/uploads/';
  const markerIndex = decoded.lastIndexOf(uploadsMarker);
  if (markerIndex >= 0) {
    decoded = decoded.slice(markerIndex + uploadsMarker.length);
  } else if (decoded.startsWith('uploads/')) {
    decoded = decoded.slice('uploads/'.length);
  } else if (decoded === '/uploads' || decoded === 'uploads') {
    return null;
  }

  if (!decoded || decoded.startsWith('/')) return null;

  const normalized = path.posix.normalize(decoded);
  if (!normalized || normalized === '.' || normalized.startsWith('../')) return null;

  const segments = normalized.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;

  return normalized;
}

function toPublicDocumentUrl(storagePath) {
  const normalized = normalizeDocumentPath(storagePath);
  return normalized ? `/uploads/${normalized}` : null;
}

function absolutePathFor(storagePath) {
  const normalized = normalizeDocumentPath(storagePath);
  if (!normalized) return null;
  const resolved = path.resolve(UPLOADS_ROOT, ...normalized.split('/'));
  if (resolved !== UPLOADS_ROOT && !resolved.startsWith(UPLOADS_ROOT + path.sep)) return null;
  return resolved;
}

function requiredRegistrarPermissions(category) {
  return REGISTRAR_CATEGORY_PERMISSIONS[category] || [];
}

/**
 * Pure access decision. Database-derived relationship flags are passed in so
 * this function can be unit-tested without Prisma.
 *
 * relationships:
 *   teachesStudent   - instructor teaches a section containing asset.studentId
 *   teachesCourse    - instructor teaches the course behind a material/submission
 *   enrolledInCourse - student is enrolled in the course behind a material
 */
function canAccessDocument({ user, asset, registrarMatrix = null, relationships = {} }) {
  if (!user || !asset) return false;

  if (user.role === 'ADMIN') return true;
  if (asset.ownerUserId && asset.ownerUserId === user.id) return true;

  if (user.role === 'REGISTRAR') {
    const required = requiredRegistrarPermissions(asset.category);
    if (required.length === 0) return false;
    return required.some((permission) =>
      hasRegistrarPermission(registrarMatrix, user.registrarRole, permission)
    );
  }

  if (user.role === 'INSTRUCTOR') {
    if (asset.category === DOCUMENT_CATEGORIES.STUDENT_PHOTO
      || asset.category === DOCUMENT_CATEGORIES.PROFILE_PHOTO) {
      return Boolean(relationships.teachesStudent);
    }
    if (asset.category === DOCUMENT_CATEGORIES.MATERIAL
      || asset.category === DOCUMENT_CATEGORIES.SUBMISSION) {
      return Boolean(relationships.teachesCourse);
    }
    return false;
  }

  if (user.role === 'STUDENT') {
    if (asset.category === DOCUMENT_CATEGORIES.MATERIAL) {
      return Boolean(relationships.enrolledInCourse);
    }
    return false;
  }

  return false;
}

async function getStudentIdForUser(userId) {
  if (!userId) return null;
  const student = await prisma.student.findUnique({
    where: { userId },
    select: { id: true },
  });
  return student?.id || null;
}

async function instructorTeachesStudent(userId, studentId) {
  if (!userId || !studentId) return false;
  const sectionEnrollment = await prisma.sectionEnrollment.findFirst({
    where: {
      studentId,
      section: { instructor: { userId } },
    },
    select: { id: true },
  });
  if (sectionEnrollment) return true;

  const legacyEnrollment = await prisma.enrollment.findFirst({
    where: {
      studentId,
      course: { instructor: { userId } },
    },
    select: { id: true },
  });
  return Boolean(legacyEnrollment);
}

async function studentEnrolledInCourse(userId, courseId) {
  if (!userId || !courseId) return false;
  const studentId = await getStudentIdForUser(userId);
  if (!studentId) return false;

  const sectionEnrollment = await prisma.sectionEnrollment.findFirst({
    where: {
      studentId,
      section: { courseId },
    },
    select: { id: true },
  });
  if (sectionEnrollment) return true;

  const legacyEnrollment = await prisma.enrollment.findFirst({
    where: { studentId, courseId },
    select: { id: true },
  });
  return Boolean(legacyEnrollment);
}

async function loadRelationships(user, asset) {
  const relationships = {};

  let studentId = asset.studentId;
  if (!studentId && asset.ownerUserId) {
    studentId = await getStudentIdForUser(asset.ownerUserId);
  }

  if (user.role === 'INSTRUCTOR' && studentId) {
    relationships.teachesStudent = await instructorTeachesStudent(user.id, studentId);
  }

  if (asset.entityType === 'Material' && asset.entityId) {
    const material = await prisma.material.findUnique({
      where: { id: asset.entityId },
      select: {
        courseId: true,
        course: { select: { instructor: { select: { userId: true } } } },
      },
    });
    if (material) {
      relationships.teachesCourse = material.course?.instructor?.userId === user.id;
      if (user.role === 'STUDENT') {
        relationships.enrolledInCourse = await studentEnrolledInCourse(user.id, material.courseId);
      }
    }
  }

  if (asset.entityType === 'Submission' && asset.entityId) {
    const submission = await prisma.submission.findUnique({
      where: { id: asset.entityId },
      select: {
        assignment: {
          select: {
            courseId: true,
            course: { select: { instructor: { select: { userId: true } } } },
          },
        },
      },
    });
    if (submission) {
      relationships.teachesCourse =
        submission.assignment?.course?.instructor?.userId === user.id;
      if (user.role === 'STUDENT') {
        relationships.enrolledInCourse = await studentEnrolledInCourse(
          user.id,
          submission.assignment?.courseId
        );
      }
    }
  }

  return relationships;
}

function definedDocumentFields(input = {}) {
  const fields = [
    'originalUrl',
    'category',
    'subCategory',
    'ownerUserId',
    'studentId',
    'admissionId',
    'entityType',
    'entityId',
    'uploadedBy',
    'mimeType',
    'sizeBytes',
  ];
  const data = {};
  for (const field of fields) {
    if (input[field] !== undefined && input[field] !== null) data[field] = input[field];
  }
  return data;
}

/**
 * Create or update the metadata row for a stored document. Safe to call for
 * legacy paths and repeated uploads; storagePath is unique.
 */
async function registerDocument(input, client = prisma) {
  const storagePath = normalizeDocumentPath(input?.storagePath || input?.originalUrl);
  if (!storagePath) return null;

  const data = definedDocumentFields(input);
  if (!data.category) throw new Error('Document category is required');
  data.originalUrl = data.originalUrl || toPublicDocumentUrl(storagePath);

  return client.documentAsset.upsert({
    where: { storagePath },
    create: { storagePath, ...data },
    update: data,
  });
}

async function registerUploadedFile(file, meta = {}, client = prisma) {
  if (!file) return null;
  const storagePath = normalizeDocumentPath(file.path)
    || normalizeDocumentPath(`${meta.directory || ''}/${file.filename}`);
  if (!storagePath) return null;
  return registerDocument({
    storagePath,
    originalUrl: toPublicDocumentUrl(storagePath),
    mimeType: file.mimetype || meta.mimeType,
    sizeBytes: typeof file.size === 'number' ? file.size : meta.sizeBytes,
    ...meta,
  }, client);
}

/**
 * Resolve and authorize a request for /uploads/<path>.
 * Throws DocumentAccessError with 400/403/404 so callers do not reveal whether
 * an unauthorized document exists.
 */
async function resolveDocumentForRequest(user, rawPath) {
  if (!user) throw new DocumentAccessError(401, 'Authentication required');

  const storagePath = normalizeDocumentPath(rawPath);
  if (!storagePath) throw new DocumentAccessError(400, 'Invalid file path');

  const asset = await prisma.documentAsset.findUnique({ where: { storagePath } });
  if (!asset) throw new DocumentAccessError(404, 'File not found');

  const registrarMatrix = user.role === 'REGISTRAR'
    ? await getRegistrarPermissionMatrix()
    : null;
  const relationships = await loadRelationships(user, asset);

  if (!canAccessDocument({ user, asset, registrarMatrix, relationships })) {
    throw new DocumentAccessError(403, 'You do not have permission to access this document');
  }

  const absolutePath = absolutePathFor(storagePath);
  if (!absolutePath) throw new DocumentAccessError(404, 'File not found');

  return { asset, storagePath, absolutePath };
}

module.exports = {
  UPLOADS_ROOT,
  DOCUMENT_CATEGORIES,
  REGISTRAR_CATEGORY_PERMISSIONS,
  DocumentAccessError,
  normalizeDocumentPath,
  toPublicDocumentUrl,
  absolutePathFor,
  requiredRegistrarPermissions,
  canAccessDocument,
  registerDocument,
  registerUploadedFile,
  resolveDocumentForRequest,
};
