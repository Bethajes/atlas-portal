/**
 * Registration policy validation: windows, curriculum, duplicates, completed
 * courses, prerequisites, credit limits, section capacity, and financial
 * holds. All data access is mocked; no database rows are created or changed.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const prisma = require('../src/services/prisma');
const {
  validateRegistration,
  normalizeSelections,
  pickAvailableSection,
} = require('../src/services/registration.service');

/** Patch Prisma proxy methods directly; restore after each test. */
function patch(t, object, method, implementation) {
  const original = object[method];
  object[method] = implementation;
  t.after(() => {
    object[method] = original;
  });
}

const SETTINGS = {
  'registration.maxCreditsPerSemester': 21,
  'registration.minCreditsPerSemester': 12,
  'registration.requireFinancialClearance': true,
  'registration.financialClearanceGraceAmount': 0,
  'academic.passingGradePoints': 1.0,
  'academic.passingScore': 50,
};

function mockSettings(t) {
  patch(t, prisma.systemSetting, 'findUnique', async ({ where }) => {
    if (Object.prototype.hasOwnProperty.call(SETTINGS, where.key)) {
      return { key: where.key, value: SETTINGS[where.key] };
    }
    return null;
  });
}

const NOW = Date.now();
const SEMESTER = {
  id: 'sem1',
  name: 'Fall 2026',
  type: 'FALL',
  year: 2026,
  isActive: true,
  registrationStart: new Date(NOW - 24 * 60 * 60 * 1000),
  registrationEnd: new Date(NOW + 24 * 60 * 60 * 1000),
};

function makeStudent(overrides = {}) {
  return {
    id: 'student-1',
    studentId: 'CS-26-0001',
    programId: 'program-1',
    program: { id: 'program-1', name: 'Computer Science', totalCredits: 120 },
    currentYear: 1,
    currentSemester: 'FALL',
    status: 'ACTIVE',
    academicLevel: 'FRESHMAN',
    ...overrides,
  };
}

function makeCourse({ id, code, credits = 3, sections = [] }) {
  return {
    id,
    code: code || id,
    title: `${code || id} title`,
    credits,
    sections,
  };
}

function makeSection({ id, name = 'A', maxStudents = 30, enrolled = 0 }) {
  return { id, name, maxStudents, _count: { enrollments: enrolled } };
}

function makeClient({
  student = makeStudent(),
  semester = SEMESTER,
  courses = [],
  curriculumIds = courses.map(c => c.id),
  completedRows = [],
  existingRows = [],
  prerequisites = [],
  invoices = [],
} = {}) {
  return {
    student: { findUnique: async () => student },
    academicSemester: { findUnique: async () => semester },
    course: { findMany: async () => courses },
    programCourse: {
      findMany: async () => curriculumIds.map(courseId => ({ courseId })),
    },
    sectionEnrollment: {
      findMany: async (args) => {
        if (args.where.status === 'COMPLETED') {
          if (args.where.section?.courseId?.in) return completedRows;
          return completedRows;
        }
        return existingRows;
      },
    },
    enrollment: { findMany: async () => [] },
    coursePrerequisites: { findMany: async () => prerequisites },
    invoice: { findMany: async () => invoices },
  };
}

const baseArgs = {
  studentId: 'student-1',
  semesterId: 'sem1',
  client: null,
  enforceWindow: true,
  enforceCurriculum: true,
};

test('normalizeSelections accepts ids and objects, deduplicates, and keeps sections', () => {
  const result = normalizeSelections([
    'c1',
    { courseId: 'c1', sectionId: 's1' },
    { courseId: 'c2', sectionId: 's2' },
    { courseId: null },
    {},
  ]);

  assert.deepEqual(result, [
    { courseId: 'c1', sectionId: null },
    { courseId: 'c2', sectionId: 's2' },
  ]);
});

