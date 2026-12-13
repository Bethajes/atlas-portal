const test = require('node:test');
const assert = require('node:assert/strict');

const prisma = require('../src/services/prisma');
const emailService = require('../src/services/email.service');
const transferService = require('../src/services/transfer.service');
const withdrawalService = require('../src/services/withdrawal.service');
const readmissionService = require('../src/services/readmission.service');

function patch(target, key, value) {
  const original = target[key];
  target[key] = value;
  return () => { target[key] = original; };
}

function setup(t) {
  const restores = [];
  const push = (target, key, value) => restores.push(patch(target, key, value));
  push(prisma.auditLog, 'create', async () => ({ id: 'audit-1' }));
  push(prisma.notificationPreference, 'findUnique', async () => null);
  push(prisma.notification, 'create', async () => ({ id: 'notification-1' }));
  push(prisma.user, 'findMany', async () => []);
  push(prisma.systemSetting, 'findUnique', async () => null);
  push(prisma.systemSetting, 'findMany', async () => []);
  push(emailService, 'sendNotificationEmail', async () => ({ sent: false }));
  t.after(() => restores.reverse().forEach((restore) => restore()));
  return { push };
}

function patchStaff(push, role = 'REGISTRAR') {
  push(prisma.user, 'findUnique', async () => ({
    id: 'r1',
    role,
    registrarRole: role === 'REGISTRAR' ? 'SENIOR_REGISTRAR' : null,
    institutionalEmail: null,
    recoveryEmail: null,
  }));
}

function makeStudent(overrides = {}) {
  const student = {
    id: 's1',
    userId: 'u-student',
    studentId: 'ATL-001',
    status: 'ACTIVE',
    academicLevel: 'SOPHOMORE',
    enrollmentYear: 2024,
    currentYear: 2,
    currentSemester: 'FALL',
    departmentId: 'd1',
    programId: 'p1',
    cumulativeGPA: 3.2,
    totalCredits: 60,
    registrationStatus: 'APPROVED',
    user: { id: 'u-student', name: 'Sam Student', institutionalEmail: 'sam@atlas.edu.et' },
    department: { id: 'd1', name: 'Nursing', code: 'NUR' },
    program: { id: 'p1', name: 'Nursing', code: 'NUR-BS' },
  };
  return { ...student, ...overrides };
}

function destinationMocks(push, { capacity = null, programDepartmentId = 'd2' } = {}) {
  push(prisma.department, 'findUnique', async () => ({
    id: 'd2',
    name: 'Public Health',
    code: 'PH',
    capacity,
    isDeleted: false,
  }));
  push(prisma.program, 'findUnique', async () => ({
    id: 'p2',
    name: 'Public Health',
    code: 'PH-BS',
    departmentId: programDepartmentId,
    totalCredits: 120,
    isDeleted: false,
  }));
}

test('transfer submission records the request with the student as active applicant', async (t) => {
  const { push } = setup(t);
  const student = makeStudent();
  push(prisma.student, 'findUnique', async () => student);
  destinationMocks(push);
  push(prisma.academicSemester, 'findFirst', async () => ({ id: 'sem1', type: 'FALL', year: 2026, name: 'Fall 2026' }));
  push(prisma.departmentTransferRequest, 'findFirst', async () => null);
  let created = null;
  push(prisma.departmentTransferRequest, 'create', async ({ data }) => {
    created = data;
    return { id: 'tr-1', ...data };
  });

  const request = await transferService.submitTransferRequest({
    userId: 'u-student',
    toDepartmentId: 'd2',
    toProgramId: 'p2',
    semester: 'FALL',
    academicYear: '2026',
    reason: 'Interested in public health.',
  });

  assert.equal(request.id, 'tr-1');
  assert.equal(created.status, 'PENDING');
  assert.equal(created.activeStudentId, 's1');
  assert.equal(created.fromDepartmentId, 'd1');
  assert.equal(created.toDepartmentId, 'd2');
  assert.equal(created.semester, 'FALL');
  assert.ok(created.eligibilitySnapshot.destination.department.id, 'd2');
});

