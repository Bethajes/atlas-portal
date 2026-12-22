const prisma = require('../services/prisma');
const asyncHandler = require('../utils/asyncHandler');
const crypto = require('crypto');
const { sendNotification } = require('../services/notification.service');
const {
  getRegistrationState,
  canStudentAttemptRegistration,
} = require('../utils/registrationWindow');
const {
  getNumberSetting,
  getBooleanSetting,
} = require('../services/settings.service');
const {
  getMissingPrerequisites,
  getCompletedCourseIds,
} = require('../services/prerequisite.service');
const {
  RegistrationError,
  getActiveSemester,
  resolveCurriculumSelections,
  validateRegistration,
  submitRegistration,
  getOutstandingPriorBalance,
} = require('../services/registration.service');
const {
  DOCUMENT_CATEGORIES,
  registerDocument,
} = require('../services/documentAsset.service');

function sendRegistrationError(res, error) {
  if (error instanceof RegistrationError) {
    return res.status(error.statusCode).json({
      success: false,
      message: error.message,
      ...(error.details || {}),
    });
  }
  throw error;
}

/**
 * @desc    Get curriculum courses for student's current year/semester
 * @route   GET /api/registration/available-courses
 * @access  Private (Student)
 */
const getAvailableCourses = asyncHandler(async (req, res) => {
  const userId = req.user.id;

  const student = await prisma.student.findUnique({
    where: { userId },
    include: {
      program: { select: { id: true, name: true, code: true, durationYears: true, totalCredits: true } },
      department: { select: { name: true, code: true } },
    },
  });

  if (!student) {
    return res.status(404).json({ success: false, message: 'Student profile not found' });
  }

  // Find the active semester (isActive=true) OR the nearest upcoming one
  let activeSemester = await prisma.academicSemester.findFirst({ where: { isActive: true } });
  if (!activeSemester) {
    activeSemester = await prisma.academicSemester.findFirst({
      where: { registrationStart: { gte: new Date() } },
      orderBy: { registrationStart: 'asc' },
    });
  }

  const regState = getRegistrationState(activeSemester);
  const eligibility = canStudentAttemptRegistration(student);
  const semType = student.currentSemester;
  const semNumber = semType === 'FALL' ? 1 : 2;

  const programCourses = await prisma.programCourse.findMany({
    where: { programId: student.programId, year: student.currentYear, semester: semNumber },
    include: {
      course: {
        include: {
          instructor: { include: { user: { select: { name: true } } } },
          department: { select: { name: true, code: true } },
          sections: {
            where: activeSemester ? { semesterId: activeSemester.id } : {},
            include: {
              instructor: { include: { user: { select: { name: true } } } },
              _count: { select: { enrollments: true } },
            },
            orderBy: { name: 'asc' },
          },
        },
      },
    },
    orderBy: { course: { code: 'asc' } },
  });

  const existingEnrollments = await prisma.sectionEnrollment.findMany({
    where: { studentId: student.id, section: activeSemester ? { semesterId: activeSemester.id } : {} },
    select: { sectionId: true, section: { select: { courseId: true } } },
  });
  const enrolledCourseIds = new Set(existingEnrollments.map((e) => e.section.courseId));

  const courseIds = programCourses.map((pc) => pc.courseId);
  const [completedIds, missingPrerequisites, maxCredits, minCredits, requireFinancialClearance] =
    await Promise.all([
      getCompletedCourseIds(student.id),
      getMissingPrerequisites(student.id, courseIds),
      getNumberSetting('registration.maxCreditsPerSemester'),
      getNumberSetting('registration.minCreditsPerSemester'),
      getBooleanSetting('registration.requireFinancialClearance'),
    ]);

  const missingByCourse = new Map(missingPrerequisites.map((entry) => [entry.courseId, entry]));

  let outstandingBalance = 0;
  let financialHold = false;
  if (requireFinancialClearance && activeSemester) {
    const outstanding = await getOutstandingPriorBalance(student.id, activeSemester.id);
    outstandingBalance = outstanding.total;
    const grace = await getNumberSetting('registration.financialClearanceGraceAmount');
    financialHold = outstanding.total > grace;
  }

  const courses = programCourses.map((pc) => {
    const missing = missingByCourse.get(pc.courseId);
    return {
      programCourseId: pc.id,
      courseId: pc.course.id,
      code: pc.course.code,
      title: pc.course.title,
      description: pc.course.description,
      credits: pc.course.credits,
      isRequired: pc.isRequired,
      year: pc.year,
      semester: pc.semester,
      department: pc.course.department?.name,
      instructor:
        pc.course.instructor?.user?.name ||
        pc.course.sections?.[0]?.instructor?.user?.name ||
        'TBA',
      prerequisites: missing?.missing || [],
      prerequisiteMet: !missing,
      alreadyEnrolled: enrolledCourseIds.has(pc.course.id),
      alreadyCompleted: completedIds.has(pc.course.id),
      sections: pc.course.sections.map((s) => ({
        id: s.id,
        name: s.name,
        enrolledCount: s._count.enrollments,
        maxStudents: s.maxStudents,
        available: s._count.enrollments < s.maxStudents,
        instructor: s.instructor?.user?.name || 'TBA',
      })),
    };
  });

  const totalCredits = courses
    .filter((course) => !course.alreadyCompleted && !course.alreadyEnrolled)
    .reduce((sum, course) => sum + course.credits, 0);

  const windowOpen = regState.state === 'OPEN';
  const eligibilityWithFinance = financialHold
    ? {
        ok: false,
        reason: `Outstanding balance of ETB ${outstandingBalance.toFixed(2)} must be cleared before registering.`,
      }
    : eligibility;

  res.status(200).json({
    success: true,
    data: {
      student: {
        id: student.id,
        studentId: student.studentId,
        currentYear: student.currentYear,
        currentSemester: student.currentSemester,
        academicLevel: student.academicLevel,
        status: student.status,
        program: student.program,
        department: student.department,
      },
      semester: activeSemester,
      registration: regState,
      registrationEligibility: eligibilityWithFinance,
      registrationOpen: windowOpen && eligibilityWithFinance.ok,
      financialHold,
      outstandingBalance,
      policy: { maxCredits, minCredits, requireFinancialClearance },
      courses,
      totalCredits,
      semesterLabel: `Year ${student.currentYear} — Semester ${semNumber} (${semType})`,
    },
  });
});

