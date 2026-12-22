/**
 * Increment 4 / R-07 authorization regressions (S-08, S-09, S-10, S-15,
 * S-16, S-17 and F-11..F-15).
 *
 * Prisma delegates on the shared client are patched per test (the pattern
 * used by grading.test.js / registrar-permissions.test.js); no database is
 * touched. Controllers are invoked directly with mock req/res, plus
 * middleware-level checks for routes whose gate is the enforcement point.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const prisma = require('../src/services/prisma');
const { enterFinalGrade, getCourseGrades } = require('../src/controllers/grade.controller');
const {
  createAssignment,
  submitAssignment,
  getSubmissions,
  gradeSubmission,
} = require('../src/controllers/assignment.controller');
const { getCourse } = require('../src/controllers/course.controller');
const {
  getSection,
  getMyStudents,
  getSectionSuggestions,
} = require('../src/controllers/section.controller');
const { getReportSummary } = require('../src/controllers/reports.controller');
const { createAnnouncement } = require('../src/controllers/announcement.controller');
const { getInstructorSchedule } = require('../src/controllers/academic.controller');
const { authorizeRoles } = require('../src/middleware/auth.middleware');
const { requireRegistrarPermission } = require('../src/middleware/registrarPermission.middleware');
const requireAdminRole = require('../src/middleware/adminRole.middleware');
const { isDepartmentHead } = require('../src/middleware/role.middleware');
const { DEFAULT_REGISTRAR_PERMISSION_MATRIX } = require('../src/services/settings.service');

const INST_A = { id: 'inst-a', userId: 'user-inst-a', departmentId: 'dept-cs' };
const INST_B = { id: 'inst-b', userId: 'user-inst-b', departmentId: 'dept-ee' };
const COURSE_B = { id: 'course-b', code: 'EE101', title: 'Circuits', departmentId: 'dept-ee', instructorId: 'inst-b' };
const COURSE_A = { id: 'course-a', code: 'CS101', title: 'Intro', departmentId: 'dept-cs', instructorId: 'inst-a' };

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

const asInstructorA = { id: 'user-inst-a', role: 'INSTRUCTOR' };
const asStudent = { id: 'user-student-1', role: 'STUDENT' };
const asAdmin = { id: 'user-admin', role: 'ADMIN', adminRole: 'SUPER_ADMIN' };

/** Instructor A teaches nothing: profile exists, owns no course/section. */
function mockInstructorOwnsNothing(t) {
  patch(t, prisma.instructor, 'findUnique', async () => INST_A);
  patch(t, prisma.course, 'findUnique', async ({ where }) =>
    where.id === COURSE_B.id ? COURSE_B : where.id === COURSE_A.id ? COURSE_A : null
  );
  patch(t, prisma.section, 'findFirst', async () => null);
}

/** Instructor A teaches COURSE_A via a section (Course.instructorId null). */
function mockInstructorTeachesViaSection(t) {
  patch(t, prisma.instructor, 'findUnique', async () => INST_A);
  patch(t, prisma.course, 'findUnique', async ({ where }) =>
    where.id === COURSE_A.id ? { ...COURSE_A, instructorId: null } : null
  );
  patch(t, prisma.section, 'findFirst', async ({ where }) =>
    where.courseId === COURSE_A.id ? { id: 'section-a1' } : null
  );
}

function mockNotification(t) {
  patch(t, prisma.notificationPreference, 'findUnique', async () => ({
    inAppEnabled: true,
    emailEnabled: false,
  }));
  patch(t, prisma.notification, 'create', async ({ data }) => data);
}

function mockGradingSettings(t) {
  patch(t, prisma.systemSetting, 'findUnique', async ({ where }) => {
    if (where.key === 'academic.passingGradePoints') return { key: where.key, value: 1.0 };
    if (where.key === 'academic.passingScore') return { key: where.key, value: 50 };
    return null;
  });
}

function completedTxRow() {
  return {
    status: 'COMPLETED',
    grade: 85,
    letterGrade: 'A',
    section: {
      courseId: 'course-a',
      course: { id: 'course-a', code: 'CS101', title: 'Intro title', credits: 3 },
      semester: { id: 'sem-1', name: 'Fall 2026', year: 2026, type: 'FALL' },
    },
  };
}