test('transfer submission rejects a destination program from another department', async (t) => {
  const { push } = setup(t);
  push(prisma.student, 'findUnique', async () => makeStudent());
  destinationMocks(push, { programDepartmentId: 'd-other' });
  push(prisma.academicSemester, 'findFirst', async () => ({ id: 'sem1', type: 'FALL', year: 2026 }));

  await assert.rejects(
    () => transferService.submitTransferRequest({
      userId: 'u-student',
      toDepartmentId: 'd2',
      toProgramId: 'p2',
      reason: 'Transfer',
    }),
    (error) => error.statusCode === 400 && /does not belong/.test(error.message),
  );
});

test('transfer submission prevents duplicate active requests', async (t) => {
  const { push } = setup(t);
  push(prisma.student, 'findUnique', async () => makeStudent());
  destinationMocks(push);
  push(prisma.academicSemester, 'findFirst', async () => ({ id: 'sem1', type: 'FALL', year: 2026 }));
  push(prisma.departmentTransferRequest, 'findFirst', async () => ({ id: 'tr-existing', status: 'PENDING' }));

  await assert.rejects(
    () => transferService.submitTransferRequest({
      userId: 'u-student',
      toDepartmentId: 'd2',
      toProgramId: 'p2',
      reason: 'Duplicate',
    }),
    (error) => error.statusCode === 409 && /already have an active/.test(error.message),
  );
});

test('transfer submission blocks a full destination department', async (t) => {
  const { push } = setup(t);
  push(prisma.student, 'findUnique', async () => makeStudent());
  destinationMocks(push, { capacity: 1 });
  push(prisma.academicSemester, 'findFirst', async () => ({ id: 'sem1', type: 'FALL', year: 2026 }));
  push(prisma.departmentTransferRequest, 'findFirst', async () => null);
  push(prisma.student, 'count', async () => 1);

  await assert.rejects(
    () => transferService.submitTransferRequest({
      userId: 'u-student',
      toDepartmentId: 'd2',
      toProgramId: 'p2',
      reason: 'Capacity test',
    }),
    (error) => error.statusCode === 409 && /capacity/.test(error.message),
  );
});

test('non-staff actors cannot review transfer requests', async (t) => {
  const { push } = setup(t);
  patchStaff(push, 'STUDENT');

  await assert.rejects(
    () => transferService.reviewCurrentDepartment({
      requestId: 'tr-1',
      reviewerId: 'u-student',
      decision: 'APPROVED',
    }),
    (error) => error.statusCode === 403,
  );
});

