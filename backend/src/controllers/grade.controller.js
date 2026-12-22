const prisma = require('../services/prisma');
const crypto = require('crypto');
const {
  computeAcademicRecord,
  applyFinalGrade,
  scoreToGrade,
} = require('../services/grading.service');
const { sendNotification } = require('../services/notification.service');
const { instructorTeachesCourse } = require('../services/authorization.service');

/**
 * Instructors may only grade/read grades for courses they teach (direct
 * Course.instructorId or via a taught section). ADMIN is unrestricted.
 * Returns true when the request may proceed; otherwise sends the error
 * response (404 unknown course / 403 not the course instructor).
 */
async function assertInstructorOwnsCourse(req, res, courseId) {
  const { allowed, course } = await instructorTeachesCourse(req.user.id, courseId);
  if (!course) {
    res.status(404).json({ success: false, message: 'Course not found' });
    return false;
  }
  if (!allowed) {
    res.status(403).json({ success: false, message: 'Not authorized for this course' });
    return false;
  }
  return true;
}

const getMyGrades = async (req, res) => {
  try {
    const studentUserId = req.user.id;

    const student = await prisma.student.findUnique({
      where: { userId: studentUserId },
      select: { id: true, cumulativeGPA: true, totalCredits: true, status: true },
    });

    if (!student) {
      return res.status(200).json({
        success: true,
        cgpa: 0.0,
        totalCredits: 0,
        academicStatus: 'ACTIVE',
        semesters: [],
      });
    }

    const record = await computeAcademicRecord(student.id);

    const semesters = record.semesters.map((semester) => ({
      semesterName: semester.semesterName,
      year: semester.year,
      type: semester.type,
      semesterGPA: semester.semesterGPA,
      semesterCredits: semester.semesterCredits,
      courses: semester.courses.map((course) => ({
        code: course.courseCode,
        title: course.courseTitle,
        credits: course.credits,
        score: course.score,
        letterGrade: course.letterGrade,
        gradePoint: course.gradePoint,
        status: course.status,
      })),
    }));

    return res.status(200).json({
      success: true,
      cgpa: record.cgpa,
      totalCredits: record.earnedCredits,
      attemptedCredits: record.attemptedCredits,
      academicStatus: student.status ?? 'ACTIVE',
      semesters,
    });
  } catch (error) {
    console.error('Get grades error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Error: ' + error.message,
    });
  }
};

const enterFinalGrade = async (req, res) => {
  try {
    const { studentUserId, courseId, semesterId, score } = req.body;

    if (!studentUserId || !courseId || !semesterId || score === undefined) {
      return res.status(400).json({
        success: false,
        message: 'studentUserId, courseId, semesterId and score are required',
      });
    }

    const numericScore = Number(score);
    if (!Number.isFinite(numericScore) || numericScore < 0 || numericScore > 100) {
      return res.status(400).json({
        success: false,
        message: 'Score must be a number between 0 and 100',
      });
    }

    if (req.user.role === 'INSTRUCTOR') {
      if (!(await assertInstructorOwnsCourse(req, res, courseId))) return;
    }

    const student = await prisma.student.findUnique({
      where: { userId: studentUserId },
      select: { id: true },
    });

    if (!student) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

    // Capture the prior grade (either enrollment model) for the audit row.
    const [priorSection, priorLegacy] = await Promise.all([
      prisma.sectionEnrollment.findFirst({
        where: { studentId: student.id, section: { courseId, ...(semesterId ? { semesterId } : {}) } },
        select: { grade: true, letterGrade: true },
      }),
      prisma.enrollment.findFirst({
        where: { studentId: student.id, courseId, ...(semesterId ? { semesterId } : {}) },
        select: { grade: true, letterGrade: true },
      }),
    ]);
    const priorGrade = priorSection?.grade ?? priorLegacy?.grade ?? null;
    const priorLetterGrade = priorSection?.letterGrade ?? priorLegacy?.letterGrade ?? null;

    const result = await prisma.$transaction(async (tx) => {
      const applied = await applyFinalGrade({
        studentId: student.id,
        courseId,
        semesterId,
        score: numericScore,
        client: tx,
      });

      if (applied.sectionUpdates === 0 && applied.legacyUpdates === 0) {
        return { notEnrolled: true };
      }

      await tx.grade.create({
        data: {
          id: crypto.randomUUID(),
          studentId: studentUserId,
          courseId,
          semesterId,
          score: numericScore,
          maxScore: 100,
          gradePoint: applied.gradePoint,
          letterGrade: applied.letterGrade,
          type: 'FINAL',
          gradedBy: req.user.id,
          gradedAt: new Date(),
          updatedAt: new Date(),
        },
      });

      const course = await tx.course.findUnique({
        where: { id: courseId },
        select: { code: true },
      });

      // Immutable audit trail for every grade write (old and new values).
      await tx.auditLog.create({
        data: {
          id: crypto.randomUUID(),
          userId: req.user.id,
          action: 'ENTER_FINAL_GRADE',
          resource: 'Grade',
          details: {
            studentId: student.id,
            studentUserId,
            courseId,
            semesterId,
            oldScore: priorGrade,
            oldLetterGrade: priorLetterGrade,
            newScore: applied.score,
            newLetterGrade: applied.letterGrade,
          },
        },
      });

      return { ...applied, courseCode: course?.code || null };
    });

    if (result.notEnrolled) {
      return res.status(404).json({ success: false, message: 'Enrollment not found' });
    }

    await sendNotification(
      studentUserId,
      result.passed ? 'Grade Posted' : 'Grade Posted — Review Required',
      `Your final grade for ${result.courseCode || 'a course'} is ${result.letterGrade} (${result.score}). Your CGPA is now ${Number(result.cgpa || 0).toFixed(2)}.`,
      result.passed ? 'SUCCESS' : 'WARNING',
      { link: '/dashboard' },
    );

    return res.status(200).json({
      success: true,
      message: `Grade saved: ${result.letterGrade}. CGPA is now ${result.cgpa}.`,
      data: result,
    });
  } catch (error) {
    console.error('Enter grade error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

const getCourseGrades = async (req, res) => {
  try {
    const { courseId } = req.params;

    if (req.user.role === 'INSTRUCTOR') {
      if (!(await assertInstructorOwnsCourse(req, res, courseId))) return;
    } else {
      const course = await prisma.course.findUnique({ where: { id: courseId }, select: { id: true } });
      if (!course) {
        return res.status(404).json({ success: false, message: 'Course not found' });
      }
    }

    const enrollments = await prisma.enrollment.findMany({
      where: { courseId },
      include: {
        student: {
          include: {
            user: { select: { name: true } },
          },
        },
        course: { select: { title: true, credits: true } },
      },
    });

    // Explicit DTO: no institutional emails in the gradebook projection.
    const grades = enrollments.map((e) => ({
      studentId: e.student?.studentId,
      name: e.student?.user?.name,
      score: e.grade,
      letterGrade: e.letterGrade || scoreToGrade(e.grade)?.letterGrade || null,
      status: e.status,
    }));

    return res.status(200).json({ success: true, courseId, grades });
  } catch (error) {
    console.error('Get course grades error:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = { enterFinalGrade, getMyGrades, getCourseGrades };
