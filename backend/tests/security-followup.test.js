/**
 * Follow-up regressions ported from the atlas-security-fixes patch:
 *   - refresh tokens are bound to the password version (revoked on change)
 *   - password reset/change enforce the shared strong password policy
 *   - assignment submissions cannot be edited after grading and reject unsafe links
 *   - assignment grades must be numeric and in range
 *   - registration receipts record the outstanding balance, not the invoice total
 *   - finance report includes every settled payment status
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const prisma = require('../src/services/prisma');
const { generateRefreshToken, passwordVersion } = require('../src/utils/jwt');
const {
  refreshToken: refreshTokenHandler,
  changePassword,
  resetPassword,
} = require('../src/controllers/auth.controller');
const {
  submitAssignment,
  gradeSubmission,
} = require('../src/controllers/assignment.controller');
const { uploadReceiptAndSubmit } = require('../src/controllers/registration.controller');
const { getReportSummary } = require('../src/controllers/reports.controller');

function patch(t, object, method, implementation) {
  const original = object[method];
  object[method] = implementation;
  t.after(() => {
    object[method] = original;
  });
}

function mockRes() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function req(user, { params = {}, body = {}, query = {} } = {}) {
  return { user, params, body, query, headers: {} };
}

const asStudent = { id: 'user-student-1', role: 'STUDENT' };
const asAdmin = { id: 'user-admin', role: 'ADMIN', adminRole: 'SUPER_ADMIN' };

// ── Token revocation on password change ───────────────────────────────────

test('refresh tokens are bound to the password version', async (t) => {
  const originalJwt = process.env.JWT_SECRET;
  const originalRefresh = process.env.REFRESH_SECRET;
  process.env.JWT_SECRET = 'test-jwt-secret';
  process.env.REFRESH_SECRET = 'test-refresh-secret';
  t.after(() => {
    if (originalJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwt;
    if (originalRefresh === undefined) delete process.env.REFRESH_SECRET;
    else process.env.REFRESH_SECRET = originalRefresh;
  });

  const oldToken = generateRefreshToken('user-1', 'hash-old');
  const newToken = generateRefreshToken('user-1', 'hash-new');
  assert.notEqual(passwordVersion('hash-old'), passwordVersion('hash-new'));

  patch(t, prisma.user, 'findUnique', async () => ({
    id: 'user-1',
    role: 'STUDENT',
    adminRole: null,
    registrarRole: null,
    password: 'hash-new',
  }));

  const staleRes = mockRes();
  await refreshTokenHandler({ body: { refreshToken: oldToken } }, staleRes);
  assert.equal(staleRes.statusCode, 401);

  const freshRes = mockRes();
  await refreshTokenHandler({ body: { refreshToken: newToken } }, freshRes);
  assert.equal(freshRes.statusCode, 200, JSON.stringify(freshRes.body));
  assert.ok(freshRes.body.accessToken);
});

test('change-password rejects weak or unchanged passwords before touching the database', async (t) => {
  let dbTouched = false;
  patch(t, prisma.user, 'findUnique', async () => {
    dbTouched = true;
    return null;
  });

  const weakRes = mockRes();
  await changePassword(
    req(asStudent, { body: { currentPassword: 'Old-Passw0rd!', newPassword: 'short' } }),
    weakRes
  );
  assert.equal(weakRes.statusCode, 400);
  assert.match(weakRes.body.message, /security policy/i);
  assert.equal(dbTouched, false);

  const sameRes = mockRes();
  await changePassword(
    req(asStudent, {
      body: { currentPassword: 'Str0ng-Passw0rd!', newPassword: 'Str0ng-Passw0rd!' },
    }),
    sameRes
  );
  assert.equal(sameRes.statusCode, 400);
  assert.equal(dbTouched, false);
});

test('reset-password enforces the shared password policy', async () => {
  const res = mockRes();
  await resetPassword(
    { params: { token: 'reset-token' }, body: { newPassword: 'weakpass' } },
    res
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /security policy/i);
});

// ── Assignment submission / grading guards ────────────────────────────────

test('submitted assignments reject non-http(s) file links', async (t) => {
  patch(t, prisma.assignment, 'findUnique', async () => ({ id: 'asg-1', courseId: 'course-a' }));
  let created = false;
  patch(t, prisma.submission, 'create', async () => {
    created = true;
  });

  const res = mockRes();
  await submitAssignment(
    req(asStudent, { body: { assignmentId: 'asg-1', fileUrl: 'javascript:alert(1)' } }),
    res
  );
  assert.equal(res.statusCode, 400);
  assert.equal(created, false);
});

test('a graded submission cannot be overwritten by the student', async (t) => {
  patch(t, prisma.assignment, 'findUnique', async () => ({ id: 'asg-1', courseId: 'course-a' }));
  patch(t, prisma.student, 'findUnique', async () => ({ id: 'student-1' }));
  patch(t, prisma.enrollment, 'findFirst', async () => ({ id: 'enr-1' }));
  patch(t, prisma.sectionEnrollment, 'findFirst', async () => null);
  patch(t, prisma.submission, 'findUnique', async () => ({
    id: 'sub-1',
    assignmentId: 'asg-1',
    studentId: 'user-student-1',
    gradedAt: new Date(),
  }));
  let updated = false;
  patch(t, prisma.submission, 'update', async () => {
    updated = true;
  });

  const res = mockRes();
  await submitAssignment(
    req(asStudent, { body: { assignmentId: 'asg-1', content: 'rewritten' } }),
    res
  );
  assert.equal(res.statusCode, 409);
  assert.equal(updated, false);
});

test('assignment grades must be numeric', async (t) => {
  patch(t, prisma.submission, 'findUnique', async () => ({
    id: 'sub-1',
    assignmentId: 'asg-1',
    studentId: 'user-student-1',
    grade: null,
    Assignment: { totalPoints: 100, courseId: 'course-a' },
  }));
  let updated = false;
  patch(t, prisma.submission, 'update', async () => {
    updated = true;
  });

  const res = mockRes();
  await gradeSubmission(
    req(asAdmin, { params: { submissionId: 'sub-1' }, body: { grade: 'abc' } }),
    res
  );
  assert.equal(res.statusCode, 400);
  assert.equal(updated, false);
});

// ── Registration receipt amount ───────────────────────────────────────────

test('registration proof payment records the outstanding balance', async (t) => {
  patch(t, prisma.semesterRegistration, 'findUnique', async () => ({
    id: 'reg-1',
    studentId: 'student-1',
    semesterId: 'sem-1',
    status: 'DRAFT',
    student: { userId: 'user-1', programId: 'prog-1', studentId: 'CS-26-0001' },
  }));
  patch(t, prisma.user, 'findMany', async () => []);

  let createdPayment = null;
  const tx = {
    invoice: {
      findFirst: async () => ({ id: 'inv-1', totalAmount: 1000, dueAmount: 400 }),
    },
    payment: {
      create: async ({ data }) => {
        createdPayment = data;
        return { id: 'pay-1', ...data };
      },
    },
    documentAsset: { upsert: async ({ create }) => create },
    semesterRegistration: { update: async ({ data }) => data },
    auditLog: { create: async ({ data }) => data },
  };
  patch(t, prisma, '$transaction', async (work) => work(tx));

  const res = mockRes();
  await uploadReceiptAndSubmit(
    {
      user: { id: 'user-1' },
      params: { id: 'reg-1' },
      file: { filename: 'receipt.png', mimetype: 'image/png', size: 123 },
      body: {},
    },
    res
  );

  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(createdPayment.amount, 400);
});

// ── Finance report status filter ──────────────────────────────────────────

test('finance report counts approved, successful, and provider-success payments', async (t) => {
  patch(t, prisma.student, 'count', async () => 1);
  patch(t, prisma.admissionApplication, 'count', async () => 0);
  patch(t, prisma.semesterRegistration, 'count', async () => 0);
  patch(t, prisma.invoice, 'count', async () => 0);
  patch(t, prisma.invoice, 'aggregate', async () => ({
    _sum: { totalAmount: 0, paidAmount: 0, dueAmount: 0 },
  }));
  patch(t, prisma.academicWarning, 'count', async () => 0);
  patch(t, prisma.exitExamRecord, 'count', async () => 0);

  let paymentWhere = null;
  patch(t, prisma.payment, 'aggregate', async (args) => {
    paymentWhere = args.where;
    return { _sum: { amount: 250 }, _count: 1 };
  });

  const res = mockRes();
  await getReportSummary(req(asAdmin), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(paymentWhere, {
    status: { in: ['APPROVED', 'SUCCESSFUL', 'SUCCESS'] },
  });
  assert.equal(res.body.data.finance.approvedPaymentAmount, 250);
});
