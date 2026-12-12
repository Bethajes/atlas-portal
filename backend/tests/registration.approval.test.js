/**
 * Registration approval idempotency and state guards. The transaction is
 * mocked so duplicate approvals can be asserted without database writes.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const prisma = require('../src/services/prisma');
const {
  approveRegistration,
  rejectRegistration,
} = require('../src/services/registration.service');

/** Patch Prisma proxy methods directly; restore after each test. */
function patch(t, object, method, implementation) {
  const original = object[method];
  object[method] = implementation;
  t.after(() => {
    object[method] = original;
  });
}

function registrationRecord(overrides = {}) {
  return {
    id: 'reg-1',
    studentId: 'student-1',
    semesterId: 'sem1',
    status: 'APPROVED',
    totalCredits: 9,
    student: {
      id: 'student-1',
      user: { id: 'user-1', name: 'Test Student' },
      program: { id: 'program-1', name: 'Computer Science' },
    },
    academicSemester: { id: 'sem1', name: 'Fall 2026', type: 'FALL' },
    registrationCourse: [],
    ...overrides,
  };
}

test('approving an already-approved registration is a no-op', async (t) => {
  const registration = registrationRecord();
  patch(t, prisma, '$transaction', async (callback) => callback({
    semesterRegistration: {
      findUnique: async () => registration,
      update: async () => {
        throw new Error('must not update an approved registration');
      },
    },
    sectionEnrollment: {
      create: async () => {
        throw new Error('must not create enrollments');
      },
    },
    enrollment: {
      create: async () => {
        throw new Error('must not create legacy enrollments');
      },
    },
  }));

  const result = await approveRegistration('reg-1', 'registrar-1');
  assert.equal(result.alreadyApproved, true);
  assert.equal(result.enrolledCount, 0);
  assert.equal(result.totalCredits, 9);
});

test('approving a draft registration is rejected', async (t) => {
  const registration = registrationRecord({ status: 'DRAFT' });
  patch(t, prisma, '$transaction', async (callback) => callback({
    semesterRegistration: { findUnique: async () => registration },
  }));

  await assert.rejects(
    approveRegistration('reg-1', 'registrar-1'),
    (error) => error.statusCode === 409 && /Only submitted registrations/.test(error.message)
  );
});

test('approving a missing registration returns 404', async (t) => {
  patch(t, prisma, '$transaction', async (callback) => callback({
    semesterRegistration: { findUnique: async () => null },
  }));

  await assert.rejects(
    approveRegistration('missing', 'registrar-1'),
    (error) => error.statusCode === 404
  );
});

test('an approved registration cannot be rejected', async (t) => {
  patch(t, prisma.semesterRegistration, 'findUnique', async () => ({
    id: 'reg-1',
    status: 'APPROVED',
    studentId: 'student-1',
    student: { user: { id: 'user-1' } },
    academicSemester: { name: 'Fall 2026' },
  }));

  await assert.rejects(
    rejectRegistration('reg-1', 'late change', 'registrar-1'),
    (error) => error.statusCode === 409 && /cannot be rejected/.test(error.message)
  );
});