test('pickAvailableSection chooses the first section with capacity', () => {
  const sections = [
    makeSection({ id: 's1', name: 'A', maxStudents: 2, enrolled: 2 }),
    makeSection({ id: 's2', name: 'B', maxStudents: 2, enrolled: 1 }),
  ];
  assert.equal(pickAvailableSection(sections).id, 's2');
  assert.equal(pickAvailableSection([]), null);
  assert.equal(pickAvailableSection([makeSection({ id: 's3', maxStudents: 1, enrolled: 1 })]), null);
});

test('a valid selection passes validation and warns about a below-full-time load', async (t) => {
  mockSettings(t);
  const course = makeCourse({ id: 'c1', code: 'CS101', sections: [makeSection({ id: 's1' })] });
  const client = makeClient({ courses: [course] });

  const result = await validateRegistration({
    ...baseArgs,
    selections: [{ courseId: 'c1', sectionId: 's1' }],
    client,
  });

  assert.equal(result.valid, true);
  assert.equal(result.totalCredits, 3);
  assert.equal(result.courses[0].sectionId, 's1');
  assert.ok(result.warnings.some(w => w.code === 'BELOW_FULL_TIME'));
  assert.equal(result.limits.maxCredits, 21);
});

test('credit overload is rejected', async (t) => {
  mockSettings(t);
  const courses = [
    makeCourse({ id: 'c1', code: 'CS101', credits: 12 }),
    makeCourse({ id: 'c2', code: 'CS102', credits: 10 }),
  ];
  const client = makeClient({ courses });

  const result = await validateRegistration({
    ...baseArgs,
    selections: ['c1', 'c2'],
    client,
  });

  assert.equal(result.valid, false);
  assert.ok(result.errors.some(e => e.code === 'CREDIT_LIMIT'));
});

test('already-enrolled courses are rejected', async (t) => {
  mockSettings(t);
  const course = makeCourse({ id: 'c1', code: 'CS101', sections: [makeSection({ id: 's1' })] });
  const client = makeClient({
    courses: [course],
    existingRows: [{ sectionId: 's1', section: { courseId: 'c1' } }],
  });

  const result = await validateRegistration({
    ...baseArgs,
    selections: ['c1'],
    client,
  });

  assert.equal(result.valid, false);
  assert.ok(result.errors.some(e => e.code === 'ALREADY_ENROLLED'));
});

test('completed courses cannot be repeated', async (t) => {
  mockSettings(t);
  const course = makeCourse({ id: 'c1', code: 'CS101' });
  const client = makeClient({
    courses: [course],
    completedRows: [{ section: { courseId: 'c1' } }],
  });

  const result = await validateRegistration({
    ...baseArgs,
    selections: ['c1'],
    client,
  });

  assert.equal(result.valid, false);
  assert.ok(result.errors.some(e => e.code === 'ALREADY_COMPLETED'));
});

test('missing prerequisites are reported and block registration', async (t) => {
  mockSettings(t);
  const course = makeCourse({ id: 'c2', code: 'CS102' });
  const client = makeClient({
    courses: [course],
    prerequisites: [{
      Course_CoursePrerequisites_courseIdToCourse: { id: 'c2', code: 'CS102', title: 'OOP' },
      Course_CoursePrerequisites_prerequisiteIdToCourse: { id: 'c1', code: 'CS101', title: 'Intro' },
    }],
  });

  const result = await validateRegistration({
    ...baseArgs,
    selections: ['c2'],
    client,
  });

  assert.equal(result.valid, false);
  const error = result.errors.find(e => e.code === 'MISSING_PREREQUISITE');
  assert.ok(error);
  assert.deepEqual(error.missing.map(m => m.code), ['CS101']);
});

