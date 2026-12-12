/**
 * Course registration service.
 *
 * Every write path (student submission and registrar approval) funnels through
 * validateRegistration so that registration windows, lifecycle status,
 * prerequisites, credit limits, section capacity, and financial clearance are
 * enforced consistently. Approval is transactional and idempotent.
 */

const crypto = require('crypto');
const prisma = require('./prisma');
const { getRegistrationState, canStudentAttemptRegistration } = require('../utils/registrationWindow');
const {
  getNumberSetting,
  getBooleanSetting,
} = require('./settings.service');
const {
  getMissingPrerequisites,
  getCompletedCourseIds,
} = require('./prerequisite.service');
const { sendNotification } = require('./notification.service');
const logAction = require('../utils/audit');

class RegistrationError extends Error {
  constructor(message, statusCode = 400, details = null) {
    super(message);
    this.name = 'RegistrationError';
    this.statusCode = statusCode;
    this.status = statusCode;
    this.details = details;
  }
}

const PAID_INVOICE_STATUSES = ['PAID', 'SUCCESS', 'SUCCESSFUL'];

function currentSemesterNumber(semesterType) {
  return semesterType === 'FALL' ? 1 : 2;
}

function normalizeSelections(selections = []) {
  const seen = new Set();
  const normalized = [];
  for (const item of selections) {
    const courseId = typeof item === 'string' ? item : item?.courseId;
    if (!courseId || seen.has(courseId)) continue;
    seen.add(courseId);
    normalized.push({
      courseId,
      sectionId: typeof item === 'string' ? null : (item.sectionId || null),
    });
  }
  return normalized;
}

async function getActiveSemester(client = prisma) {
  const semester = await client.academicSemester.findFirst({ where: { isActive: true } });
  if (!semester) {
    throw new RegistrationError('No active semester is configured.', 400);
  }
  return semester;
}

async function getOutstandingPriorBalance(studentId, currentSemesterId, client = prisma) {
  const invoices = await client.invoice.findMany({
    where: {
      studentId,
      dueAmount: { gt: 0 },
      status: { notIn: PAID_INVOICE_STATUSES },
      OR: [
        { semesterId: { not: currentSemesterId } },
        { status: 'OVERDUE' },
      ],
    },
    select: {
      id: true,
      invoiceNumber: true,
      semesterId: true,
      dueAmount: true,
      status: true,
    },
    orderBy: { generatedAt: 'asc' },
  });

  const total = invoices.reduce((sum, invoice) => sum + Number(invoice.dueAmount || 0), 0);
  return { total, invoices };
}

/**
 * Load the curriculum courses for the student's current year and semester.
 */
async function getCurriculumCourses(student, semester, client = prisma) {
  const semesterNumber = currentSemesterNumber(student.currentSemester);
  return client.programCourse.findMany({
    where: {
      programId: student.programId,
      year: student.currentYear,
      semester: semesterNumber,
    },
    include: {
      course: {
        include: {
          sections: {
            where: { semesterId: semester.id },
            include: { _count: { select: { enrollments: true } } },
            orderBy: { name: 'asc' },
          },
        },
      },
    },
    orderBy: { course: { code: 'asc' } },
  });
}

function pickAvailableSection(sections = []) {
  return sections.find((section) => {
    const count = section._count?.enrollments ?? 0;
    return count < section.maxStudents;
  }) || null;
}

/**
 * Build a registrable selection list from the curriculum, skipping completed
 * courses and choosing the first section with capacity.
 */
async function resolveCurriculumSelections(student, semester, client = prisma) {
  const [programCourses, completedIds] = await Promise.all([
    getCurriculumCourses(student, semester, client),
    getCompletedCourseIds(student.id, client),
  ]);

  return programCourses
    .filter((pc) => !completedIds.has(pc.courseId))
    .map((pc) => ({
      courseId: pc.courseId,
      sectionId: pickAvailableSection(pc.course.sections)?.id || null,
    }));
}

/**
 * Validate a registration selection. Returns
 * { valid, errors, warnings, student, semester, courses, totalCredits, registrationState }.
 * Never writes.
 */
