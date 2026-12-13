/**
 * Grading service — one grade scale and one academic-record calculation for
 * grade entry, instructor grading, student portals, and transcripts.
 *
 * Grade points follow the 4.0 scale in utils/gpa.js. Both enrollment models
 * (SectionEnrollment and legacy Enrollment) are updated together and a course
 * is never double-counted.
 */

const prisma = require('./prisma');
const { GRADE_POINTS, letterToPoints } = require('../utils/gpa');
const { getNumberSetting } = require('./settings.service');

const SCORE_BANDS = [
  { min: 90, letterGrade: 'A+' },
  { min: 85, letterGrade: 'A' },
  { min: 80, letterGrade: 'A-' },
  { min: 75, letterGrade: 'B+' },
  { min: 70, letterGrade: 'B' },
  { min: 65, letterGrade: 'B-' },
  { min: 60, letterGrade: 'C+' },
  { min: 55, letterGrade: 'C' },
  { min: 50, letterGrade: 'C-' },
  { min: 45, letterGrade: 'D+' },
  { min: 40, letterGrade: 'D' },
  { min: 35, letterGrade: 'D-' },
  { min: 0, letterGrade: 'F' },
];

function scoreToGrade(score) {
  if (score === null || score === undefined || score === '') return null;
  const value = Number(score);
  if (!Number.isFinite(value)) return null;
  const band = SCORE_BANDS.find((candidate) => value >= candidate.min) || SCORE_BANDS[SCORE_BANDS.length - 1];
  return {
    letterGrade: band.letterGrade,
    gradePoint: GRADE_POINTS[band.letterGrade],
  };
}

function isValidLetterGrade(letterGrade) {
  return Boolean(letterGrade) && Object.prototype.hasOwnProperty.call(GRADE_POINTS, letterGrade.toUpperCase());
}

/**
 * Fetch every graded/completed attempt for a student from both enrollment
 * models, de-duplicated by course + semester.
 */