test('an outstanding prior balance places a financial hold', async (t) => {
  mockSettings(t);
  const course = makeCourse({ id: 'c1', code: 'CS101' });
  const client = makeClient({
    courses: [course],
    invoices: [
      { id: 'i1', invoiceNumber: 'INV-1', semesterId: 'sem0', dueAmount: 500, status: 'PENDING' },
    ],
  });

  const result = await validateRegistration({
    ...baseArgs,
    selections: ['c1'],
    client,
  });

  assert.equal(result.valid, false);
  assert.ok(result.errors.some(e => e.code === 'FINANCIAL_HOLD'));
});

test('a full explicitly selected section is rejected', async (t) => {
  mockSettings(t);
  const course = makeCourse({
    id: 'c1',
    code: 'CS101',
    sections: [makeSection({ id: 's1', maxStudents: 2, enrolled: 2 })],
  });
  const client = makeClient({ courses: [course] });

  const result = await validateRegistration({
    ...baseArgs,
    selections: [{ courseId: 'c1', sectionId: 's1' }],
    client,
  });

  assert.equal(result.valid, false);
  assert.ok(result.errors.some(e => e.code === 'SECTION_FULL'));
});

test('an unknown section id is rejected', async (t) => {
  mockSettings(t);
  const course = makeCourse({ id: 'c1', code: 'CS101', sections: [makeSection({ id: 's1' })] });
  const client = makeClient({ courses: [course] });

  const result = await validateRegistration({
    ...baseArgs,
    selections: [{ courseId: 'c1', sectionId: 'unknown' }],
    client,
  });

  assert.equal(result.valid, false);
  assert.ok(result.errors.some(e => e.code === 'INVALID_SECTION'));
});

test('courses outside the current curriculum are rejected', async (t) => {
  mockSettings(t);
  const course = makeCourse({ id: 'c9', code: 'XX999' });
  const client = makeClient({ courses: [course], curriculumIds: [] });

  const result = await validateRegistration({
    ...baseArgs,
    selections: ['c9'],
    client,
  });

  assert.equal(result.valid, false);
  assert.ok(result.errors.some(e => e.code === 'NOT_IN_CURRICULUM'));
});

test('without a section request the first section with capacity is chosen', async (t) => {
  mockSettings(t);
  const course = makeCourse({
    id: 'c1',
    code: 'CS101',
    sections: [
      makeSection({ id: 's1', name: 'A', maxStudents: 2, enrolled: 2 }),
      makeSection({ id: 's2', name: 'B', maxStudents: 2, enrolled: 1 }),
    ],
  });
  const client = makeClient({ courses: [course] });

  const result = await validateRegistration({
    ...baseArgs,
    selections: ['c1'],
    client,
  });

  assert.equal(result.valid, true);
  assert.equal(result.courses[0].sectionId, 's2');
});

test('registration outside the window is rejected', async (t) => {
  mockSettings(t);
  const semester = {
    ...SEMESTER,
    registrationStart: new Date(NOW - 10 * 24 * 60 * 60 * 1000),
    registrationEnd: new Date(NOW - 5 * 24 * 60 * 60 * 1000),
  };
  const client = makeClient({ semester, courses: [makeCourse({ id: 'c1', code: 'CS101' })] });

  await assert.rejects(
    validateRegistration({ ...baseArgs, selections: ['c1'], client }),
    (error) => error.statusCode === 403 && /ended/i.test(error.message)
  );
});

test('students who cannot register are rejected before any course checks', async (t) => {
  mockSettings(t);
  const client = makeClient({
    student: makeStudent({ status: 'SUSPENDED' }),
    courses: [makeCourse({ id: 'c1', code: 'CS101' })],
  });

  await assert.rejects(
    validateRegistration({ ...baseArgs, selections: ['c1'], client }),
    (error) => error.statusCode === 403 && /SUSPENDED/.test(error.message)
  );
});

test('an empty selection is rejected', async (t) => {
  mockSettings(t);
  const client = makeClient({ courses: [makeCourse({ id: 'c1', code: 'CS101' })] });

  await assert.rejects(
    validateRegistration({ ...baseArgs, selections: [], client }),
    (error) => error.statusCode === 400
  );
});