test('course equivalency evaluation stores approved transfer credits', async (t) => {
  const { push } = setup(t);
  patchStaff(push);
  const request = {
    id: 'tr-1',
    studentId: 's1',
    toProgramId: 'p2',
    toDepartmentId: 'd2',
    status: 'CLEARANCE_PENDING',
    reviewComments: null,
    student: { id: 's1', userId: 'u-student', studentId: 'ATL-001' },
    approvals: [{ id: 'approval-1' }],
    equivalencies: [],
  };
  let findUniqueCalls = 0;
  push(prisma.departmentTransferRequest, 'findUnique', async () => {
    findUniqueCalls += 1;
    if (findUniqueCalls === 1) return request;
    if (findUniqueCalls === 2) return { id: request.id, status: request.status, reviewComments: request.reviewComments, studentId: request.studentId };
    return { ...request, ...(updated || {}) };
  });
  push(prisma.sectionEnrollment, 'findMany', async () => [{
    letterGrade: 'A',
    grade: 92,
    section: { course: { id: 'c1', code: 'NUR101', title: 'Anatomy', credits: 3, departmentId: 'd1' } },
  }]);
  push(prisma.enrollment, 'findMany', async () => []);
  push(prisma.programCourse, 'findMany', async () => [{ courseId: 'c2' }]);
  push(prisma.course, 'findMany', async () => [{ id: 'c2', code: 'PH101', title: 'Anatomy', credits: 3, departmentId: 'd2' }]);
  let upsert = null;
  push(prisma.courseEquivalency, 'upsert', async (args) => { upsert = args; return { id: 'eq-1', ...args.create }; });
  push(prisma.courseEquivalency, 'findMany', async () => [{ creditsAwarded: 3, targetCourseId: 'c2' }]);
  let updated = null;
  push(prisma.departmentTransferRequest, 'update', async ({ data }) => { updated = data; return data; });
  push(prisma.transferApproval, 'create', async () => ({}));
  push(prisma, '$transaction', async (fn) => fn(prisma));

  const result = await transferService.evaluateCourseEquivalencies({
    requestId: 'tr-1',
    reviewerId: 'r1',
    equivalencies: [{ sourceCourseId: 'c1', targetCourseId: 'c2', status: 'APPROVED', creditsAwarded: 3 }],
    comments: 'Syllabus reviewed.',
  });

  assert.equal(upsert.where.transferRequestId_sourceCourseId.transferRequestId, 'tr-1');
  assert.equal(upsert.create.status, 'APPROVED');
  assert.equal(upsert.create.creditsAwarded, 3);
  assert.equal(updated.transferableCredits, 3);
  assert.equal(result.transferableCredits, 3);
});

test('transfer finalization moves the student and preserves old department history', async (t) => {
  const { push } = setup(t);
  patchStaff(push);
  const student = makeStudent();
  const request = {
    id: 'tr-1',
    studentId: 's1',
    status: 'APPROVED',
    fromDepartmentId: 'd1',
    toDepartmentId: 'd2',
    fromProgramId: 'p1',
    toProgramId: 'p2',
    academicYear: '2026',
    semester: 'FALL',
    transferableCredits: 6,
    reviewComments: null,
    student: { id: 's1', userId: 'u-student', studentId: 'ATL-001', status: 'ACTIVE', departmentId: 'd1', programId: 'p1' },
    fromDepartment: { name: 'Nursing', code: 'NUR' },
    toDepartment: { id: 'd2', name: 'Public Health', code: 'PH' },
    fromProgram: { name: 'Nursing', code: 'NUR-BS' },
    toProgram: { id: 'p2', name: 'Public Health', code: 'PH-BS', departmentId: 'd2', isDeleted: false },
    history: null,
  };
  push(prisma.departmentTransferRequest, 'findUnique', async () => request);

  const committed = { studentUpdates: [], history: null, requestUpdate: null };
  const staging = { studentUpdates: [], history: null };
  const tx = {
    department: { findUnique: async () => ({ id: 'd2', name: 'Public Health', code: 'PH', capacity: null, isDeleted: false }) },
    program: { findUnique: async () => ({ id: 'p2', name: 'Public Health', code: 'PH-BS', departmentId: 'd2', isDeleted: false }) },
    student: {
      count: async () => 0,
      update: async ({ data }) => { staging.studentUpdates.push(data); return { ...student, ...data }; },
      findUnique: async () => {
        // First call validates source; second call (after move) returns moved student.
        tx.student.__calls = (tx.student.__calls || 0) + 1;
        if (tx.student.__calls === 1) return { ...student, departmentId: 'd1', programId: 'p1', status: 'ACTIVE' };
        return { ...student, departmentId: 'd2', programId: 'p2', status: 'ACTIVE' };
      },
    },
    departmentTransferRequest: {
      updateMany: async ({ data }) => { staging.requestUpdate = data; return { count: 1 }; },
      update: async ({ data }) => { staging.requestSnapshot = data; return { ...request, ...data }; },
      findUnique: async () => {
        tx.departmentTransferRequest.__calls = (tx.departmentTransferRequest.__calls || 0) + 1;
        if (tx.departmentTransferRequest.__calls === 1) {
          return { ...request, status: 'APPROVED', studentId: 's1', fromDepartmentId: 'd1', toDepartmentId: 'd2', fromProgramId: 'p1', toProgramId: 'p2' };
        }
        return { ...request, status: 'COMPLETED' };
      },
    },
    transferHistory: {
      create: async ({ data }) => { staging.history = data; return { id: 'history-1', ...data }; },
    },
    transferApproval: { create: async () => ({}) },
    sectionEnrollment: { findMany: async () => [] },
    enrollment: { findMany: async () => [] },
    courseEquivalency: { findMany: async () => [] },
    programCourse: { findMany: async () => [] },
    coursePrerequisites: { findMany: async () => [] },
    systemSetting: { findUnique: async () => null, findMany: async () => [] },
    invoice: { findMany: async () => [] },
  };
  push(prisma, '$transaction', async (fn) => {
    const result = await fn(tx);
    committed.studentUpdates.push(...staging.studentUpdates);
    committed.history = staging.history;
    committed.requestUpdate = staging.requestUpdate;
    return result;
  });

  const result = await transferService.finalizeTransfer({ requestId: 'tr-1', finalizedById: 'r1' });

  assert.equal(result.status, 'COMPLETED');
  assert.deepEqual(committed.studentUpdates[0], { departmentId: 'd2', programId: 'p2' });
  assert.equal(committed.requestUpdate.status, 'COMPLETED');
  assert.equal(committed.requestUpdate.activeStudentId, null);
  assert.equal(committed.history.fromDepartmentName, 'Nursing');
  assert.equal(committed.history.toDepartmentName, 'Public Health');
  assert.equal(committed.history.transferableCredits, 6);
  assert.ok(committed.history.deficiencySnapshot);
  assert.ok(committed.history.registrationEligibility);
});

