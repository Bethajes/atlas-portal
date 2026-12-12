const prisma = require('../services/prisma');
const crypto = require('crypto');
const {
  computeAcademicRecord,
  applyFinalGrade,
  scoreToGrade,
} = require('../services/grading.service');
const { sendNotification } = require('../services/notification.service');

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

    const student = await prisma.student.findUnique({
      where: { userId: studentUserId },
      select: { id: true },
    });

    if (!student) {
      return res.status(404).json({ success: false, message: 'Student not found' });
    }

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

    const enrollments = await prisma.enrollment.findMany({
      where: { courseId },
      include: {
        student: {
          include: {
            user: { select: { name: true, institutionalEmail: true } },
          },
        },
        course: { select: { title: true, credits: true } },
      },
    });

    const grades = enrollments.map((e) => ({
      studentId: e.student?.studentId,
      name: e.student?.user?.name,
      email: e.student?.user?.institutionalEmail,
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
