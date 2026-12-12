/**
 * Configurable registrar sub-roles and permission enforcement.
 * Prisma delegates are patched and restored after every test.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const prisma = require('../src/services/prisma');
const {
  DEFAULT_REGISTRAR_PERMISSION_MATRIX,
  normalizeRegistrarPermissionMatrix,
  getRegistrarPermissionMatrix,
  effectiveRegistrarRole,
} = require('../src/services/settings.service');
const {
  requireRegistrarPermission,
  requireRegistrationDecisionPermission,
  requireAdmissionsDecisionPermission,
} = require('../src/middleware/registrarPermission.middleware');
const {
  assignRegistrarRole,
  updateRegistrarPermissionConfig,
} = require('../src/controllers/registrarAccess.controller');

function patch(t, object, method, implementation) {
  const original = object[method];
  object[method] = implementation;
  t.after(() => {
    object[method] = original;
  });
}

function mockSettings(t, matrix = DEFAULT_REGISTRAR_PERMISSION_MATRIX) {
  patch(t, prisma.systemSetting, 'findUnique', async ({ where }) => {
    if (where.key === 'registrar.permissions') return { key: where.key, value: matrix };
    return null;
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

async function runMiddleware(middleware, req) {
  const res = mockRes();
  let nextArg = 'not-called';
  await middleware(req, res, (error) => {
    nextArg = error || 'next';
  });
  return { req, res, nextArg };
}

function registrarReq(registrarRole, body = {}) {
  return {
    user: { id: 'registrar-user', role: 'REGISTRAR', registrarRole },
    body,
  };
}

test('registrar permission matrix filters invalid values and defaults missing roles', async (t) => {
  const normalized = normalizeRegistrarPermissionMatrix({
    ADMISSIONS_OFFICER: ['dashboard.view', 'not.a.permission', 'admissions.view'],
  });

  assert.deepEqual(normalized.ADMISSIONS_OFFICER, ['dashboard.view', 'admissions.view']);
  assert.deepEqual(normalized.SENIOR_REGISTRAR, DEFAULT_REGISTRAR_PERMISSION_MATRIX.SENIOR_REGISTRAR);
  assert.equal(effectiveRegistrarRole({}), 'SENIOR_REGISTRAR');
  assert.equal(effectiveRegistrarRole('FINANCE_OFFICER'), 'FINANCE_OFFICER');

  mockSettings(t, { FINANCE_OFFICER: ['finance.view', 'bogus.permission'] });
  const matrix = await getRegistrarPermissionMatrix();
  assert.deepEqual(matrix.FINANCE_OFFICER, ['finance.view']);
  assert.ok(matrix.REGISTRATION_OFFICER.includes('registrations.approve'));
});

test('admins bypass registrar permission checks', async () => {
  const { nextArg } = await runMiddleware(
    requireRegistrarPermission('finance.manage'),
    { user: { id: 'admin-1', role: 'ADMIN' }, body: {} },
  );
  assert.equal(nextArg, 'next');
});

test('admissions officers can accept admissions but cannot manage finance', async (t) => {
  mockSettings(t);
  patch(t, prisma.user, 'findUnique', async () => ({
    id: 'registrar-user',
    role: 'REGISTRAR',
    registrarRole: 'ADMISSIONS_OFFICER',
  }));

  const allowed = await runMiddleware(
    requireRegistrarPermission('admissions.accept'),
    registrarReq('ADMISSIONS_OFFICER'),
  );
  assert.equal(allowed.nextArg, 'next');
  assert.equal(allowed.req.user.registrarRole, 'ADMISSIONS_OFFICER');

  const denied = await runMiddleware(
    requireRegistrarPermission('finance.manage'),
    registrarReq('ADMISSIONS_OFFICER'),
  );
  assert.equal(denied.res.statusCode, 403);
  assert.equal(denied.res.body.requiredPermission, 'finance.manage');
  assert.equal(denied.res.body.registrarRole, 'ADMISSIONS_OFFICER');
});

test('registration decisions require approve or reject permission by status', async (t) => {
  mockSettings(t);
  let currentRole = 'REGISTRATION_OFFICER';
  patch(t, prisma.user, 'findUnique', async () => ({
    id: 'registrar-user',
    role: 'REGISTRAR',
    registrarRole: currentRole,
  }));

  const approve = await runMiddleware(
    requireRegistrationDecisionPermission,
    registrarReq(currentRole, { status: 'APPROVED' }),
  );
  assert.equal(approve.nextArg, 'next');

  const reject = await runMiddleware(
    requireRegistrationDecisionPermission,
    registrarReq(currentRole, { status: 'REJECTED' }),
  );
  assert.equal(reject.nextArg, 'next');

  currentRole = 'FINANCE_OFFICER';
  const denied = await runMiddleware(
    requireRegistrationDecisionPermission,
    registrarReq(currentRole, { status: 'APPROVED' }),
  );
  assert.equal(denied.res.statusCode, 403);
  assert.equal(denied.res.body.requiredPermission, 'registrations.approve');
});

test('admissions decisions require accept permission only for acceptance', async (t) => {
  mockSettings(t);
  let currentRole = 'ADMISSIONS_OFFICER';
  patch(t, prisma.user, 'findUnique', async () => ({
    id: 'registrar-user',
    role: 'REGISTRAR',
    registrarRole: currentRole,
  }));

  const rejected = await runMiddleware(
    requireAdmissionsDecisionPermission,
    registrarReq(currentRole, { status: 'REJECTED' }),
  );
  assert.equal(rejected.nextArg, 'next');

  currentRole = 'RECORDS_OFFICER';
  const denied = await runMiddleware(
    requireAdmissionsDecisionPermission,
    registrarReq(currentRole, { status: 'ACCEPTED' }),
  );
  assert.equal(denied.res.statusCode, 403);
  assert.equal(denied.res.body.requiredPermission, 'admissions.accept');
});

test('registrar role assignment only targets registrar users', async (t) => {
  patch(t, prisma.user, 'findUnique', async () => ({ id: 'student-user', role: 'STUDENT' }));
  const res = mockRes();

  await assignRegistrarRole(
    {
      user: { id: 'admin-1', role: 'ADMIN' },
      params: { userId: 'student-user' },
      body: { registrarRole: 'FINANCE_OFFICER' },
    },
    res,
  );

  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /only be assigned to registrar users/);
});

test('permission matrix updates reject unknown permissions', async () => {
  const res = mockRes();
  await updateRegistrarPermissionConfig(
    {
      user: { id: 'admin-1', role: 'ADMIN' },
      body: {
        permissions: {
          SENIOR_REGISTRAR: ['dashboard.view'],
          ADMISSIONS_OFFICER: ['unknown.permission'],
          REGISTRATION_OFFICER: [],
          FINANCE_OFFICER: [],
          RECORDS_OFFICER: [],
        },
      },
    },
    res,
  );

  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /Invalid permissions/);
});