test('transfer finalization rolls back when history persistence fails', async (t) => {
  const { push } = setup(t);
  patchStaff(push);
  const student = makeStudent();
  const request = {
    id: 'tr-1',
    studentId: 's1',
    status: 'APPROVED',
    fromDepartmentId: 'd1',
    toDepartmentId: 'd2',
    fromProgramId: 'p1',
    toProgramId: 'p2',
    academicYear: '2026',
    semester: 'FALL',
    transferableCredits: 0,
    student: { id: 's1', userId: 'u-student', studentId: 'ATL-001', status: 'ACTIVE', departmentId: 'd1', programId: 'p1' },
    fromDepartment: { name: 'Nursing', code: 'NUR' },
    toDepartment: { id: 'd2', name: 'Public Health', code: 'PH' },
    fromProgram: { name: 'Nursing', code: 'NUR-BS' },
    toProgram: { id: 'p2', name: 'Public Health', code: 'PH-BS', departmentId: 'd2', isDeleted: false },
    history: null,
  };
  push(prisma.departmentTransferRequest, 'findUnique', async () => request);

  const committed = { studentUpdates: [] };
  const tx = {
    department: { findUnique: async () => ({ id: 'd2', name: 'Public Health', code: 'PH', capacity: null, isDeleted: false }) },
    program: { findUnique: async () => ({ id: 'p2', name: 'Public Health', code: 'PH-BS', departmentId: 'd2', isDeleted: false }) },
    student: {
      count: async () => 0,
      update: async ({ data }) => ({ ...student, ...data }),
      findUnique: async () => {
        tx.student.__calls = (tx.student.__calls || 0) + 1;
        if (tx.student.__calls === 1) return { ...student, departmentId: 'd1', programId: 'p1', status: 'ACTIVE' };
        return { ...student, departmentId: 'd2', programId: 'p2', status: 'ACTIVE' };
      },
    },
    departmentTransferRequest: {
      updateMany: async () => ({ count: 1 }),
      update: async () => request,
      findUnique: async () => ({ ...request, status: 'APPROVED', studentId: 's1', fromDepartmentId: 'd1', toDepartmentId: 'd2', fromProgramId: 'p1', toProgramId: 'p2' }),
    },
    transferHistory: { create: async () => { throw new Error('history write failed'); } },
    transferApproval: { create: async () => ({}) },
    sectionEnrollment: { findMany: async () => [] },
    enrollment: { findMany: async () => [] },
    courseEquivalency: { findMany: async () => [] },
    programCourse: { findMany: async () => [] },
    coursePrerequisites: { findMany: async () => [] },
    systemSetting: { findUnique: async () => null, findMany: async () => [] },
    invoice: { findMany: async () => [] },
  };
  push(prisma, '$transaction', async (fn) => {
    const result = await fn(tx);
    // This line is only reached when the transaction callback succeeds.
    committed.studentUpdates.push('committed');
    return result;
  });

  await assert.rejects(
    () => transferService.finalizeTransfer({ requestId: 'tr-1', finalizedById: 'r1' }),
    /history write failed/,
  );
  assert.equal(committed.studentUpdates.length, 0);
});