// ── S-09: grade entry ownership ───────────────────────────────────────────

test('R-07: Instructor A cannot enter a grade for Instructor B\'s course', async (t) => {
  mockInstructorOwnsNothing(t);
  let transactionCalled = false;
  patch(t, prisma, '$transaction', async () => {
    transactionCalled = true;
  });

  const res = mockRes();
  await enterFinalGrade(
    req(asInstructorA, {
      body: { studentUserId: 'user-student-1', courseId: 'course-b', semesterId: 'sem-1', score: 90 },
    }),
    res
  );

  assert.equal(res.statusCode, 403);
  assert.equal(transactionCalled, false, 'ownership must be checked before any write');
});

test('R-07: assigned instructor can enter a grade; write is audited with old/new values', async (t) => {
  mockInstructorTeachesViaSection(t);
  mockGradingSettings(t);
  mockNotification(t);
  patch(t, prisma.student, 'findUnique', async () => ({ id: 'student-1' }));
  patch(t, prisma.sectionEnrollment, 'findFirst', async () => ({ grade: 70, letterGrade: 'C+' }));
  patch(t, prisma.enrollment, 'findFirst', async () => null);

  const audit = [];
  const tx = {
    sectionEnrollment: {
      updateMany: async () => ({ count: 1 }),
      findMany: async () => [completedTxRow()],
    },
    enrollment: {
      updateMany: async () => ({ count: 1 }),
      findMany: async () => [],
    },
    grade: { create: async ({ data }) => data },
    course: { findUnique: async () => ({ code: 'CS101' }) },
    auditLog: {
      create: async ({ data }) => {
        audit.push(data);
        return data;
      },
    },
    student: { update: async ({ data }) => data },
  };
  patch(t, prisma, '$transaction', async (work) => work(tx));

  const res = mockRes();
  await enterFinalGrade(
    req(asInstructorA, {
      body: { studentUserId: 'user-student-1', courseId: 'course-a', semesterId: 'sem-1', score: 85 },
    }),
    res
  );

  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'ENTER_FINAL_GRADE');
  assert.equal(audit[0].userId, 'user-inst-a');
  assert.equal(audit[0].details.oldScore, 70);
  assert.equal(audit[0].details.oldLetterGrade, 'C+');
  assert.equal(audit[0].details.newScore, 85);
  assert.equal(audit[0].details.newLetterGrade, 'A');
});

test('R-07: unassigned instructor cannot read another course\'s gradebook', async (t) => {
  mockInstructorOwnsNothing(t);
  const res = mockRes();
  await getCourseGrades(req(asInstructorA, { params: { courseId: 'course-b' } }), res);
  assert.equal(res.statusCode, 403);
});

