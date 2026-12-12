/**
 * Student Lifecycle & Academic Progression Service
 *
 * Handles year-to-level mapping, academic progression, graduation eligibility,
 * and lifecycle state transitions. Thresholds are read from SystemSetting so
 * institutions can change policy without code changes.
 */

const prisma = require('./prisma');
const { sendNotification } = require('./notification.service');
const { getSetting, getNumberSetting, getBooleanSetting } = require('./settings.service');
const { computeAcademicRecord } = require('./grading.service');
const { getCompletedCourseIds } = require('./prerequisite.service');
const { getExitExamGraduationBlock } = require('./exitExam.service');

// ─── Year → AcademicLevel mapping ────────────────────────────
const YEAR_TO_LEVEL = {
  0: 'ADMITTED',
  1: 'FRESHMAN',
  2: 'SOPHOMORE',
  3: 'JUNIOR',
  4: 'SENIOR',
};

function yearToLevel(year) {
  return YEAR_TO_LEVEL[year] ?? 'SENIOR';
}

async function getProgressionCredits() {
  const configured = await getSetting('academic.progressionMinCredits');
  const source = configured && typeof configured === 'object' ? configured : {};
  return {
    1: Number(source[1] ?? source['1'] ?? 24),
    2: Number(source[2] ?? source['2'] ?? 56),
    3: Number(source[3] ?? source['3'] ?? 88),
  };
}

/**
 * Check if a student is eligible for graduation. Every return path includes
 * the same fields so callers can render a complete status.
 */
async function checkGraduationEligibility(studentId) {
  const student = await prisma.student.findUnique({
    where: { id: studentId },
    include: {
      program: { select: { id: true, totalCredits: true, minGPA: true, durationYears: true } },
    },
  });
  if (!student) throw new Error('Student not found');

  const [record, requiredProgramCourses, completedCourseIds, configuredMinGpa] = await Promise.all([
    computeAcademicRecord(studentId),
    prisma.programCourse.findMany({
      where: { programId: student.programId, isRequired: true },
      select: { courseId: true, course: { select: { code: true } } },
    }),
    getCompletedCourseIds(studentId),
    getNumberSetting('academic.graduationMinCGPA'),
  ]);

  const completedCredits = record.earnedCredits;
  const requiredCredits = student.program?.totalCredits ?? 128;
  const minGPA = student.program?.minGPA ?? configuredMinGpa;
  const cgpa = record.cgpa;

  const missingRequired = requiredProgramCourses.filter((pc) => !completedCourseIds.has(pc.courseId));

  const exitExamRequired = await getBooleanSetting('academic.exitExamRequired');
  const exitExamBlock = exitExamRequired ? await getExitExamGraduationBlock(studentId) : null;

  const base = {
    completedCredits,
    requiredCredits,
    cgpa,
    minGPA,
    missingRequiredCount: missingRequired.length,
    missingRequiredCourses: missingRequired.map((pc) => pc.course?.code).filter(Boolean),
    requiredCoursesCompleted: requiredProgramCourses.length - missingRequired.length,
    requiredCoursesTotal: requiredProgramCourses.length,
    exitExamRequired,
    exitExamSatisfied: !exitExamBlock,
  };

  if (missingRequired.length > 0) {
    return {
      eligible: false,
      reason: `${missingRequired.length} required course(s) not completed (e.g. ${missingRequired[0].course?.code || 'curriculum'})`,
      ...base,
    };
  }

  if (completedCredits < requiredCredits) {
    return {
      eligible: false,
      reason: `Insufficient credits: ${completedCredits}/${requiredCredits}`,
      ...base,
    };
  }

  if (cgpa < minGPA) {
    return {
      eligible: false,
      reason: `CGPA ${cgpa.toFixed(2)} below minimum ${Number(minGPA).toFixed(2)}`,
      ...base,
    };
  }

  if (exitExamBlock) {
    return {
      eligible: false,
      reason: exitExamBlock,
      ...base,
      exitExamRequired: true,
      exitExamSatisfied: false,
    };
  }

  return { eligible: true, reason: 'All requirements met', ...base };
}

/**
 * Graduate a student — sets status=GRADUATED, academicLevel=GRADUATED.
 */
async function graduateStudent(studentId, performedBy) {
  const check = await checkGraduationEligibility(studentId);
  if (!check.eligible) throw new Error(check.reason);

  const student = await prisma.$transaction(async (tx) => {
    const updated = await tx.student.update({
      where: { id: studentId },
      data: {
        status: 'GRADUATED',
        academicLevel: 'GRADUATED',
        graduatedAt: new Date(),
      },
      include: { user: { select: { id: true, name: true } } },
    });

    if (performedBy && performedBy !== 'SYSTEM') {
      await tx.auditLog.create({
        data: {
          userId: performedBy,
          action: 'GRADUATE_STUDENT',
          resource: 'Student',
          details: {
            studentId,
            cgpa: check.cgpa,
            completedCredits: check.completedCredits,
          },
        },
      });
    }

    return updated;
  });

  await sendNotification(
    student.user.id,
    'Congratulations — You Have Graduated!',
    `You have successfully completed all requirements for your degree. Your CGPA is ${check.cgpa.toFixed(2)}.`,
    'SUCCESS',
    { link: '/student/transcript' },
  );

  return { student, ...check };
}

/**
 * Evaluate and promote a student to the next academic year/level.
 */