test('concurrent transfer decisions are rejected by the guarded transition', async (t) => {
  const { push } = setup(t);
  patchStaff(push);
  push(prisma.departmentTransferRequest, 'findUnique', async () => ({
    id: 'tr-1',
    studentId: 's1',
    toDepartmentId: 'd2',
    status: 'CLEARANCE_PENDING',
    reviewComments: null,
    student: { id: 's1', userId: 'u-student', studentId: 'ATL-001', status: 'ACTIVE', user: { name: 'Sam' } },
    toDepartment: { id: 'd2', name: 'Public Health' },
    approvals: [
      { stage: 'CURRENT_DEPARTMENT', status: 'APPROVED' },
      { stage: 'RECEIVING_DEPARTMENT', status: 'APPROVED' },
      { stage: 'COURSE_EQUIVALENCY', status: 'APPROVED' },
    ],
  }));
  push(prisma.department, 'findUnique', async () => ({ id: 'd2', name: 'Public Health', capacity: null }));
  push(prisma, '$transaction', async (fn) => fn({
    departmentTransferRequest: {
      updateMany: async () => ({ count: 0 }),
      findUnique: async () => null,
    },
    transferApproval: { create: async () => ({}) },
  }));

  await assert.rejects(
    () => transferService.decideTransfer({
      requestId: 'tr-1',
      reviewerId: 'r1',
      decision: 'APPROVED',
      note: 'First decision',
    }),
    (error) => error.statusCode === 409 && /already decided/.test(error.message),
  );
});

test('withdrawal approval changes student status only in the final transaction', async (t) => {
  const { push } = setup(t);
  patchStaff(push);
  const student = makeStudent();
  const request = {
    id: 'w1',
    studentId: 's1',
    type: 'TEMPORARY',
    status: 'UNDER_REVIEW',
    clearanceStatus: 'VERIFIED',
    departmentReviewedAt: new Date(),
    student: { id: 's1', userId: 'u-student', studentId: 'ATL-001', status: 'ACTIVE', user: { name: 'Sam' } },
    department: { name: 'Nursing' },
    program: { name: 'Nursing' },
  };
  push(prisma.withdrawalRequest, 'findUnique', async () => request);

  const committed = { studentStatus: null, requestUpdate: null };
  const tx = {
    withdrawalRequest: {
      updateMany: async ({ data }) => { committed.requestUpdate = data; return { count: 1 }; },
      findUnique: async () => ({ ...request, status: committed.requestUpdate.status }),
    },
    student: {
      updateMany: async ({ data }) => { committed.studentStatus = data; return { count: 1 }; },
      update: async ({ data }) => { committed.studentStatus = data; return { ...student, ...data }; },
    },
  };
  push(prisma, '$transaction', async (fn) => fn(tx));

  const result = await withdrawalService.decideWithdrawal({
    requestId: 'w1',
    reviewerId: 'r1',
    decision: 'APPROVED',
    note: 'Approved by registrar.',
  });

  assert.equal(result.status, 'COMPLETED');
  assert.equal(committed.requestUpdate.status, 'COMPLETED');
  assert.equal(committed.requestUpdate.activeStudentId, null);
  assert.deepEqual(committed.studentStatus.status, 'ON_LEAVE');
  assert.ok(committed.studentStatus.withdrawnAt instanceof Date);
});

