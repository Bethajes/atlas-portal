/**
 * Course deficiency engine.
 *
 * Computes student academic deficiencies from live records (no stored snapshot).
 * Deficiencies are derived from enrollments, program curriculum, prerequisites,
 * and program credit requirements.
 */

const prisma = require('./prisma');
const { letterToPoints } = require('../utils/gpa');
const { getNumberSetting } = require('./settings.service');
const { getMissingPrerequisites } = require('./prerequisite.service');

function isPassed(letterGrade, score, minPoints, minScore) {
  const points = letterToPoints(letterGrade);
  if (points !== null && points !== undefined) return points >= minPoints;
  if (score !== null && score !== undefined && Number.isFinite(Number(score))) return Number(score) >= minScore;
  return false;
}

async function collectAttempts(studentId, client = prisma) {
  const equivalencyQuery = typeof client.courseEquivalency?.findMany === 'function'
    ? client.courseEquivalency.findMany({
        where: {
          status: 'APPROVED',
          transferRequest: { studentId, status: 'COMPLETED' },
        },
        include: {
          targetCourse: { select: { id: true, code: true, title: true, credits: true } },
        },
      })
    : Promise.resolve([]);

  const [sectionRows, legacyRows, equivalencyRows] = await Promise.all([
    client.sectionEnrollment.findMany({
      where: { studentId },
      include: {
        section: {
          include: {
            course: { select: { id: true, code: true, title: true, credits: true } },
            semester: { select: { id: true, name: true, year: true, type: true } },
          },
        },
      },
      orderBy: { enrolledAt: 'asc' },
    }),
    client.enrollment.findMany({
      where: { studentId },
      include: {
        course: { select: { id: true, code: true, title: true, credits: true } },
        academicSemester: { select: { id: true, name: true, year: true, type: true } },
      },
      orderBy: { enrolledAt: 'asc' },
    }),
    equivalencyQuery,
  ]);

  const attempts = [];
  const seen = new Set();
  for (const row of sectionRows) {
    const course = row.section?.course;
    if (!course) continue;
    const key = `s:${row.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    attempts.push({
      courseId: course.id,
      courseCode: course.code,
      courseTitle: course.title,
      credits: Number(course.credits) || 0,
      semesterId: row.section?.semester?.id || null,
      semesterName: row.section?.semester?.name || 'Unassigned term',
      status: row.status,
      letterGrade: row.letterGrade || null,
      score: row.grade ?? null,
    });
  }
  for (const row of legacyRows) {
    const key = `e:${row.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    attempts.push({
      courseId: row.courseId,
      courseCode: row.course?.code,
      courseTitle: row.course?.title,
      credits: Number(row.course?.credits) || 0,
      semesterId: row.semesterId || null,
      semesterName: row.academicSemester?.name || 'Unassigned term',
      status: row.status,
      letterGrade: row.letterGrade || null,
      score: row.grade ?? null,
    });
  }
  // Approved equivalencies from finalized transfers count as completed
  // attempts for the destination course without rewriting historical grades.
  for (const row of equivalencyRows) {
    const course = row.targetCourse;
    if (!course) continue;
    const key = `t:${row.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    attempts.push({
      courseId: course.id,
      courseCode: course.code,
      courseTitle: course.title,
      credits: Number(row.creditsAwarded ?? course.credits) || 0,
      semesterId: null,
      semesterName: 'Approved transfer credit',
      status: 'COMPLETED',
      letterGrade: null,
      score: null,
      transferred: true,
    });
  }
  return attempts;
}

async function getStudentDeficiencyReport(studentId, client = prisma) {
  const student = await client.student.findUnique({
    where: { id: studentId },
    include: {
      user: { select: { name: true, institutionalEmail: true } },
      department: { select: { id: true, name: true } },
      program: { select: { id: true, name: true, totalCredits: true } },
    },
  });
  if (!student) {
    const err = new Error('Student not found');
    err.statusCode = 404;
    throw err;
  }

  const [minPoints, minScore, attempts, requiredProgramCourses] = await Promise.all([
    getNumberSetting('academic.passingGradePoints', client),
    getNumberSetting('academic.passingScore', client),
    collectAttempts(studentId, client),
    client.programCourse.findMany({
      where: { programId: student.programId, isRequired: true },
      include: { course: { select: { id: true, code: true, title: true, credits: true } } },
      orderBy: [{ year: 'asc' }, { semester: 'asc' }, { course: { code: 'asc' } }],
    }),
  ]);

  const byCourse = new Map();
  for (const attempt of attempts) {
    const list = byCourse.get(attempt.courseId) || [];
    list.push(attempt);
    byCourse.set(attempt.courseId, list);
  }

  const deficiencies = [];
  let passedRequiredCredits = 0;
  const passedCourseIds = new Set();

  for (const [courseId, courseAttempts] of byCourse.entries()) {
    const passed = courseAttempts.some((a) => a.transferred || isPassed(a.letterGrade, a.score, minPoints, minScore));
    const latest = courseAttempts[courseAttempts.length - 1];
    const failedAttempts = courseAttempts.filter((a) => a.status === 'FAILED' || (a.status === 'COMPLETED' && !isPassed(a.letterGrade, a.score, minPoints, minScore)));
    const incompleteAttempts = courseAttempts.filter((a) => !['COMPLETED', 'FAILED', 'DROPPED', 'WITHDRAWN'].includes(String(a.status || '').toUpperCase()));

    if (passed) {
      passedCourseIds.add(courseId);
    }

    if (!passed && failedAttempts.length > 0) {
      deficiencies.push({
        type: 'FAILED_COURSE',
        severity: 'HIGH',
        courseId,
        courseCode: latest.courseCode,
        courseTitle: latest.courseTitle,
        credits: latest.credits,
        details: `Failed ${failedAttempts.length} time(s); latest grade ${latest.letterGrade ?? latest.score ?? 'N/A'}.`,
        semesterName: latest.semesterName,
      });
    }

    if (!passed && incompleteAttempts.length > 0) {
      deficiencies.push({
        type: 'INCOMPLETE_COURSE',
        severity: 'HIGH',
        courseId,
        courseCode: latest.courseCode,
        courseTitle: latest.courseTitle,
        credits: latest.credits,
        details: `Course has an incomplete/in-progress attempt (${latest.status}).`,
        semesterName: latest.semesterName,
      });
    }

    if (courseAttempts.length > 1) {
      deficiencies.push({
        type: 'REPEATED_COURSE',
        severity: 'MEDIUM',
        courseId,
        courseCode: latest.courseCode,
        courseTitle: latest.courseTitle,
        credits: latest.credits,
        details: `Course attempted ${courseAttempts.length} time(s).`,
        semesterName: latest.semesterName,
      });
    }
  }

  const missingRequired = [];
  for (const pc of requiredProgramCourses) {
    const course = pc.course;
    if (!course) continue;
    const attemptsForCourse = byCourse.get(course.id) || [];
    const passed = attemptsForCourse.some((a) => a.transferred || isPassed(a.letterGrade, a.score, minPoints, minScore));
    if (passed) {
      passedRequiredCredits += Number(course.credits) || 0;
      continue;
    }
    missingRequired.push({
      type: 'MISSING_COMPULSORY_COURSE',
      severity: 'HIGH',
      courseId: course.id,
      courseCode: course.code,
      courseTitle: course.title,
      credits: Number(course.credits) || 0,
      details: `Required curriculum course not passed (year ${pc.year}, semester ${pc.semester}).`,
      curriculumYear: pc.year,
      curriculumSemester: pc.semester,
    });
  }
  deficiencies.push(...missingRequired);

  const requiredCredits = student.program?.totalCredits ?? 0;
  const completedCredits = Number(student.totalCredits || 0);
  if (requiredCredits > 0 && completedCredits < requiredCredits) {
    deficiencies.push({
      type: 'OUTSTANDING_CREDIT_REQUIREMENT',
      severity: 'HIGH',
      courseId: null,
      courseCode: null,
      courseTitle: null,
      credits: requiredCredits - completedCredits,
      details: `Completed ${completedCredits}/${requiredCredits} required credits.`,
    });
  }

  // Prerequisite gaps for the student's current curriculum year/semester.
  const currentCurriculum = await client.programCourse.findMany({
    where: { programId: student.programId, year: student.currentYear, semester: student.currentSemester === 'FALL' ? 1 : 2 },
    select: { courseId: true },
  });
  const missingPrereqs = await getMissingPrerequisites(student.id, currentCurriculum.map((c) => c.courseId), client);
  for (const gap of missingPrereqs) {
    deficiencies.push({
      type: 'MISSING_PREREQUISITE',
      severity: 'HIGH',
      courseId: gap.courseId,
      courseCode: gap.courseCode,
      courseTitle: gap.courseTitle,
      credits: null,
      details: `Missing prerequisite(s): ${gap.missing.map((m) => m.code).join(', ')}.`,
      missingPrerequisites: gap.missing,
    });
  }

  const summary = deficiencies.reduce((acc, item) => {
    acc.total += 1;
    acc.byType[item.type] = (acc.byType[item.type] || 0) + 1;
    if (item.severity === 'HIGH') acc.high += 1;
    else if (item.severity === 'MEDIUM') acc.medium += 1;
    else acc.low += 1;
    return acc;
  }, { total: 0, high: 0, medium: 0, low: 0, byType: {} });

  return {
    student: {
      id: student.id,
      studentId: student.studentId,
      name: student.user?.name || '',
      email: student.user?.institutionalEmail || '',
      status: student.status,
      academicLevel: student.academicLevel,
      currentYear: student.currentYear,
      currentSemester: student.currentSemester,
      department: student.department,
      program: student.program,
      cumulativeGPA: student.cumulativeGPA,
      totalCredits: completedCredits,
      requiredCredits,
    },
    summary,
    deficiencies,
  };
}

async function listDeficiencyReports(filters = {}) {
  const where = {};
  if (filters.departmentId) where.departmentId = String(filters.departmentId);
  if (filters.programId) where.programId = String(filters.programId);
  if (filters.status) where.status = String(filters.status).toUpperCase();
  if (filters.studentId) where.id = String(filters.studentId);
  if (filters.academicYear) where.enrollmentYear = Number(filters.academicYear);

  const students = await prisma.student.findMany({
    where,
    select: { id: true },
    orderBy: [{ currentYear: 'asc' }, { studentId: 'asc' }],
    take: Math.min(200, Math.max(1, Number(filters.limit) || 50)),
  });

  const reports = [];
  for (const student of students) {
    const report = await getStudentDeficiencyReport(student.id);
    const hasFilters = filters.type || filters.course || filters.semester;
    let deficiencies = report.deficiencies;
    if (filters.type) deficiencies = deficiencies.filter((d) => d.type === String(filters.type).toUpperCase());
    if (filters.course) {
      const q = String(filters.course).toLowerCase();
      deficiencies = deficiencies.filter((d) => String(d.courseCode || '').toLowerCase().includes(q) || String(d.courseTitle || '').toLowerCase().includes(q));
    }
    if (filters.semester) {
      const q = String(filters.semester).toLowerCase();
      deficiencies = deficiencies.filter((d) => String(d.semesterName || '').toLowerCase().includes(q));
    }
    if (hasFilters && deficiencies.length === 0) continue;
    reports.push({
      ...report,
      deficiencies,
      summary: {
        ...report.summary,
        total: deficiencies.length,
      },
    });
  }
  return reports;
}

module.exports = {
  getStudentDeficiencyReport,
  listDeficiencyReports,
};