/**
 * @desc    Get student's current registration draft
 * @route   GET /api/registration/my-draft
 * @access  Private (Student)
 */
const getMyDraft = asyncHandler(async (req, res) => {
  const userId = req.user.id;

  const student = await prisma.student.findUnique({
    where: { userId },
    select: { id: true },
  });

  if (!student) {
    return res.status(404).json({ success: false, message: 'Student not found' });
  }

  const activeSemester = await prisma.academicSemester.findFirst({
    where: { isActive: true },
  });

  if (!activeSemester) {
    return res.status(200).json({
      success: true,
      data: null,
      message: 'No active semester registration',
    });
  }

  const draft = await prisma.semesterRegistration.findUnique({
    where: {
      studentId_semesterId: {
        studentId: student.id,
        semesterId: activeSemester.id,
      },
    },
    include: {
      registrationCourse: {
        include: { course: true, section: true },
      },
      invoice: true,
      academicSemester: { select: { id: true, name: true, registrationStart: true, registrationEnd: true } },
    },
  });

  res.status(200).json({
    success: true,
    data: draft,
  });
});

/**
 * @desc    Save or update a registration draft
 * @route   POST /api/registration/draft
 * @access  Private (Student)
 */
const saveDraft = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const selections = req.body.selections || req.body.courseIds || [];

  const student = await prisma.student.findUnique({ where: { userId, }, select: { id: true } });
  if (!student) {
    return res.status(404).json({ success: false, message: 'Student profile not found' });
  }

  let validation;
  try {
    const semester = await getActiveSemester();
    validation = await validateRegistration({
      studentId: student.id,
      semesterId: semester.id,
      selections,
      enforceWindow: true,
      enforceCurriculum: true,
    });

    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        message: 'Registration draft does not satisfy academic policy.',
        errors: validation.errors,
        warnings: validation.warnings,
      });
    }

    const registration = await prisma.$transaction(async (tx) => {
      const existing = await tx.semesterRegistration.findUnique({
        where: { studentId_semesterId: { studentId: student.id, semesterId: semester.id } },
      });
      if (existing && existing.status !== 'DRAFT' && existing.status !== 'REJECTED') {
        throw new RegistrationError(`Cannot update registration with status: ${existing.status}`, 409);
      }

      const reg = await tx.semesterRegistration.upsert({
        where: { studentId_semesterId: { studentId: student.id, semesterId: semester.id } },
        update: {
          totalCredits: validation.totalCredits,
          status: 'DRAFT',
          rejectionReason: null,
          updatedAt: new Date(),
        },
        create: {
          id: crypto.randomUUID(),
          studentId: student.id,
          semesterId: semester.id,
          academicYear: semester.year.toString(),
          totalCredits: validation.totalCredits,
          status: 'DRAFT',
        },
      });

      await tx.registrationCourse.deleteMany({ where: { registrationId: reg.id } });
      await tx.registrationCourse.createMany({
        data: validation.courses.map((course) => ({
          id: crypto.randomUUID(),
          registrationId: reg.id,
          courseId: course.courseId,
          sectionId: course.sectionId,
          status: 'ENROLLED',
        })),
      });

      return reg;
    });

    return res.status(200).json({
      success: true,
      registration,
      warnings: validation.warnings,
      data: { registration, warnings: validation.warnings },
    });
  } catch (error) {
    return sendRegistrationError(res, error);
  }
});