async function collectGradeEntries(studentId, client = prisma) {
  const [sectionRows, legacyRows] = await Promise.all([
    client.sectionEnrollment.findMany({
      where: { studentId, status: { in: ['COMPLETED', 'FAILED'] } },
      include: {
        section: {
          include: {
            course: { select: { id: true, code: true, title: true, credits: true } },
            semester: { select: { id: true, name: true, year: true, type: true } },
          },
        },
      },
    }),
    client.enrollment.findMany({
      where: { studentId, status: { in: ['COMPLETED', 'FAILED'] } },
      include: {
        course: { select: { id: true, code: true, title: true, credits: true } },
        academicSemester: { select: { id: true, name: true, year: true, type: true } },
      },
    }),
  ]);

  const entries = [];
  const seen = new Set();

  for (const row of sectionRows) {
    const course = row.section?.course;
    const semester = row.section?.semester;
    if (!course) continue;
    const key = `${course.id}:${semester?.id || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({
      courseId: course.id,
      courseCode: course.code,
      courseTitle: course.title,
      credits: Number(course.credits) || 0,
      semesterId: semester?.id || null,
      semesterName: semester?.name || 'Unassigned term',
      semesterYear: semester?.year ?? null,
      semesterType: semester?.type ?? null,
      score: row.grade ?? null,
      letterGrade: row.letterGrade || scoreToGrade(row.grade)?.letterGrade || null,
      status: row.status,
    });
  }

  for (const row of legacyRows) {
    const key = `${row.courseId}:${row.semesterId || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({
      courseId: row.courseId,
      courseCode: row.course?.code,
      courseTitle: row.course?.title,
      credits: Number(row.course?.credits) || 0,
      semesterId: row.semesterId || null,
      semesterName: row.academicSemester?.name || 'Unassigned term',
      semesterYear: row.academicSemester?.year ?? null,
      semesterType: row.academicSemester?.type ?? null,
      score: row.grade ?? null,
      letterGrade: row.letterGrade || scoreToGrade(row.grade)?.letterGrade || null,
      status: row.status,
    });
  }

  return entries;
}

/**
 * Compute CGPA, earned credits, and semester groupings without writing.
 */
async function collectTransferCreditEntries(studentId, client = prisma) {
  if (typeof client.courseEquivalency?.findMany !== 'function') return [];
  const rows = await client.courseEquivalency.findMany({
    where: {
      status: 'APPROVED',
      transferRequest: { studentId, status: 'COMPLETED' },
    },
    include: {
      targetCourse: { select: { id: true, code: true, title: true, credits: true } },
    },
    orderBy: { createdAt: 'asc' },
  });

  return rows
    .filter((row) => row.targetCourse)
    .map((row) => ({
      id: row.id,
      courseId: row.targetCourse.id,
      courseCode: row.targetCourse.code,
      courseTitle: row.targetCourse.title,
      credits: Number(row.creditsAwarded ?? row.targetCourse.credits) || 0,
      semesterId: null,
      semesterName: 'Approved transfer credit',
      semesterYear: null,
      semesterType: null,
      score: null,
      letterGrade: null,
      status: 'COMPLETED',
      transferred: true,
    }));
}

async function computeAcademicRecord(studentId, client = prisma) {
  const [entries, transferCredits, minPassPoints, minPassScore] = await Promise.all([
    collectGradeEntries(studentId, client),
    collectTransferCreditEntries(studentId, client),
    getNumberSetting('academic.passingGradePoints', client),
    getNumberSetting('academic.passingScore', client),
  ]);

  let totalPoints = 0;
  let attemptedCredits = 0;
  let earnedCredits = 0;
  const passedCourseIds = new Set();

  for (const entry of entries) {
    const points = letterToPoints(entry.letterGrade);
    const passed =
      points !== null
        ? points >= minPassPoints
        : entry.score !== null && Number(entry.score) >= minPassScore;

    entry.gradePoint = points;
    entry.passed = passed;

    if (points !== null && entry.credits > 0) {
      totalPoints += points * entry.credits;
      attemptedCredits += entry.credits;
    }
    if (passed && entry.credits > 0) {
      earnedCredits += entry.credits;
      if (entry.courseId) passedCourseIds.add(entry.courseId);
    }
  }

  // Approved transfer credits count toward earned credits only. They do not
  // affect GPA because no local grade/points are recorded for them. Avoid
  // double-counting when the destination course was already passed locally.
  for (const transfer of transferCredits) {
    transfer.gradePoint = null;
    transfer.passed = true;
    if (!transfer.courseId || passedCourseIds.has(transfer.courseId)) continue;
    if (transfer.credits > 0) {
      earnedCredits += transfer.credits;
      passedCourseIds.add(transfer.courseId);
    }
    entries.push(transfer);
  }

  const cgpa = attemptedCredits > 0
    ? parseFloat((totalPoints / attemptedCredits).toFixed(2))
    : 0;

  const bySemester = new Map();
  for (const entry of entries) {
    const key = entry.semesterId || 'unassigned';
    if (!bySemester.has(key)) {
      bySemester.set(key, {
        semesterId: entry.semesterId,
        semesterName: entry.semesterName,
        year: entry.semesterYear,
        type: entry.semesterType,
        courses: [],
        semesterCredits: 0,
        semesterPoints: 0,
        semesterGPA: 0,
      });
    }
    const group = bySemester.get(key);
    group.courses.push(entry);
    if (entry.gradePoint !== null && entry.credits > 0) {
      group.semesterCredits += entry.credits;
      group.semesterPoints += entry.gradePoint * entry.credits;
    }
  }

  for (const group of bySemester.values()) {
    group.semesterGPA = group.semesterCredits > 0
      ? parseFloat((group.semesterPoints / group.semesterCredits).toFixed(2))
      : 0;
    delete group.semesterPoints;
  }

  return {
    entries,
    semesters: [...bySemester.values()],
    cgpa,
    attemptedCredits,
    earnedCredits,
  };
}

/**
 * Recalculate and persist the student's CGPA and earned credits.
 */
async function recalculateStudentAcademicRecord(studentId, client = prisma) {
  const record = await computeAcademicRecord(studentId, client);
  await client.student.update({
    where: { id: studentId },
    data: {
      cumulativeGPA: record.cgpa,
      totalCredits: record.earnedCredits,
    },
  });
  return record;
}

/**
 * Apply a final grade to both enrollment models, then recalculate the record.
 * `score` is preferred; a letter grade alone is also accepted.
 */
async function applyFinalGrade({
  studentId,
  courseId,
  semesterId,
  sectionId = null,
  score,
  letterGrade,
  client = prisma,
}) {
  const [minPassPoints, minPassScore] = await Promise.all([
    getNumberSetting('academic.passingGradePoints'),
    getNumberSetting('academic.passingScore'),
  ]);

  let resolvedLetter = letterGrade ? letterGrade.toUpperCase() : null;
  let resolvedScore = score === undefined || score === null ? null : Number(score);
  let gradePoint = resolvedLetter ? letterToPoints(resolvedLetter) : null;

  if ((!resolvedLetter || gradePoint === null) && resolvedScore !== null) {
    const derived = scoreToGrade(resolvedScore);
    resolvedLetter = derived?.letterGrade || resolvedLetter;
    gradePoint = derived?.gradePoint ?? gradePoint;
  }

  if (resolvedScore === null && gradePoint !== null) {
    // Numeric score is unknown; leave it null rather than inventing one.
    resolvedScore = null;
  }

  const passed =
    gradePoint !== null
      ? gradePoint >= minPassPoints
      : resolvedScore !== null && resolvedScore >= minPassScore;

  const status = passed ? 'COMPLETED' : 'FAILED';

  const sectionUpdate = await client.sectionEnrollment.updateMany({
    where: {
      studentId,
      ...(sectionId
        ? { sectionId }
        : {
            section: {
              courseId,
              ...(semesterId ? { semesterId } : {}),
            },
          }),
    },
    data: {
      grade: resolvedScore,
      letterGrade: resolvedLetter,
      status,
    },
  });

  const legacyUpdate = semesterId
    ? await client.enrollment.updateMany({
        where: { studentId, courseId, semesterId },
        data: {
          grade: resolvedScore,
          letterGrade: resolvedLetter,
          status,
          completedAt: new Date(),
        },
      })
    : { count: 0 };

  const record = await recalculateStudentAcademicRecord(studentId, client);

  return {
    letterGrade: resolvedLetter,
    gradePoint,
    score: resolvedScore,
    passed,
    status,
    sectionUpdates: sectionUpdate.count,
    legacyUpdates: legacyUpdate.count,
    cgpa: record.cgpa,
    earnedCredits: record.earnedCredits,
  };
}

module.exports = {
  SCORE_BANDS,
  GRADE_POINTS,
  scoreToGrade,
  isValidLetterGrade,
  collectGradeEntries,
  computeAcademicRecord,
  recalculateStudentAcademicRecord,
  applyFinalGrade,
};
