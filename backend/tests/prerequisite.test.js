/**
 * Prerequisite and passing-grade rules. Uses Prisma doubles; no database.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const prisma = require('../src/services/prisma');
const {
  isPassingRecord,
  getCompletedCourseIds,
  hasPassedCourse,
  getMissingPrerequisites,
} = require('../src/services/prerequisite.service');

/** Patch Prisma proxy methods directly; restore after each test. */
function patch(t, object, method, implementation) {
  const original = object[method];
  object[method] = implementation;
  t.after(() => {
    object[method] = original;
  });
}

const SETTINGS = {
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

function sectionRow({ courseId = 'c1', letterGrade = 'A', grade = null }) {
  return { letterGrade, grade, section: { courseId } };
}

test('isPassingRecord enforces the configured letter and score thresholds', () => {
  assert.equal(isPassingRecord({ letterGrade: 'A', grade: 95 }, 1.0, 50), true);
  assert.equal(isPassingRecord({ letterGrade: 'D', grade: 40 }, 1.0, 50), true);
  assert.equal(isPassingRecord({ letterGrade: 'D-', grade: 35 }, 1.0, 50), false);
  assert.equal(isPassingRecord({ letterGrade: 'F', grade: 20 }, 1.0, 50), false);
  assert.equal(isPassingRecord({ letterGrade: null, grade: 50 }, 1.0, 50), true);
  assert.equal(isPassingRecord({ letterGrade: null, grade: 49.99 }, 1.0, 50), false);
  assert.equal(isPassingRecord({ letterGrade: null, grade: null }, 1.0, 50), false);
  assert.equal(isPassingRecord({}, 1.0, 50), false);
});

test('getCompletedCourseIds merges section and legacy enrollments', async () => {
  const client = {
    sectionEnrollment: {
      findMany: async () => [
        { section: { courseId: 'c1' } },
        { section: { courseId: 'c2' } },
      ],
    },
    enrollment: {
      findMany: async () => [{ courseId: 'c3' }, { courseId: 'c1' }],
    },
  };

  const ids = await getCompletedCourseIds('student-1', client);
  assert.deepEqual([...ids].sort(), ['c1', 'c2', 'c3']);
});

test('hasPassedCourse distinguishes passing and failing attempts', async (t) => {
  mockSettings(t);

  const passingClient = {
    sectionEnrollment: { findMany: async () => [sectionRow({ letterGrade: 'C', grade: 60 })] },
    enrollment: { findMany: async () => [] },
  };
  assert.equal(await hasPassedCourse('student-1', 'c1', passingClient), true);

  const failingClient = {
    sectionEnrollment: { findMany: async () => [sectionRow({ letterGrade: 'F', grade: 20 })] },
    enrollment: { findMany: async () => [] },
  };
  assert.equal(await hasPassedCourse('student-1', 'c1', failingClient), false);
});

test('getMissingPrerequisites reports a prerequisite completed with a failing grade', async (t) => {
  mockSettings(t);

  const client = {
    coursePrerequisites: {
      findMany: async () => [{
        Course_CoursePrerequisites_courseIdToCourse: { id: 'c2', code: 'CS102', title: 'OOP' },
        Course_CoursePrerequisites_prerequisiteIdToCourse: { id: 'c1', code: 'CS101', title: 'Intro' },
      }],
    },
    sectionEnrollment: {
      findMany: async (args) => {
        // getCompletedCourseIds lookup, then passed-course lookup.
        if (args.where.status === 'COMPLETED' && !args.where.section?.courseId?.in) {
          return [sectionRow({ courseId: 'c1', letterGrade: 'F', grade: 20 })];
        }
        return [sectionRow({ courseId: 'c1', letterGrade: 'F', grade: 20 })];
      },
    },
    enrollment: { findMany: async () => [] },
  };

  const missing = await getMissingPrerequisites('student-1', ['c2'], client);
  assert.equal(missing.length, 1);
  assert.equal(missing[0].courseCode, 'CS102');
  assert.deepEqual(missing[0].missing.map(m => m.code), ['CS101']);
});

test('getMissingPrerequisites is empty when the prerequisite was passed or none exist', async (t) => {
  mockSettings(t);

  const passedClient = {
    coursePrerequisites: {
      findMany: async () => [{
        Course_CoursePrerequisites_courseIdToCourse: { id: 'c2', code: 'CS102', title: 'OOP' },
        Course_CoursePrerequisites_prerequisiteIdToCourse: { id: 'c1', code: 'CS101', title: 'Intro' },
      }],
    },
    sectionEnrollment: {
      findMany: async () => [sectionRow({ courseId: 'c1', letterGrade: 'A', grade: 90 })],
    },
    enrollment: { findMany: async () => [] },
  };

  assert.deepEqual(await getMissingPrerequisites('student-1', ['c2'], passedClient), []);

  const noPrereqClient = {
    coursePrerequisites: { findMany: async () => [] },
    sectionEnrollment: { findMany: async () => [] },
    enrollment: { findMany: async () => [] },
  };
  assert.deepEqual(await getMissingPrerequisites('student-1', ['c2'], noPrereqClient), []);
});
