/**
 * P0 remediation regressions:
 *   R-01 safe user DTOs (no credentials in API payloads)
 *   R-02 document-aware /uploads authorization
 *   R-03 no query-string access tokens
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const prisma = require('../src/services/prisma');
const { getDepartmentById, getStudentProfile } = require('../src/controllers/academic.controller');
const { getMe } = require('../src/controllers/auth.controller');
const {
  DOCUMENT_CATEGORIES,
  normalizeDocumentPath,
  canAccessDocument,
  registerDocument,
  resolveDocumentForRequest,
  toPublicDocumentUrl,
  DocumentAccessError,
} = require('../src/services/documentAsset.service');
const { sanitizeUserGraph, FORBIDDEN_USER_FIELDS } = require('../src/utils/safeUser');
const fs = require('fs');
const path = require('path');

function patch(t, object, method, implementation) {
  const original = object[method];
  object[method] = implementation;
  t.after(() => {
    object[method] = original;
  });
}

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function assertNoSensitiveKeys(value, location = 'payload') {
  if (!value || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value)) {
    assert.ok(
      !FORBIDDEN_USER_FIELDS.includes(key),
      `${location}.${key} must not be present in an API response`
    );
    assertNoSensitiveKeys(entry, `${location}.${key}`);
  }
}

function user(overrides = {}) {
  return {
    id: 'user-1',
    role: 'STUDENT',
    name: 'Test User',
    institutionalEmail: 'test@atlas.edu.et',
    ...overrides,
  };
}

const studentAsset = {
  id: 'asset-1',
  storagePath: 'admissions/idDocument-1.jpg',
  category: DOCUMENT_CATEGORIES.ADMISSION_DOCUMENT,
  ownerUserId: 'student-a',
  studentId: 'student-row-a',
  admissionId: 'admission-1',
  entityType: 'AdmissionApplication',
  entityId: 'admission-1',
};

test('R-02: document paths are normalized and traversal/external paths are rejected', () => {
  assert.equal(normalizeDocumentPath('/uploads/admissions/a.jpg'), 'admissions/a.jpg');
  assert.equal(
    normalizeDocumentPath('/home/atlas/backend/uploads/receipts/proof.pdf'),
    'receipts/proof.pdf'
  );
  assert.equal(normalizeDocumentPath('uploads/students/photo.png'), 'students/photo.png');
  assert.equal(normalizeDocumentPath('/uploads/../etc/passwd'), null);
  assert.equal(normalizeDocumentPath('/uploads/%2e%2e/%2e%2e/etc/passwd'), null);
  assert.equal(normalizeDocumentPath('/uploads/admissions/..%2f..%2fsecret'), null);
  assert.equal(normalizeDocumentPath('https://evil.example/uploads/a.jpg'), null);
  assert.equal(normalizeDocumentPath('C:\\Windows\\system.ini'), null);
  assert.equal(normalizeDocumentPath('/uploads/'), null);
  assert.equal(normalizeDocumentPath(null), null);
});

test('R-02: a student may access their own document', () => {
  const allowed = canAccessDocument({
    user: user({ id: 'student-a' }),
    asset: studentAsset,
  });
  assert.equal(allowed, true);
});

test('R-02: a student cannot access another student document', () => {
  const allowed = canAccessDocument({
    user: user({ id: 'student-b' }),
    asset: studentAsset,
  });
  assert.equal(allowed, false);
});

test('R-02: registrar access is category- and permission-specific', () => {
  const admissionsOfficer = user({ id: 'reg-1', role: 'REGISTRAR', registrarRole: 'ADMISSIONS_OFFICER' });
  const financeOfficer = user({ id: 'reg-2', role: 'REGISTRAR', registrarRole: 'FINANCE_OFFICER' });

  const admissionsMatrix = {
    ADMISSIONS_OFFICER: ['admissions.view'],
    FINANCE_OFFICER: ['finance.view'],
  };

  assert.equal(
    canAccessDocument({ user: admissionsOfficer, asset: studentAsset, registrarMatrix: admissionsMatrix }),
    true
  );
  assert.equal(
    canAccessDocument({ user: financeOfficer, asset: studentAsset, registrarMatrix: admissionsMatrix }),
    false
  );

  const paymentAsset = {
    ...studentAsset,
    storagePath: 'receipts/proof.jpg',
    category: DOCUMENT_CATEGORIES.PAYMENT_PROOF,
  };
  assert.equal(
    canAccessDocument({ user: financeOfficer, asset: paymentAsset, registrarMatrix: admissionsMatrix }),
    true
  );
  assert.equal(
    canAccessDocument({ user: admissionsOfficer, asset: paymentAsset, registrarMatrix: admissionsMatrix }),
    false
  );
});

test('R-02: instructors are scoped to their own students and courses', () => {
  const instructor = user({ id: 'instructor-1', role: 'INSTRUCTOR' });
  const photoAsset = {
    ...studentAsset,
    storagePath: 'students/photo.jpg',
    category: DOCUMENT_CATEGORIES.STUDENT_PHOTO,
  };

  assert.equal(
    canAccessDocument({ user: instructor, asset: photoAsset, relationships: { teachesStudent: true } }),
    true
  );
  assert.equal(
    canAccessDocument({ user: instructor, asset: photoAsset, relationships: { teachesStudent: false } }),
    false
  );

  const materialAsset = {
    ...studentAsset,
    ownerUserId: null,
    studentId: null,
    storagePath: 'materials/slides.pdf',
    category: DOCUMENT_CATEGORIES.MATERIAL,
  };
  assert.equal(
    canAccessDocument({ user: instructor, asset: materialAsset, relationships: { teachesCourse: true } }),
    true
  );
  assert.equal(
    canAccessDocument({ user: instructor, asset: materialAsset, relationships: { teachesCourse: false } }),
    false
  );
});

test('R-02: unregistered upload paths are denied instead of served from disk', async (t) => {
  patch(t, prisma.documentAsset, 'findUnique', async () => null);

  await assert.rejects(
    () => resolveDocumentForRequest(user(), '/uploads/admissions/orphan.jpg'),
    (error) => error instanceof DocumentAccessError && error.statusCode === 404
  );
});

test('R-02: authorized owner resolution returns the stored asset and safe absolute path', async (t) => {
  patch(t, prisma.documentAsset, 'findUnique', async ({ where }) => ({
    ...studentAsset,
    storagePath: where.storagePath,
  }));

  const resolved = await resolveDocumentForRequest(
    user({ id: 'student-a' }),
    '/uploads/admissions/idDocument-1.jpg'
  );
  assert.equal(resolved.asset.storagePath, 'admissions/idDocument-1.jpg');
  assert.match(resolved.absolutePath, /backend[\\/]uploads[\\/]admissions[\\/]idDocument-1\.jpg$/);
});

test('R-02: new uploads register normalized metadata instead of raw filesystem paths', async (t) => {
  let captured = null;
  patch(t, prisma.documentAsset, 'upsert', async (args) => {
    captured = args;
    return { id: 'asset-new', ...args.create };
  });

  const asset = await registerDocument({
    storagePath: '/home/atlas/backend/uploads/receipts/new-proof.jpg',
    category: DOCUMENT_CATEGORIES.PAYMENT_PROOF,
    ownerUserId: 'user-1',
    studentId: 'student-row-1',
    entityType: 'Payment',
    entityId: 'payment-1',
    mimeType: 'image/jpeg',
    sizeBytes: 1234,
  });

  assert.equal(asset.storagePath, 'receipts/new-proof.jpg');
  assert.equal(captured.where.storagePath, 'receipts/new-proof.jpg');
  assert.equal(captured.create.category, DOCUMENT_CATEGORIES.PAYMENT_PROOF);
  assert.equal(captured.create.originalUrl, '/uploads/receipts/new-proof.jpg');
  assert.equal(toPublicDocumentUrl('/home/atlas/backend/uploads/receipts/new-proof.jpg'), '/uploads/receipts/new-proof.jpg');
});

test('R-03: /uploads is wired to header authentication only', () => {
  const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(serverSource, /app\.use\('\/uploads', authenticateToken, serveDocumentAsset\)/);
  assert.doesNotMatch(serverSource, /authenticateTokenOrQuery/);
  assert.doesNotMatch(serverSource, /req\.query\?*\.token/);
});

test('R-01: public department response omits password hashes and recovery data', async (t) => {
  patch(t, prisma.department, 'findUnique', async () => ({
    id: 'dept-1',
    name: 'Computer Science',
    code: 'CS',
    programs: [],
    courses: [],
    instructors: [
      {
        id: 'instructor-row-1',
        employeeId: 'EMP-1',
        user: {
          id: 'instructor-user-1',
          name: 'Instructor One',
          profileImage: null,
          password: '$2b$10$super-secret-hash',
          recoveryEmail: 'private@example.com',
          resetToken: 'raw-reset-token',
        },
      },
    ],
  }));

  const res = mockRes();
  await getDepartmentById({ params: { id: 'dept-1' } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.instructors[0].user.name, 'Instructor One');
  assertNoSensitiveKeys(res.body);
});

test('R-01: a student cannot read another student profile', async (t) => {
  patch(t, prisma.student, 'findUnique', async () => ({
    id: 'student-row-b',
    userId: 'student-b',
    user: { id: 'student-b', name: 'Student B', password: 'hash', recoveryEmail: 'b@example.com' },
    program: null,
    department: null,
    enrollment: [],
  }));

  const res = mockRes();
  await getStudentProfile(
    { user: user({ id: 'student-a' }), params: { id: 'student-row-b' } },
    res
  );

  assert.equal(res.statusCode, 403);
  assert.equal(res.body.success, false);
});

test('R-01: privileged student profile responses are sanitized', async (t) => {
  patch(t, prisma.student, 'findUnique', async () => ({
    id: 'student-row-b',
    userId: 'student-b',
    user: {
      id: 'student-b',
      name: 'Student B',
      password: '$2b$10$hash',
      recoveryEmail: 'b@example.com',
      tokenHash: 'token-hash',
    },
    program: null,
    department: null,
    enrollment: [],
  }));

  const res = mockRes();
  await getStudentProfile(
    { user: user({ id: 'admin-1', role: 'ADMIN' }), params: { id: 'student-row-b' } },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.user.name, 'Student B');
  assertNoSensitiveKeys(res.body);
});

test('R-01: /auth/me never returns credentials even if a query over-selects', async (t) => {
  patch(t, prisma.user, 'findUnique', async () => ({
    id: 'user-1',
    name: 'Test User',
    institutionalEmail: 'test@atlas.edu.et',
    role: 'STUDENT',
    password: '$2b$10$hash',
    recoveryEmail: 'private@example.com',
    resetToken: 'reset',
    student: null,
    instructor: null,
  }));

  const res = mockRes();
  await getMe({ user: { id: 'user-1', role: 'STUDENT' } }, res);

  assert.equal(res.statusCode, 200);
  assertNoSensitiveKeys(res.body);
});

test('R-01: sanitizeUserGraph strips sensitive keys at any depth', () => {
  const sanitized = sanitizeUserGraph({
    id: 'student-1',
    user: { id: 'user-1', name: 'A', password: 'hash', recoveryEmail: 'a@example.com' },
    nested: [{ tokenHash: 'x', safe: true }],
  });

  assert.equal(sanitized.user.password, undefined);
  assert.equal(sanitized.user.recoveryEmail, undefined);
  assert.equal(sanitized.nested[0].tokenHash, undefined);
  assert.equal(sanitized.nested[0].safe, true);
});