test('withdrawal rejection does not alter the student record', async (t) => {
  const { push } = setup(t);
  patchStaff(push);
  const request = {
    id: 'w1',
    studentId: 's1',
    type: 'PERMANENT',
    status: 'UNDER_REVIEW',
    clearanceStatus: 'PENDING',
    departmentReviewedAt: new Date(),
    student: { id: 's1', userId: 'u-student', studentId: 'ATL-001', status: 'ACTIVE', user: { name: 'Sam' } },
    department: { name: 'Nursing' },
    program: { name: 'Nursing' },
  };
  push(prisma.withdrawalRequest, 'findUnique', async () => request);

  let studentUpdated = false;
  let requestUpdate = null;
  push(prisma, '$transaction', async (fn) => fn({
    withdrawalRequest: {
      updateMany: async ({ data }) => { requestUpdate = data; return { count: 1 }; },
      findUnique: async () => ({ ...request, status: 'REJECTED' }),
    },
    student: { update: async () => { studentUpdated = true; } },
  }));

  const result = await withdrawalService.decideWithdrawal({
    requestId: 'w1',
    reviewerId: 'r1',
    decision: 'REJECTED',
    note: 'Incomplete documentation.',
  });

  assert.equal(result.status, 'REJECTED');
  assert.equal(requestUpdate.status, 'REJECTED');
  assert.equal(studentUpdated, false);
});

test('withdrawal approval requires financial clearance when policy is enabled', async (t) => {
  const { push } = setup(t);
  patchStaff(push);
  push(prisma.withdrawalRequest, 'findUnique', async () => ({
    id: 'w1',
    studentId: 's1',
    type: 'TEMPORARY',
    status: 'CLEARANCE_PENDING',
    clearanceStatus: 'PENDING',
    departmentReviewedAt: new Date(),
    student: { id: 's1', userId: 'u-student', studentId: 'ATL-001', status: 'ACTIVE', user: { name: 'Sam' } },
    department: { name: 'Nursing' },
    program: { name: 'Nursing' },
  }));
  let transactionCalled = false;
  push(prisma, '$transaction', async (fn) => { transactionCalled = true; return fn({}); });

  await assert.rejects(
    () => withdrawalService.decideWithdrawal({
      requestId: 'w1',
      reviewerId: 'r1',
      decision: 'APPROVED',
    }),
    (error) => error.statusCode === 409 && /Financial clearance/.test(error.message),
  );
  assert.equal(transactionCalled, false);
});

test('readmission rejects active students and accepts withdrawn students', async (t) => {
  const { push } = setup(t);
  push(prisma.student, 'findUnique', async () => makeStudent({ status: 'ACTIVE' }));

  await assert.rejects(
    () => readmissionService.submitReadmissionRequest({
      userId: 'u-student',
      targetDepartmentId: 'd2',
      targetProgramId: 'p2',
      reason: 'Return to study',
    }),
    (error) => error.statusCode === 403 && /withdrawn/.test(error.message),
  );

  push(prisma.student, 'findUnique', async () => makeStudent({ status: 'WITHDRAWN' }));
  destinationMocks(push);
  push(prisma.academicSemester, 'findFirst', async () => ({ id: 'sem1', type: 'FALL', year: 2026 }));
  push(prisma.readmissionRequest, 'findFirst', async () => null);
  let created = null;
  push(prisma.readmissionRequest, 'create', async ({ data }) => {
    created = data;
    return { id: 'r1', ...data };
  });

  const request = await readmissionService.submitReadmissionRequest({
    userId: 'u-student',
    targetDepartmentId: 'd2',
    targetProgramId: 'p2',
    reason: 'Return to study',
  });

  assert.equal(request.id, 'r1');
  assert.equal(created.previousStatus, 'WITHDRAWN');
  assert.equal(created.status, 'PENDING');
  assert.equal(created.activeStudentId, 's1');
  assert.equal(created.targetDepartmentId, 'd2');
  assert.equal(created.targetProgramId, 'p2');
});