/**
 * @desc    Upload payment proof and submit registration
 * @route   POST /api/registration/:id/receipt
 * @access  Private (Student)
 */
const uploadReceiptAndSubmit = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const userId = req.user.id;

  const registration = await prisma.semesterRegistration.findUnique({
    where: { id },
    include: { student: true },
  });

  if (!registration || registration.student.userId !== userId) {
    return res.status(404).json({ success: false, message: 'Registration not found' });
  }

  if (!req.file) {
    return res.status(400).json({ success: false, message: 'Please upload a receipt file' });
  }

  if (registration.status === 'APPROVED') {
    return res.status(409).json({ success: false, message: 'Registration is already approved.' });
  }

  const proofUrl = `/uploads/receipts/${req.file.filename}`;

  try {
    await prisma.$transaction(async (tx) => {
      let invoice = await tx.invoice.findFirst({
        where: {
          studentId: registration.studentId,
          semesterId: registration.semesterId,
        },
      });

      if (!invoice) {
        const feeStructure = await tx.feeStructure.findFirst({
          where: {
            programId: registration.student.programId,
            semesterId: registration.semesterId,
          },
        });

        if (!feeStructure) {
          throw new RegistrationError(
            'Fee structure not found for this program and semester. Contact the registrar.',
            400
          );
        }

        invoice = await tx.invoice.create({
          data: {
            invoiceNumber: `INV-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
            studentId: registration.studentId,
            semesterId: registration.semesterId,
            feeStructureId: feeStructure.id,
            totalAmount: feeStructure.totalFee,
            paidAmount: 0,
            dueAmount: feeStructure.totalFee,
            dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
            status: 'PENDING',
          },
        });
      }

      const reference = `PROOF-${crypto.randomUUID()}`;

      const payment = await tx.payment.create({
        data: {
          id: crypto.randomUUID(),
          studentId: registration.studentId,
          invoiceId: invoice.id,
          amount: invoice.totalAmount,
          reference,
          referenceNumber: reference,
          status: 'PENDING',
          proofUrl,
          notes: 'Registration payment proof',
        },
      });

      await registerDocument({
        storagePath: proofUrl,
        category: DOCUMENT_CATEGORIES.REGISTRATION_RECEIPT,
        ownerUserId: userId,
        studentId: registration.studentId,
        entityType: 'Payment',
        entityId: payment.id,
        uploadedBy: userId,
        mimeType: req.file.mimetype,
        sizeBytes: req.file.size,
      }, tx);

      await tx.semesterRegistration.update({
        where: { id },
        data: {
          status: 'SUBMITTED',
          invoiceId: invoice.id,
        },
      });

      await tx.auditLog.create({
        data: {
          userId,
          action: 'SUBMIT_REGISTRATION',
          resource: 'SemesterRegistration',
          details: { registrationId: id, proofUrl, invoiceId: invoice.id },
        },
      });
    });
  } catch (error) {
    return sendRegistrationError(res, error);
  }

  const reviewers = await prisma.user.findMany({
    where: { role: { in: ['ADMIN', 'REGISTRAR'] } },
    select: { id: true },
  });
  await Promise.all(
    reviewers.map((reviewer) =>
      sendNotification(
        reviewer.id,
        'Registration Payment Proof Submitted',
        `${registration.student.studentId} submitted a registration payment proof.`,
        'INFO'
      )
    )
  );

  return res.status(200).json({
    success: true,
    message: 'Registration submitted for approval',
  });
});

/**
 * @desc    Confirm registration — submit the student's selected courses
 * @route   POST /api/registration/confirm
 * @access  Private (Student)
 */
const confirmRegistration = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const selections = req.body?.selections || req.body?.courseIds || [];

  const student = await prisma.student.findUnique({
    where: { userId },
    include: {
      program: { select: { id: true, name: true } },
    },
  });
  if (!student) return res.status(404).json({ success: false, message: 'Student not found' });

  try {
    const semester = await getActiveSemester();

    // Backwards compatibility: when the client sends no selection, fall back to
    // the curriculum courses that still have capacity.
    const effectiveSelections =
      selections.length > 0
        ? selections
        : await resolveCurriculumSelections(student, semester);

    if (effectiveSelections.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No registrable courses found for your current year and semester.',
      });
    }

    const result = await submitRegistration(student.id, effectiveSelections);

    return res.status(200).json({
      success: true,
      message: `Registration submitted: ${result.courses.length} courses, ${result.courses.reduce(
        (sum, course) => sum + Number(course.credits || 0),
        0
      )} credits. Awaiting registrar approval.`,
      warnings: result.warnings,
      data: result,
    });
  } catch (error) {
    return sendRegistrationError(res, error);
  }
});

/**
 * @desc    Send registration notifications to all students (registrar action)
 * @route   POST /api/registration/notify
 * @access  Private (Registrar, Admin)
 */
const sendRegistrationNotifications = asyncHandler(async (req, res) => {
  const { type } = req.body;

  const activeSemester = await prisma.academicSemester.findFirst({ where: { isActive: true } });
  if (!activeSemester) {
    return res.status(400).json({ success: false, message: 'No active semester' });
  }

  const students = await prisma.user.findMany({ where: { role: 'STUDENT' }, select: { id: true } });

  const messages = {
    OPEN: {
      title: 'Registration Now Open',
      msg: `Registration for ${activeSemester.name} is now open. Log in to register for your courses.`,
      notifType: 'SUCCESS',
    },
    CLOSING_SOON: {
      title: 'Registration Closing Soon',
      msg: `Registration for ${activeSemester.name} closes in 2 days. Complete your registration now.`,
      notifType: 'WARNING',
    },
    UPCOMING: {
      title: 'Registration Opening Soon',
      msg: `Registration for ${activeSemester.name} opens in 7 days. Prepare your course selections.`,
      notifType: 'INFO',
    },
  };

  const m = messages[type];
  if (!m) return res.status(400).json({ success: false, message: 'Invalid notification type' });

  await Promise.all(students.map((s) => sendNotification(s.id, m.title, m.msg, m.notifType)));

  res.status(200).json({
    success: true,
    message: `Sent ${type} notification to ${students.length} students`,
  });
});

module.exports = {
  getAvailableCourses,
  getMyDraft,
  saveDraft,
  uploadReceiptAndSubmit,
  confirmRegistration,
  sendRegistrationNotifications,
};