async function validateRegistration({
  studentId,
  semesterId,
  selections,
  client = prisma,
  enforceWindow = true,
  enforceCurriculum = true,
  ignoreExistingEnrollments = false,
}) {
  const student = await client.student.findUnique({
    where: { id: studentId },
    include: {
      program: { select: { id: true, name: true, totalCredits: true } },
    },
  });
  if (!student) throw new RegistrationError('Student not found.', 404);

  const eligibility = canStudentAttemptRegistration(student);
  if (!eligibility.ok) {
    throw new RegistrationError(eligibility.reason, 403);
  }

  const semester = semesterId
    ? await client.academicSemester.findUnique({ where: { id: semesterId } })
    : await getActiveSemester(client);
  if (!semester) throw new RegistrationError('Semester not found.', 404);

  const registrationState = getRegistrationState(semester);
  if (enforceWindow && registrationState.state !== 'OPEN') {
    const canCheckLate = registrationState.state === 'CLOSED'
      && client?.lateRegistrationRequest?.findFirst;
    const approvedLate = canCheckLate
      ? await client.lateRegistrationRequest.findFirst({
          where: { studentId, semesterId: semester.id, status: 'APPROVED' },
          select: { id: true },
        })
      : null;
    if (!approvedLate) {
      throw new RegistrationError(registrationState.message, 403, {
        registration: registrationState,
      });
    }
  }

  const normalized = normalizeSelections(selections);
  if (normalized.length === 0) {
    throw new RegistrationError('Select at least one course to register.', 400);
  }

  const errors = [];
  const warnings = [];
  const courseIds = normalized.map((item) => item.courseId);

  const [courses, curriculum, maxCredits, minCredits, requireFinancialClearance, graceAmount] =
    await Promise.all([
      client.course.findMany({
        where: { id: { in: courseIds } },
        include: {
          sections: {
            where: { semesterId: semester.id },
            include: { _count: { select: { enrollments: true } } },
            orderBy: { name: 'asc' },
          },
        },
      }),
      enforceCurriculum
        ? client.programCourse.findMany({
            where: {
              programId: student.programId,
              year: student.currentYear,
              semester: currentSemesterNumber(student.currentSemester),
              courseId: { in: courseIds },
            },
            select: { courseId: true },
          })
        : Promise.resolve([]),
      getNumberSetting('registration.maxCreditsPerSemester'),
      getNumberSetting('registration.minCreditsPerSemester'),
      getBooleanSetting('registration.requireFinancialClearance'),
      getNumberSetting('registration.financialClearanceGraceAmount'),
    ]);

  const courseById = new Map(courses.map((course) => [course.id, course]));
  const curriculumIds = new Set(curriculum.map((row) => row.courseId));

  // Already completed courses cannot be repeated for credit.
  const completedIds = await getCompletedCourseIds(student.id, client);

  // Existing section enrollments in this semester (for duplicate detection).
  const existingEnrollments = await client.sectionEnrollment.findMany({
    where: { studentId, section: { semesterId: semester.id } },
    select: { sectionId: true, section: { select: { courseId: true } } },
  });
  const enrolledCourseIds = new Set(existingEnrollments.map((row) => row.section.courseId));

  const resolvedCourses = [];

  for (const selection of normalized) {
    const course = courseById.get(selection.courseId);
    if (!course) {
      errors.push({ code: 'COURSE_NOT_FOUND', message: 'A selected course no longer exists.' });
      continue;
    }

    if (enforceCurriculum && !curriculumIds.has(course.id)) {
      errors.push({
        code: 'NOT_IN_CURRICULUM',
        courseId: course.id,
        message: `${course.code} is not part of your curriculum for this year and semester.`,
      });
      continue;
    }

    if (completedIds.has(course.id)) {
      errors.push({
        code: 'ALREADY_COMPLETED',
        courseId: course.id,
        message: `${course.code} has already been completed.`,
      });
      continue;
    }

    if (!ignoreExistingEnrollments && enrolledCourseIds.has(course.id)) {
      errors.push({
        code: 'ALREADY_ENROLLED',
        courseId: course.id,
        message: `You are already enrolled in ${course.code} for this semester.`,
      });
      continue;
    }

    let section = null;
    if (selection.sectionId) {
      section = course.sections.find((candidate) => candidate.id === selection.sectionId) || null;
      if (!section) {
        errors.push({
          code: 'INVALID_SECTION',
          courseId: course.id,
          message: `The selected section for ${course.code} is not available this semester.`,
        });
        continue;
      }
      const enrolledCount = section._count?.enrollments ?? 0;
      if (enrolledCount >= section.maxStudents) {
        errors.push({
          code: 'SECTION_FULL',
          courseId: course.id,
          sectionId: section.id,
          message: `Section ${section.name} for ${course.code} is full (${enrolledCount}/${section.maxStudents}).`,
        });
        continue;
      }
    } else {
      section = pickAvailableSection(course.sections);
      if (!section) {
        warnings.push({
          code: 'NO_SECTION',
          courseId: course.id,
          message: `${course.code} has no section with available capacity; the registrar will assign one.`,
        });
      }
    }

    resolvedCourses.push({
      courseId: course.id,
      courseCode: course.code,
      courseTitle: course.title,
      credits: course.credits,
      sectionId: section?.id || null,
      sectionName: section?.name || null,
    });
  }

  // Prerequisites are checked for every requested course so the student sees
  // all blockers at once rather than one at a time.
  const missingPrerequisites = await getMissingPrerequisites(student.id, courseIds, client);
  for (const entry of missingPrerequisites) {
    errors.push({
      code: 'MISSING_PREREQUISITE',
      courseId: entry.courseId,
      message: `${entry.courseCode} requires ${entry.missing.map((m) => m.code).join(', ')} first.`,
      missing: entry.missing,
    });
  }

  const totalCredits = resolvedCourses.reduce((sum, course) => sum + Number(course.credits || 0), 0);

  if (totalCredits > maxCredits) {
    errors.push({
      code: 'CREDIT_LIMIT',
      message: `Selected credits (${totalCredits}) exceed the ${maxCredits}-credit semester limit.`,
    });
  }
  if (totalCredits > 0 && totalCredits < minCredits) {
    warnings.push({
      code: 'BELOW_FULL_TIME',
      message: `Selected credits (${totalCredits}) are below the full-time load of ${minCredits}.`,
    });
  }

  if (requireFinancialClearance) {
    const { total, invoices } = await getOutstandingPriorBalance(student.id, semester.id, client);
    if (total > graceAmount) {
      errors.push({
        code: 'FINANCIAL_HOLD',
        message: `Outstanding balance of ETB ${total.toFixed(2)} must be cleared before registering.`,
        invoices: invoices.map((invoice) => ({
          invoiceNumber: invoice.invoiceNumber,
          dueAmount: invoice.dueAmount,
          status: invoice.status,
        })),
      });
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    student,
    semester,
    courses: resolvedCourses,
    totalCredits,
    registrationState,
    limits: { maxCredits, minCredits },
  };
}

/**
 * Submit (or revise) a student's registration. The student chooses courses and
 * sections; the registrar still has to approve before enrollment is created.
 */
async function submitRegistration(studentId, selections) {
  const semester = await getActiveSemester();
  const validation = await validateRegistration({
    studentId,
    semesterId: semester.id,
    selections,
    enforceWindow: true,
    enforceCurriculum: true,
  });

  if (!validation.valid) {
    throw new RegistrationError('Registration could not be submitted.', 400, {
      errors: validation.errors,
      warnings: validation.warnings,
    });
  }

  const result = await prisma.$transaction(async (tx) => {
    const existing = await tx.semesterRegistration.findUnique({
      where: { studentId_semesterId: { studentId, semesterId: semester.id } },
    });
    if (existing?.status === 'APPROVED') {
      throw new RegistrationError('Registration has already been approved.', 409);
    }

    const registration = await tx.semesterRegistration.upsert({
      where: { studentId_semesterId: { studentId, semesterId: semester.id } },
      update: {
        status: 'SUBMITTED',
        totalCredits: validation.totalCredits,
        rejectionReason: null,
        updatedAt: new Date(),
      },
      create: {
        id: crypto.randomUUID(),
        studentId,
        semesterId: semester.id,
        academicYear: semester.year.toString(),
        totalCredits: validation.totalCredits,
        status: 'SUBMITTED',
      },
    });

    await tx.registrationCourse.deleteMany({ where: { registrationId: registration.id } });
    await tx.registrationCourse.createMany({
      data: validation.courses.map((course) => ({
        id: crypto.randomUUID(),
        registrationId: registration.id,
        courseId: course.courseId,
        sectionId: course.sectionId,
        status: 'ENROLLED',
      })),
    });

    await tx.student.update({
      where: { id: studentId },
      data: {
        currentSemesterId: semester.id,
        currentSemester: semester.type,
        registrationStatus: 'SUBMITTED',
      },
    });

    return { registration, alreadySubmitted: existing?.status === 'SUBMITTED' };
  });

  const reviewers = await prisma.user.findMany({
    where: { role: { in: ['ADMIN', 'REGISTRAR'] } },
    select: { id: true },
  });
  await Promise.all(
    reviewers.map((reviewer) =>
      sendNotification(
        reviewer.id,
        'Registration Submitted',
        `${validation.student.studentId} submitted ${validation.totalCredits} credits for ${semester.name}.`,
        'INFO',
        { link: '/registrar/approvals' },
      )
    )
  );

  await logAction(validation.student.userId, 'SUBMIT_REGISTRATION', 'SemesterRegistration', {
    registrationId: result.registration.id,
    semesterId: semester.id,
    totalCredits: validation.totalCredits,
    courses: validation.courses.map((course) => course.courseCode),
  });

  return {
    ...result,
    warnings: validation.warnings,
    courses: validation.courses,
    semester,
  };
}

/**
 * Approve a submitted registration. Creates SectionEnrollment and legacy
 * Enrollment rows exactly once. Repeated calls return the already-approved
 * state without duplicating enrollment records.
 */
async function approveRegistration(registrationId, registrarId, options = {}) {
  const outcome = await prisma.$transaction(async (tx) => {
    const registration = await tx.semesterRegistration.findUnique({
      where: { id: registrationId },
      include: {
        student: {
          include: {
            user: { select: { id: true, name: true } },
            program: { select: { id: true, name: true } },
          },
        },
        academicSemester: true,
        registrationCourse: {
          include: { course: true, section: true },
        },
      },
    });

    if (!registration) throw new RegistrationError('Registration not found.', 404);
    if (registration.status === 'APPROVED') {
      return { registration, alreadyApproved: true, enrolledCount: 0, totalCredits: registration.totalCredits };
    }
    if (registration.status !== 'SUBMITTED') {
      throw new RegistrationError(
        `Only submitted registrations can be approved (current status: ${registration.status}).`,
        409
      );
    }

    let selections = registration.registrationCourse.map((row) => ({
      courseId: row.courseId,
      sectionId: row.sectionId,
    }));

    if (selections.length === 0) {
      selections = await resolveCurriculumSelections(
        registration.student,
        registration.academicSemester,
        tx
      );
      if (selections.length === 0) {
        throw new RegistrationError(
          'No courses are selected and the curriculum has no registrable courses.',
          400
        );
      }
    }

    const validation = await validateRegistration({
      studentId: registration.studentId,
      semesterId: registration.semesterId,
      selections,
      client: tx,
      enforceWindow: false,
      enforceCurriculum: false,
      ignoreExistingEnrollments: true,
    });

    if (!validation.valid) {
      throw new RegistrationError('Registration does not satisfy academic policy.', 400, {
        errors: validation.errors,
      });
    }

    let enrolledCount = 0;
    const approvedSelections = [];

    for (const course of validation.courses) {
      let sectionId = course.sectionId;

      // Re-check capacity at approval time (registration may have waited).
      if (sectionId) {
        const section = await tx.section.findUnique({
          where: { id: sectionId },
          include: { _count: { select: { enrollments: true } } },
        });
        if (!section) {
          throw new RegistrationError(`Section for ${course.courseCode} no longer exists.`, 409);
        }
        if ((section._count?.enrollments ?? 0) >= section.maxStudents) {
          throw new RegistrationError(`Section ${section.name} for ${course.courseCode} is now full.`, 409);
        }
      } else {
        const candidates = await tx.section.findMany({
          where: { courseId: course.courseId, semesterId: registration.semesterId },
          include: { _count: { select: { enrollments: true } } },
          orderBy: { name: 'asc' },
        });
        const available = pickAvailableSection(candidates);
        sectionId = available?.id || null;
      }

      if (sectionId) {
        const existing = await tx.sectionEnrollment.findUnique({
          where: {
            studentId_sectionId: {
              studentId: registration.studentId,
              sectionId,
            },
          },
        });
        if (!existing) {
          await tx.sectionEnrollment.create({
            data: {
              id: crypto.randomUUID(),
              studentId: registration.studentId,
              sectionId,
              status: 'ENROLLED',
            },
          });
          enrolledCount += 1;
        }
      }

      const legacy = await tx.enrollment.findUnique({
        where: {
          studentId_courseId_semesterId: {
            studentId: registration.studentId,
            courseId: course.courseId,
            semesterId: registration.semesterId,
          },
        },
      });
      if (!legacy) {
        await tx.enrollment.create({
          data: {
            id: crypto.randomUUID(),
            studentId: registration.studentId,
            courseId: course.courseId,
            semesterId: registration.semesterId,
            status: 'ENROLLED',
          },
        });
        await tx.course.update({
          where: { id: course.courseId },
          data: { currentEnrollment: { increment: 1 } },
        });
      }

      approvedSelections.push({
        courseId: course.courseId,
        courseCode: course.courseCode,
        sectionId,
        credits: course.credits,
      });
    }

    // Persist the final course/section selection.
    await tx.registrationCourse.deleteMany({ where: { registrationId } });
    await tx.registrationCourse.createMany({
      data: approvedSelections.map((course) => ({
        id: crypto.randomUUID(),
        registrationId,
        courseId: course.courseId,
        sectionId: course.sectionId,
        status: 'ENROLLED',
      })),
    });

    const updated = await tx.semesterRegistration.update({
      where: { id: registrationId },
      data: {
        status: 'APPROVED',
        approvedBy: registrarId,
        approvedAt: new Date(),
        rejectionReason: null,
        totalCredits: validation.totalCredits,
      },
      include: {
        student: { include: { user: { select: { id: true, name: true } } } },
        academicSemester: { select: { id: true, name: true } },
      },
    });

    await tx.student.update({
      where: { id: registration.studentId },
      data: {
        currentSemesterId: registration.semesterId,
        currentSemester: registration.academicSemester.type,
        registrationStatus: 'APPROVED',
      },
    });

    await tx.auditLog.create({
      data: {
        userId: registrarId,
        action: 'APPROVE_REGISTRATION',
        resource: 'SemesterRegistration',
        details: {
          registrationId,
          studentId: registration.studentId,
          courseCount: approvedSelections.length,
          totalCredits: validation.totalCredits,
        },
      },
    });

    return {
      registration: updated,
      alreadyApproved: false,
      enrolledCount,
      totalCredits: validation.totalCredits,
      courseCount: approvedSelections.length,
    };
  });

  if (!outcome.alreadyApproved) {
    await sendNotification(
      outcome.registration.student.user.id,
      'Registration Approved',
      `Your registration for ${outcome.registration.academicSemester.name} has been approved. ${outcome.courseCount} courses (${outcome.totalCredits} credits) were enrolled.`,
      'SUCCESS',
      { link: '/registration' },
    );
    await logAction(registrarId, 'APPROVE_REGISTRATION', 'SemesterRegistration', {
      registrationId,
      studentId: outcome.registration.studentId,
    });
  }

  return outcome;
}

async function rejectRegistration(registrationId, rejectionReason, registrarId) {
  const registration = await prisma.semesterRegistration.findUnique({
    where: { id: registrationId },
    include: {
      student: { include: { user: { select: { id: true } } } },
      academicSemester: { select: { name: true } },
    },
  });

  if (!registration) throw new RegistrationError('Registration not found.', 404);
  if (registration.status === 'APPROVED') {
    throw new RegistrationError('Approved registrations cannot be rejected.', 409);
  }

  const updated = await prisma.semesterRegistration.update({
    where: { id: registrationId },
    data: {
      status: 'REJECTED',
      rejectionReason: rejectionReason || 'Not specified',
    },
  });

  await sendNotification(
    registration.student.user.id,
    'Registration Rejected',
    `Your registration for ${registration.academicSemester.name} was rejected. Reason: ${rejectionReason || 'Not specified'}`,
    'ERROR',
    { link: '/registration' },
  );

  await logAction(registrarId, 'REJECT_REGISTRATION', 'SemesterRegistration', {
    registrationId,
    studentId: registration.studentId,
    reason: rejectionReason || null,
  });

  return updated;
}

module.exports = {
  RegistrationError,
  getActiveSemester,
  getCurriculumCourses,
  resolveCurriculumSelections,
  validateRegistration,
  submitRegistration,
  approveRegistration,
  rejectRegistration,
  getOutstandingPriorBalance,
  normalizeSelections,
  pickAvailableSection,
};