test('R-07: assigned instructor gradebook succeeds and contains no emails', async (t) => {
  patch(t, prisma.instructor, 'findUnique', async () => INST_A);
  patch(t, prisma.course, 'findUnique', async () => COURSE_A);
  patch(t, prisma.enrollment, 'findMany', async () => [
    {
      grade: 88,
      letterGrade: 'A-',
      status: 'COMPLETED',
      student: { studentId: 'CS-26-0001', user: { name: 'Abel T' } },
      course: { title: 'Intro', credits: 3 },
    },
  ]);

  const res = mockRes();
  await getCourseGrades(req(asInstructorA, { params: { courseId: 'course-a' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.grades.length, 1);
  assert.equal(res.body.grades[0].email, undefined);
  assert.ok(!JSON.stringify(res.body).includes('@'));
});

// ── S-08: roster isolation ────────────────────────────────────────────────

test('R-07: student cannot read a section roster', async (t) => {
  patch(t, prisma.section, 'findUnique', async () => ({
    id: 'section-1',
    instructorId: 'inst-a',
    enrollments: [],
  }));
  const res = mockRes();
  await getSection(req(asStudent, { params: { id: 'section-1' } }), res);
  assert.equal(res.statusCode, 403);
});

test('R-07: unassigned instructor cannot read another section roster', async (t) => {
  patch(t, prisma.instructor, 'findUnique', async () => INST_A);
  patch(t, prisma.section, 'findUnique', async () => ({
    id: 'section-b',
    instructorId: 'inst-b',
    enrollments: [],
    course: { id: 'course-b', code: 'EE101', title: 'Circuits', credits: 3 },
    instructor: { user: { name: 'B' } },
  }));
  const res = mockRes();
  await getSection(req(asInstructorA, { params: { id: 'section-b' } }), res);
  assert.equal(res.statusCode, 403);
});

test('R-07: assigned instructor section roster succeeds without payment fields', async (t) => {
  patch(t, prisma.instructor, 'findUnique', async () => INST_A);
  patch(t, prisma.section, 'findUnique', async () => ({
    id: 'section-a1',
    name: 'A1',
    instructorId: 'inst-a',
    course: { id: 'course-a', code: 'CS101', title: 'Intro', credits: 3 },
    instructor: { user: { name: 'A', institutionalEmail: 'a@atlas.edu' } },
    enrollments: [
      {
        id: 'enr-1',
        studentId: 'student-1',
        sectionId: 'section-a1',
        status: 'ENROLLED',
        grade: null,
        letterGrade: null,
        enrolledAt: new Date(),
        student: {
          id: 'student-1',
          userId: 'user-student-1',
          studentId: 'CS-26-0001',
          user: { id: 'user-student-1', name: 'Abel T', institutionalEmail: 'abel@atlas.edu.et' },
          department: { id: 'dept-cs', name: 'CS' },
          program: { id: 'prog-1', name: 'BSc CS' },
        },
      },
    ],
  }));

  const res = mockRes();
  await getSection(req(asInstructorA, { params: { id: 'section-a1' } }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const serialized = JSON.stringify(res.body);
  assert.ok(!serialized.includes('studentPayments'), 'academic roster must not carry payment data');
  assert.ok(!serialized.includes('latestPayment'));
  assert.ok(!serialized.includes('isPaid'));
  assert.equal(res.body.data.enrollments[0].student.name, 'Abel T');
  assert.equal(res.body.data.enrollments[0].student.id, 'student-1');
});

test('R-07: student course detail contains only their own enrollment record', async (t) => {
  patch(t, prisma.course, 'findUnique', async () => ({
    id: 'course-a',
    code: 'CS101',
    title: 'Intro',
    department: { name: 'CS' },
    instructor: { user: { name: 'A' } },
    academicSemester: { name: 'Fall 2026' },
    assignment: [],
    material: [],
  }));
  let capturedWhere = null;
  patch(t, prisma.enrollment, 'findMany', async ({ where }) => {
    capturedWhere = where;
    return [
      {
        id: 'enr-self',
        status: 'ENROLLED',
        grade: null,
        letterGrade: null,
        student: {
          id: 'student-1',
          studentId: 'CS-26-0001',
          user: { name: 'Self Name', institutionalEmail: 'self@atlas.edu.et' },
        },
      },
    ];
  });

  const res = mockRes();
  await getCourse(req(asStudent, { params: { id: 'course-a' } }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(capturedWhere.student.userId, 'user-student-1', 'query must be scoped to the caller');
  assert.equal(res.body.data.enrollment.length, 1);
  assert.equal(res.body.data.enrollment[0].email, undefined, 'students never receive emails');
  assert.ok(!JSON.stringify(res.body).includes('studentPayments'));
});

test('R-07: unassigned instructor course detail has an empty roster', async (t) => {
  patch(t, prisma.instructor, 'findUnique', async () => INST_A);
  patch(t, prisma.course, 'findUnique', async () => COURSE_B);
  patch(t, prisma.section, 'findFirst', async () => null);
  let rosterQueried = false;
  patch(t, prisma.enrollment, 'findMany', async () => {
    rosterQueried = true;
    return [];
  });

  const res = mockRes();
  await getCourse(req(asInstructorA, { params: { id: 'course-b' } }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.data.enrollment, []);
  assert.equal(rosterQueried, false);
});

test('R-07: instructor student list never requests payment records', async (t) => {
  let capturedArgs = null;
  patch(t, prisma.sectionEnrollment, 'findMany', async (args) => {
    capturedArgs = args;
    return [
      {
        id: 'enr-1',
        sectionId: 'section-a1',
        section: { name: 'A1', course: { id: 'course-a', code: 'CS101', title: 'Intro', credits: 3 } },
        status: 'ENROLLED',
        grade: null,
        letterGrade: null,
        enrolledAt: new Date(),
        student: {
          id: 'student-1',
          userId: 'user-student-1',
          cumulativeGPA: 3.1,
          photoUrl: null,
          user: { id: 'user-student-1', name: 'Abel T', institutionalEmail: 'abel@atlas.edu.et' },
          department: { id: 'dept-cs', name: 'CS' },
          program: { id: 'prog-1', name: 'BSc CS' },
          studentPayments: [{ status: 'PAID', isPaid: true }],
        },
      },
    ];
  });

  const res = mockRes();
  await getMyStudents(req(asInstructorA), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const studentInclude = capturedArgs.include.student.include;
  assert.equal(studentInclude.studentPayments, undefined, 'query must not fetch studentPayments');
  assert.equal(res.body.data[0].student.latestPayment, undefined);
  assert.ok(!JSON.stringify(res.body).includes('latestPayment'));
});

// ── S-10: assignment ownership + enrollment ───────────────────────────────

test('R-07: unassigned instructor cannot create an assignment for a foreign course', async (t) => {
  mockInstructorOwnsNothing(t);
  let created = false;
  patch(t, prisma.assignment, 'create', async () => {
    created = true;
  });
  const res = mockRes();
  await createAssignment(
    req(asInstructorA, {
      body: { title: 'HW', description: 'd', dueDate: '2026-12-20', courseId: 'course-b' },
    }),
    res
  );
  assert.equal(res.statusCode, 403);
  assert.equal(created, false);
});

test('R-07: assigned instructor can create an assignment', async (t) => {
  mockInstructorTeachesViaSection(t);
  patch(t, prisma.assignment, 'create', async ({ data }) => ({
    ...data,
    Course: { code: 'CS101', title: 'Intro' },
  }));
  const res = mockRes();
  await createAssignment(
    req(asInstructorA, {
      body: { title: 'HW', description: 'd', dueDate: '2026-12-20', courseId: 'course-a' },
    }),
    res
  );
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
});

test('R-07: unenrolled student cannot submit to an assignment', async (t) => {
  patch(t, prisma.assignment, 'findUnique', async () => ({ id: 'asg-1', courseId: 'course-b' }));
  patch(t, prisma.student, 'findUnique', async () => ({ id: 'student-1' }));
  patch(t, prisma.enrollment, 'findFirst', async () => null);
  patch(t, prisma.sectionEnrollment, 'findFirst', async () => null);
  let created = false;
  patch(t, prisma.submission, 'create', async () => {
    created = true;
  });

  const res = mockRes();
  await submitAssignment(req(asStudent, { body: { assignmentId: 'asg-1', content: 'answer' } }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(created, false);
});

test('R-07: enrolled student can submit an assignment', async (t) => {
  patch(t, prisma.assignment, 'findUnique', async () => ({ id: 'asg-1', courseId: 'course-a' }));
  patch(t, prisma.student, 'findUnique', async () => ({ id: 'student-1' }));
  patch(t, prisma.enrollment, 'findFirst', async () => ({ id: 'enr-1' }));
  patch(t, prisma.submission, 'findUnique', async () => null);
  patch(t, prisma.submission, 'create', async ({ data }) => ({ id: 'sub-1', ...data }));

  const res = mockRes();
  await submitAssignment(req(asStudent, { body: { assignmentId: 'asg-1', content: 'answer' } }), res);
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
});

test('R-07: unassigned instructor cannot list submissions or grade them', async (t) => {
  mockInstructorOwnsNothing(t);
  patch(t, prisma.assignment, 'findUnique', async () => ({
    id: 'asg-1',
    title: 'HW',
    totalPoints: 100,
    dueDate: new Date(),
    courseId: 'course-b',
  }));

  const listRes = mockRes();
  await getSubmissions(req(asInstructorA, { params: { assignmentId: 'asg-1' } }), listRes);
  assert.equal(listRes.statusCode, 403);

  patch(t, prisma.submission, 'findUnique', async () => ({
    id: 'sub-1',
    assignmentId: 'asg-1',
    studentId: 'user-student-1',
    grade: 40,
    feedback: 'old',
    Assignment: { totalPoints: 100, courseId: 'course-b' },
  }));
  let updated = false;
  patch(t, prisma.submission, 'update', async () => {
    updated = true;
  });
  const gradeRes = mockRes();
  await gradeSubmission(
    req(asInstructorA, { params: { submissionId: 'sub-1' }, body: { grade: 90 } }),
    gradeRes
  );
  assert.equal(gradeRes.statusCode, 403);
  assert.equal(updated, false);
});

test('R-07: assigned instructor grading a submission is audited with old/new values', async (t) => {
  mockInstructorTeachesViaSection(t);
  patch(t, prisma.submission, 'findUnique', async () => ({
    id: 'sub-1',
    assignmentId: 'asg-1',
    studentId: 'user-student-1',
    grade: 40,
    feedback: 'old',
    Assignment: { totalPoints: 100, courseId: 'course-a' },
  }));
  const audit = [];
  const tx = {
    submission: { update: async ({ data }) => ({ id: 'sub-1', ...data }) },
    auditLog: {
      create: async ({ data }) => {
        audit.push(data);
        return data;
      },
    },
  };
  patch(t, prisma, '$transaction', async (work) => work(tx));

  const res = mockRes();
  await gradeSubmission(
    req(asInstructorA, { params: { submissionId: 'sub-1' }, body: { grade: 88, feedback: 'good' } }),
    res
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'GRADE_ASSIGNMENT_SUBMISSION');
  assert.equal(audit[0].details.oldGrade, 40);
  assert.equal(audit[0].details.newGrade, 88);
});

// ── ID manipulation / cross-user object access ────────────────────────────

test('R-07: student cannot fetch section suggestions for another student', async (t) => {
  patch(t, prisma.section, 'findUnique', async () => ({
    id: 'section-1',
    departmentId: 'dept-cs',
    course: { departmentId: 'dept-cs' },
    department: { id: 'dept-cs' },
  }));
  patch(t, prisma.student, 'findUnique', async () => ({
    id: 'student-other',
    userId: 'user-someone-else',
    departmentId: 'dept-cs',
    department: { id: 'dept-cs' },
    program: { id: 'prog-1' },
  }));

  const res = mockRes();
  await getSectionSuggestions(
    req(asStudent, { params: { id: 'section-1' }, query: { studentId: 'student-other' } }),
    res
  );
  assert.equal(res.statusCode, 403);
});

test('R-07: instructor cannot view another instructor\'s schedule by ID manipulation', async (t) => {
  patch(t, prisma.instructor, 'findUnique', async () => INST_A);
  const res = mockRes();
  await getInstructorSchedule(req(asInstructorA, { params: { id: 'inst-b' } }), res);
  assert.equal(res.statusCode, 403);
});

test('R-07: instructor cannot post global announcements or to foreign courses', async (t) => {
  mockInstructorOwnsNothing(t);

  const globalRes = mockRes();
  await createAnnouncement(
    req(asInstructorA, { body: { title: 'Hi', content: 'all', isGlobal: true } }),
    globalRes
  );
  assert.equal(globalRes.statusCode, 403);

  const foreignRes = mockRes();
  await createAnnouncement(
    req(asInstructorA, { body: { title: 'Hi', content: 'x', courseId: 'course-b' } }),
    foreignRes
  );
  assert.equal(foreignRes.statusCode, 403);
});

// ── Finance isolation at the route/middleware boundary ────────────────────

test('R-07: finance officers cannot enter grades (route role gate)', async () => {
  const middleware = authorizeRoles('INSTRUCTOR', 'ADMIN');
  const financeReq = req({ id: 'user-fin', role: 'REGISTRAR', registrarRole: 'FINANCE_OFFICER' }, { body: {} });
  const res = mockRes();
  let nextCalled = false;
  middleware(financeReq, res, () => {
    nextCalled = true;
  });
  assert.equal(res.statusCode, 403);
  assert.equal(nextCalled, false);
});

function mockRegistrarMatrix(t) {
  patch(t, prisma.systemSetting, 'findUnique', async ({ where }) => {
    if (where.key === 'registrar.permissions') {
      return { key: where.key, value: DEFAULT_REGISTRAR_PERMISSION_MATRIX };
    }
    return null;
  });
}

async function runPermission(permission, registrarRole) {
  const middleware = requireRegistrarPermission(permission);
  const request = { user: { id: 'registrar-user', role: 'REGISTRAR', registrarRole }, body: {}, headers: {} };
  const res = mockRes();
  let nextArg = 'not-called';
  await middleware(request, res, (error) => {
    nextArg = error || 'next';
  });
  return { res, nextArg, request };
}

test('R-07: ADMISSIONS_OFFICER is denied finance reports; FINANCE_OFFICER passes', async (t) => {
  mockRegistrarMatrix(t);
  patch(t, prisma.user, 'findUnique', async ({ where }) => ({
    id: where.id,
    role: 'REGISTRAR',
    registrarRole: where.id === 'fin-user' ? 'FINANCE_OFFICER' : 'ADMISSIONS_OFFICER',
  }));

  const denied = await runPermission('finance.view', 'ADMISSIONS_OFFICER');
  assert.equal(denied.res.statusCode, 403);
  assert.equal(denied.nextArg, 'not-called');

  const financeReq = requireRegistrarPermission('finance.view');
  const reqObj = { user: { id: 'fin-user', role: 'REGISTRAR' }, body: {}, headers: {} };
  const res = mockRes();
  let nextArg = 'not-called';
  await financeReq(reqObj, res, (error) => {
    nextArg = error || 'next';
  });
  assert.equal(nextArg, 'next');
  assert.equal(res.statusCode, null);
});

test('R-07: students are denied registrar finance permissions outright', async () => {
  const middleware = requireRegistrarPermission('finance.view');
  const res = mockRes();
  let nextCalled = false;
  await middleware(req(asStudent, { body: {} }), res, () => {
    nextCalled = true;
  });
  assert.equal(res.statusCode, 403);
  assert.equal(nextCalled, false);
});

test('R-07: only SENIOR_REGISTRAR holds transfer decision permissions (department workflow)', async (t) => {
  mockRegistrarMatrix(t);
  patch(t, prisma.user, 'findUnique', async ({ where }) => ({
    id: where.id,
    role: 'REGISTRAR',
    registrarRole: 'ADMISSIONS_OFFICER',
  }));

  // Decision/finalize steps sit behind transfers.approve/finalize, which the
  // default matrix grants only to SENIOR_REGISTRAR; functional sub-roles
  // (admissions/registration/finance/records) may review but not decide.
  for (const permission of ['transfers.approve', 'transfers.finalize', 'withdrawals.approve', 'readmissions.approve']) {
    assert.equal(DEFAULT_REGISTRAR_PERMISSION_MATRIX.SENIOR_REGISTRAR.includes(permission), true);
    assert.equal(DEFAULT_REGISTRAR_PERMISSION_MATRIX.ADMISSIONS_OFFICER.includes(permission), false);
    assert.equal(DEFAULT_REGISTRAR_PERMISSION_MATRIX.REGISTRATION_OFFICER.includes(permission), false);
    assert.equal(DEFAULT_REGISTRAR_PERMISSION_MATRIX.FINANCE_OFFICER.includes(permission), false);
  }

  const denied = await runPermission('transfers.approve', 'ADMISSIONS_OFFICER');
  assert.equal(denied.res.statusCode, 403);
});

test('R-07: report summary strips finance aggregates for non-finance registrars', async (t) => {
  mockRegistrarMatrix(t);
  patch(t, prisma.student, 'count', async () => 10);
  patch(t, prisma.admissionApplication, 'count', async () => 3);
  patch(t, prisma.semesterRegistration, 'count', async () => 7);
  patch(t, prisma.invoice, 'count', async () => 5);
  patch(t, prisma.invoice, 'aggregate', async () => ({ _sum: { totalAmount: 1000, paidAmount: 400, dueAmount: 600 } }));
  patch(t, prisma.payment, 'aggregate', async () => ({ _sum: { amount: 400 }, _count: 2 }));
  patch(t, prisma.academicWarning, 'count', async () => 1);
  patch(t, prisma.exitExamRecord, 'count', async () => 2);

  const admissionsRes = mockRes();
  await getReportSummary(
    req({ id: 'reg-1', role: 'REGISTRAR', registrarRole: 'ADMISSIONS_OFFICER' }),
    admissionsRes
  );
  assert.equal(admissionsRes.statusCode, 200);
  assert.equal(admissionsRes.body.data.finance, undefined, 'finance field must be stripped');

  const adminRes = mockRes();
  await getReportSummary(req(asAdmin), adminRes);
  assert.equal(adminRes.statusCode, 200);
  assert.ok(adminRes.body.data.finance, 'admin retains finance aggregates');
  assert.equal(adminRes.body.data.finance.totalInvoiced, 1000);
});

// ── S-16: admin sub-role fail-closed ──────────────────────────────────────

test('R-07: ADMIN without an explicit adminRole is denied (no SUPER_ADMIN default)', () => {
  const middleware = requireAdminRole('REGISTRAR_ADMIN');
  const res = mockRes();
  let nextCalled = false;
  middleware({ user: { id: 'a1', role: 'ADMIN' } }, res, () => {
    nextCalled = true;
  });
  assert.equal(res.statusCode, 403);
  assert.equal(nextCalled, false);

  const unknownRes = mockRes();
  middleware({ user: { id: 'a1', role: 'ADMIN', adminRole: 'ROOT' } }, unknownRes, () => {
    nextCalled = true;
  });
  assert.equal(unknownRes.statusCode, 403);
});

test('R-07: admin sub-role ranks are enforced per minimum role', () => {
  const run = (minRole, adminRole) => {
    const res = mockRes();
    let nextCalled = false;
    requireAdminRole(minRole)({ user: { id: 'a1', role: 'ADMIN', adminRole } }, res, () => {
      nextCalled = true;
    });
    return { res, nextCalled };
  };

  assert.equal(run('STAFF', 'REGISTRAR_ADMIN').nextCalled, false);
  assert.equal(run('STAFF', 'REGISTRAR_ADMIN').res.statusCode, 403);
  assert.equal(run('STAFF', 'STAFF').nextCalled, true);
  assert.equal(run('SUPER_ADMIN', 'STAFF').res.statusCode, 403);
  assert.equal(run('SUPER_ADMIN', 'SUPER_ADMIN').nextCalled, true);
});

// ── S-17: department-head gate ────────────────────────────────────────────

test('R-07: non-head instructor is denied department-head routes; head and admin pass', async (t) => {
  patch(t, prisma.instructor, 'findUnique', async () => ({ ...INST_A, headedDepartment: null }));
  const res1 = mockRes();
  let next1 = false;
  await isDepartmentHead(req(asInstructorA), res1, () => {
    next1 = true;
  });
  assert.equal(res1.statusCode, 403);
  assert.equal(next1, false);

  patch(t, prisma.instructor, 'findUnique', async () => ({
    ...INST_A,
    headedDepartment: { id: 'dept-cs', name: 'Computer Science' },
  }));
  const headReq = req(asInstructorA);
  const res2 = mockRes();
  let next2 = false;
  await isDepartmentHead(headReq, res2, () => {
    next2 = true;
  });
  assert.equal(next2, true);
  assert.equal(headReq.department.id, 'dept-cs');

  const res3 = mockRes();
  let next3 = false;
  await isDepartmentHead(req(asAdmin), res3, () => {
    next3 = true;
  });
  assert.equal(next3, true, 'ADMIN bypasses the head check');
});

test('R-07: students are denied department-head routes', async () => {
  const res = mockRes();
  let nextCalled = false;
  await isDepartmentHead(req(asStudent), res, () => {
    nextCalled = true;
  });
  assert.equal(res.statusCode, 403);
  assert.equal(nextCalled, false);
});