test('readmission approval reactivates the student and preserves historical records', async (t) => {
  const { push } = setup(t);
  patchStaff(push);
  const request = {
    id: 'rm-1',
    studentId: 's1',
    status: 'UNDER_REVIEW',
    clearanceStatus: 'NOT_REQUIRED',
    recordsVerifiedAt: new Date('2026-01-01T00:00:00Z'),
    departmentReviewedAt: new Date('2026-01-02T00:00:00Z'),
    targetDepartmentId: 'd2',
    targetProgramId: 'p2',
    semester: 'SPRING',
    student: {
      id: 's1',
      userId: 'u-student',
      studentId: 'ATL-001',
      status: 'WITHDRAWN',
      academicLevel: 'SOPHOMORE',
      withdrawnAt: new Date('2025-09-01T00:00:00Z'),
      user: { name: 'Sam Student' },
    },
    targetDepartment: { name: 'Public Health' },
    targetProgram: { name: 'Public Health' },
  };
  push(prisma.readmissionRequest, 'findUnique', async () => request);

  const committed = { studentUpdate: null, requestUpdate: null, deleted: [] };
  const tx = {
    readmissionRequest: {
      updateMany: async ({ data }) => { committed.requestUpdate = data; return { count: 1 }; },
      update: async ({ data }) => ({ ...request, ...data }),
      findUnique: async () => ({ ...request, status: 'COMPLETED' }),
    },
    student: {
      updateMany: async ({ data }) => { committed.studentUpdate = data; return { count: 1 }; },
      findUnique: async () => ({ ...request.student, status: 'ACTIVE', departmentId: 'd2', programId: 'p2', currentSemester: 'SPRING' }),
    },
    sectionEnrollment: { findMany: async () => [], deleteMany: async (...args) => { committed.deleted.push(['sectionEnrollment', args]); } },
    enrollment: { findMany: async () => [], deleteMany: async (...args) => { committed.deleted.push(['enrollment', args]); } },
    courseEquivalency: { findMany: async () => [] },
    programCourse: { findMany: async () => [] },
    coursePrerequisites: { findMany: async () => [] },
    systemSetting: { findUnique: async () => null, findMany: async () => [] },
    invoice: { findMany: async () => [] },
    grade: { deleteMany: async (...args) => { committed.deleted.push(['grade', args]); } },
    payment: { deleteMany: async (...args) => { committed.deleted.push(['payment', args]); } },
  };
  push(prisma, '$transaction', async (fn) => fn(tx));

  const result = await readmissionService.decideReadmission({
    requestId: 'rm-1',
    reviewerId: 'r1',
    decision: 'APPROVED',
    note: 'Welcome back.',
  });

  assert.equal(result.status, 'COMPLETED');
  assert.equal(committed.requestUpdate.status, 'COMPLETED');
  assert.equal(committed.studentUpdate.status, 'ACTIVE');
  assert.equal(committed.studentUpdate.departmentId, 'd2');
  assert.equal(committed.studentUpdate.programId, 'p2');
  assert.equal(committed.studentUpdate.currentSemester, 'SPRING');
  assert.ok(committed.studentUpdate.readmittedAt instanceof Date);
  assert.deepEqual(committed.deleted, []);
});

