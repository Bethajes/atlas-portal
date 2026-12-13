/**
 * Prerequisite validation.
 *
 * A course is considered passed when the student has a COMPLETED enrollment
 * (section-based or legacy) with a passing letter grade. The passing
 * threshold is configurable through SystemSetting; it defaults to D (1.0).
 */

const prisma = require('./prisma');
const { getNumberSetting } = require('./settings.service');
const { letterToPoints } = require('../utils/gpa');

/**
 * Return the set of course IDs the student has completed (any status
 * COMPLETED), across both enrollment models.
 */
async function getTransferCreditCourseIds(studentId, client = prisma) {
  if (typeof client.courseEquivalency?.findMany !== 'function') return new Set();
  const rows = await client.courseEquivalency.findMany({
    where: {
      status: 'APPROVED',
      transferRequest: { studentId, status: 'COMPLETED' },
    },
    select: { targetCourseId: true },
  });
  return new Set(rows.map((row) => row.targetCourseId).filter(Boolean));
}

async function getCompletedCourseIds(studentId, client = prisma) {
  const [sectionRows, enrollmentRows, transferIds] = await Promise.all([
    client.sectionEnrollment.findMany({
      where: { studentId, status: 'COMPLETED' },
      select: { section: { select: { courseId: true } } },
    }),
    client.enrollment.findMany({
      where: { studentId, status: 'COMPLETED' },
      select: { courseId: true },
    }),
    getTransferCreditCourseIds(studentId, client),
  ]);

  const ids = new Set(transferIds);
  for (const row of sectionRows) {
    if (row.section?.courseId) ids.add(row.section.courseId);
  }
  for (const row of enrollmentRows) ids.add(row.courseId);
  return ids;
}

function isPassingRecord(record, minPoints, minScore) {
  const points = letterToPoints(record.letterGrade);
  if (points !== null && points !== undefined) {
    return points >= minPoints;
  }
  if (record.grade !== null && record.grade !== undefined) {
    return Number(record.grade) >= minScore;
  }
  return false;
}

/**
 * True when the student has passed the given course.
 */
async function hasPassedCourse(studentId, courseId, client = prisma) {
  const [minPoints, minScore] = await Promise.all([
    getNumberSetting('academic.passingGradePoints'),
    getNumberSetting('academic.passingScore'),
  ]);

  const [sectionRows, enrollmentRows, transferIds] = await Promise.all([
    client.sectionEnrollment.findMany({
      where: { studentId, status: 'COMPLETED', section: { courseId } },
      select: { letterGrade: true, grade: true },
    }),
    client.enrollment.findMany({
      where: { studentId, courseId, status: 'COMPLETED' },
      select: { letterGrade: true, grade: true },
    }),
    getTransferCreditCourseIds(studentId, client),
  ]);

  if (transferIds.has(courseId)) return true;
  return [...sectionRows, ...enrollmentRows].some((record) =>
    isPassingRecord(record, minPoints, minScore)
  );
}

/**
 * Validate prerequisites for a set of courses.
 * Returns [] when everything is satisfied, otherwise an array of
 * { courseId, courseCode, courseTitle, missing: [{ id, code, title }] }.
 */
async function getMissingPrerequisites(studentId, courseIds, client = prisma) {
  if (!courseIds || courseIds.length === 0) return [];

  const [prerequisites, completedIds, transferIds, minPoints, minScore] = await Promise.all([
    client.coursePrerequisites.findMany({
      where: { courseId: { in: courseIds } },
      include: {
        Course_CoursePrerequisites_courseIdToCourse: {
          select: { id: true, code: true, title: true },
        },
        Course_CoursePrerequisites_prerequisiteIdToCourse: {
          select: { id: true, code: true, title: true },
        },
      },
    }),
    getCompletedCourseIds(studentId, client),
    getTransferCreditCourseIds(studentId, client),
    getNumberSetting('academic.passingGradePoints', client),
    getNumberSetting('academic.passingScore', client),
  ]);

  if (prerequisites.length === 0) return [];

  // A completed course only satisfies a prerequisite if it was actually passed.
  // Approved transfer equivalencies are already verified as passed.
  const passedIds = new Set(transferIds);
  const completedList = [...completedIds];
  if (completedList.length > 0) {
    const [sectionRows, enrollmentRows] = await Promise.all([
      client.sectionEnrollment.findMany({
        where: {
          studentId,
          status: 'COMPLETED',
          section: { courseId: { in: completedList } },
        },
        select: { letterGrade: true, grade: true, section: { select: { courseId: true } } },
      }),
      client.enrollment.findMany({
        where: { studentId, status: 'COMPLETED', courseId: { in: completedList } },
        select: { letterGrade: true, grade: true, courseId: true },
      }),
    ]);
    for (const row of sectionRows) {
      if (row.section?.courseId && isPassingRecord(row, minPoints, minScore)) {
        passedIds.add(row.section.courseId);
      }
    }
    for (const row of enrollmentRows) {
      if (row.courseId && isPassingRecord(row, minPoints, minScore)) {
        passedIds.add(row.courseId);
      }
    }
  }

  const byCourse = new Map();
  for (const prerequisite of prerequisites) {
    const course = prerequisite.Course_CoursePrerequisites_courseIdToCourse;
    const required = prerequisite.Course_CoursePrerequisites_prerequisiteIdToCourse;
    if (passedIds.has(required.id)) continue;

    if (!byCourse.has(course.id)) {
      byCourse.set(course.id, {
        courseId: course.id,
        courseCode: course.code,
        courseTitle: course.title,
        missing: [],
      });
    }
    byCourse.get(course.id).missing.push({
      id: required.id,
      code: required.code,
      title: required.title,
    });
  }

  return [...byCourse.values()];
}

module.exports = {
  getCompletedCourseIds,
  getTransferCreditCourseIds,
  hasPassedCourse,
  getMissingPrerequisites,
  isPassingRecord,
};