async function progressStudent(studentId, performedBy) {
  const student = await prisma.student.findUnique({
    where: { id: studentId },
    include: {
      program: { select: { durationYears: true, totalCredits: true, minGPA: true } },
    },
  });
  if (!student) throw new Error('Student not found');

  if (student.status === 'GRADUATED') {
    return { promoted: false, reason: 'Student has already graduated' };
  }
  if (['SUSPENDED', 'WITHDRAWN', 'DROPPED'].includes(student.status)) {
    return { promoted: false, reason: `Cannot progress student with status: ${student.status}` };
  }

  const maxYear = student.program?.durationYears ?? 4;
  if (student.currentYear >= maxYear) {
    const gradCheck = await checkGraduationEligibility(studentId);
    if (gradCheck.eligible) {
      await graduateStudent(studentId, performedBy);
      return {
        promoted: true,
        graduated: true,
        reason: 'Student graduated',
        newYear: student.currentYear,
        newLevel: 'GRADUATED',
        completedCredits: gradCheck.completedCredits,
        minCredits: gradCheck.requiredCredits,
        cgpa: gradCheck.cgpa,
      };
    }
    return {
      promoted: false,
      reason: `Student is in final year. ${gradCheck.reason}`,
      completedCredits: gradCheck.completedCredits,
      minCredits: gradCheck.requiredCredits,
      cgpa: gradCheck.cgpa,
      missingRequiredCount: gradCheck.missingRequiredCount,
    };
  }

  const [progressionCredits, minCGPA, record, activeSemester] = await Promise.all([
    getProgressionCredits(),
    getNumberSetting('academic.progressionMinCGPA'),
    computeAcademicRecord(studentId),
    prisma.academicSemester.findFirst({ where: { isActive: true } }),
  ]);

  const minCredits = progressionCredits[student.currentYear] ?? progressionCredits[1] ?? 24;
  const completedCredits = record.earnedCredits;
  const cgpa = record.cgpa;

  const notifyProbation = async (reason) => {
    await sendNotification(
      student.userId,
      'Academic Probation',
      `${reason}. Completed credits: ${completedCredits}/${minCredits}; CGPA: ${cgpa.toFixed(2)}. Please contact the registrar's office about your academic standing.`,
      'WARNING',
      { link: '/dashboard' },
    );
  };

  if (completedCredits < minCredits) {
    if (cgpa < minCGPA) {
      await prisma.student.update({ where: { id: studentId }, data: { status: 'PROBATION' } });
      await notifyProbation(`You have been placed on academic probation. Insufficient credits: ${completedCredits}/${minCredits}`);
    }
    return {
      promoted: false,
      reason: `Insufficient credits: ${completedCredits}/${minCredits}`,
      completedCredits,
      minCredits,
      cgpa,
    };
  }

  if (cgpa < minCGPA) {
    await prisma.student.update({ where: { id: studentId }, data: { status: 'PROBATION' } });
    await notifyProbation(`You have been placed on academic probation. CGPA ${cgpa.toFixed(2)} is below the minimum ${minCGPA.toFixed(2)}`);
    return {
      promoted: false,
      reason: `CGPA ${cgpa.toFixed(2)} below minimum ${minCGPA.toFixed(2)}`,
      completedCredits,
      minCredits,
      cgpa,
    };
  }

  const newYear = student.currentYear + 1;
  const newLevel = yearToLevel(newYear);

  const updated = await prisma.$transaction(async (tx) => {
    const promoted = await tx.student.update({
      where: { id: studentId },
      data: {
        currentYear: newYear,
        academicLevel: newLevel,
        status: 'ACTIVE',
        currentSemester: activeSemester?.type ?? 'FALL',
        ...(activeSemester ? { currentSemesterId: activeSemester.id } : {}),
      },
      include: { user: { select: { id: true, name: true } } },
    });

    if (performedBy && performedBy !== 'SYSTEM') {
      await tx.auditLog.create({
        data: {
          userId: performedBy,
          action: 'PROGRESS_STUDENT',
          resource: 'Student',
          details: {
            studentId,
            fromYear: student.currentYear,
            toYear: newYear,
            newLevel,
            completedCredits,
            cgpa,
          },
        },
      });
    }

    return promoted;
  });

  await sendNotification(
    updated.user.id,
    `Academic Promotion — ${newLevel}`,
    `Congratulations! You have been promoted to Year ${newYear} (${newLevel}). Your CGPA is ${cgpa.toFixed(2)}.`,
    'SUCCESS',
    { link: '/dashboard' },
  );

  return {
    promoted: true,
    reason: 'Promotion successful',
    newYear,
    newLevel,
    newSemesterId: activeSemester?.id ?? null,
    completedCredits,
    minCredits,
    cgpa,
  };
}

/**
 * Bulk progress all eligible students in a program/department.
 */
async function bulkProgressStudents(filters = {}) {
  const where = { status: { in: ['ACTIVE', 'PROBATION'] }, ...filters };
  const students = await prisma.student.findMany({ where, select: { id: true } });

  const results = [];
  for (const s of students) {
    try {
      const result = await progressStudent(s.id, 'SYSTEM');
      results.push({ studentId: s.id, ...result });
    } catch (e) {
      results.push({ studentId: s.id, promoted: false, reason: e.message });
    }
  }
  return results;
}

module.exports = {
  yearToLevel,
  checkGraduationEligibility,
  graduateStudent,
  progressStudent,
  bulkProgressStudents,
  getCompletedCourseIds,
  YEAR_TO_LEVEL,
};
