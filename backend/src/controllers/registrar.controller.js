const prisma = require('../services/prisma');
const { sendNotification, sendEmailNotification } = require('../services/notification.service');
const logAction = require('../utils/audit');
const crypto = require('crypto');
const { hashPassword } = require('../utils/hash');
const { getGeneralStudiesDepartment } = require('./adminAcademic.controller');
const { progressStudent, graduateStudent, checkGraduationEligibility, bulkProgressStudents } = require('../services/lifecycle.service');
const { getRegistrationState } = require('../utils/registrationWindow');
const {
  approveRegistration,
  rejectRegistration,
  RegistrationError,
} = require('../services/registration.service');
const {
  DOCUMENT_CATEGORIES,
  registerDocument,
} = require('../services/documentAsset.service');
const {
  recordManualPayment,
  reviewPayment,
  reversePayment,
} = require('../services/paymentSettlement.service');

const sendPaymentError = (res, error, fallback) => {
  const status = error?.statusCode || (error?.code === 'P2002' ? 409 : 500);
  if (status >= 500) console.error(fallback, error?.message || error);
  return res.status(status).json({
    success: false,
    code: error?.code || null,
    message: status >= 500 ? fallback : error.message,
  });
};

const normalizeNamePart = (value = '') =>
  value.toLowerCase().replace(/\s+/g, '').replace(/[^a-z]/g, '');

const generateInstitutionalEmail = async (firstName, fatherName, client = prisma) => {
  const first = normalizeNamePart(firstName) || 'student';
  const father = normalizeNamePart(fatherName) || 'student';
  const base = `${first}.${father}`;
  let institutionalEmail = `${base}@ngu.edu.et`;
  let suffix = 1;

  while (await client.user.findUnique({ where: { institutionalEmail } })) {
    institutionalEmail = `${base}${suffix}@ngu.edu.et`;
    suffix += 1;
  }

  return institutionalEmail;
};

const generateTemporaryPassword = () => {
  // Keep a balanced mix to avoid weak auto-generated credentials.
  return `${crypto.randomBytes(4).toString('hex')}A1!`;
};

const generateStudentId = async (dbClient, departmentCode = 'GEN') => {
  const yearSuffix = new Date().getFullYear().toString().slice(-2);
  const code = String(departmentCode).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'GEN';
  const prefix = `${code}-${yearSuffix}-`;
  const currentYearCount = await dbClient.student.count({
    where: {
      studentId: { startsWith: prefix },
    },
  });

  return `${prefix}${String(currentYearCount + 1).padStart(4, '0')}`;
};

// ========== SEMESTER MANAGEMENT ==========

/**
 * @desc    Open registration for a semester
 * @route   POST /api/registrar/semesters/:id/open-registration
 * @access  Private (Registrar, Admin)
 */
const openSemesterRegistration = async (req, res) => {
  try {
    const { id } = req.params;

    // Deactivate other semesters
    await prisma.academicSemester.updateMany({
      where: { isActive: true },
      data: { isActive: false },
    });

    // Activate this semester
    const semester = await prisma.academicSemester.update({
      where: { id },
      data: { isActive: true },
    });

    res.status(200).json({
      success: true,
      message: `Registration opened for ${semester.name}`,
      data: semester,
    });
  } catch (error) {
    console.error('Open registration error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while opening registration',
    });
  }
};

// ========== FEE MANAGEMENT ==========

/**
 * @desc    Create fee structure for a program/semester
 * @route   POST /api/registrar/fee-structures
 * @access  Private (Registrar, Admin)
 */
const createFeeStructure = async (req, res) => {
  try {
    const {
      programId,
      semesterId,
      tuitionFee,
      registrationFee,
      libraryFee,
      labFee,
      activityFee,
      otherFees,
      academicYear,
    } = req.body;

    const totalFee = tuitionFee + (registrationFee || 500) + 
                     (libraryFee || 200) + (labFee || 300) + 
                     (activityFee || 150) + (otherFees || 0);

    const crypto = require('crypto');
    const feeStructure = await prisma.feeStructure.create({
      data: {
        id: crypto.randomUUID(),
        programId,
        semesterId,
        tuitionFee,
        registrationFee: registrationFee || 500,
        libraryFee: libraryFee || 200,
        labFee: labFee || 300,
        activityFee: activityFee || 150,
        otherFees: otherFees || 0,
        totalFee,
        academicYear,
        updatedAt: new Date(),
      },
      include: {
        program: { select: { name: true, code: true } },
        academicSemester: { select: { name: true } },
      },
    });

    res.status(201).json({
      success: true,
      data: feeStructure,
    });
  } catch (error) {
    console.error('Create fee structure error:', error);
    
    if (error.code === 'P2002') {
      return res.status(400).json({
        success: false,
        message: 'Fee structure already exists for this program and semester',
      });
    }

    res.status(500).json({
      success: false,
      message: 'Server error while creating fee structure',
    });
  }
};

/**
 * @desc    Generate invoice for student registration
 * @route   POST /api/registrar/invoices/generate
 * @access  Private (Registrar, Admin)
 */
const generateInvoice = async (req, res) => {
  try {
    const { studentId, semesterId } = req.body;

    // Get student and program info
    const student = await prisma.student.findUnique({
      where: { id: studentId },
      include: { program: true },
    });

    if (!student) {
      return res.status(404).json({
        success: false,
        message: 'Student not found',
      });
    }

    // Get fee structure
    const feeStructure = await prisma.feeStructure.findFirst({
      where: {
        programId: student.programId,
        semesterId,
      },
    });

    if (!feeStructure) {
      return res.status(404).json({
        success: false,
        message: 'Fee structure not found for this program and semester',
      });
    }

    // Generate invoice number
    const invoiceNumber = `INV-${student.studentId}-${Date.now().toString().slice(-6)}`;

    // Create invoice
    const crypto = require('crypto');
    const invoice = await prisma.invoice.create({
      data: {
        id: crypto.randomUUID(),
        invoiceNumber,
        studentId,
        semesterId,
        feeStructureId: feeStructure.id,
        totalAmount: feeStructure.totalFee,
        paidAmount: 0,
        dueAmount: feeStructure.totalFee,
        dueDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        updatedAt: new Date(),
      },
      include: {
        student: {
          include: {
            user: { select: { name: true } },
          },
        },
        academicSemester: true,
        feeStructure: true,
      },
    });

    await sendNotification(
      student.userId,
      'Invoice Generated',
      `Invoice ${invoice.invoiceNumber} for ETB ${invoice.totalAmount} has been issued. Due date: ${new Date(invoice.dueDate).toISOString().slice(0, 10)}.`,
      'INFO',
      { link: '/payment' },
    );

    res.status(201).json({
      success: true,
      data: invoice,
    });
  } catch (error) {
    console.error('Generate invoice error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while generating invoice',
    });
  }
};

/**
 * @desc    Record payment
 * @route   POST /api/registrar/payments
 * @access  Private (Registrar, Admin)
 */
const recordPayment = async (req, res) => {
  try {
    const { invoiceId, amount, paymentMethod, transactionRef, notes } = req.body;

    const result = await recordManualPayment({
      invoiceId,
      amount,
      paymentMethod,
      transactionRef,
      notes,
      actor: req.user,
      ipAddress: req.ip,
    });

    res.status(201).json({
      success: true,
      data: result.payment,
      receiptNumber: result.payment.receiptNumber,
      invoice: {
        id: result.invoice.id,
        invoiceNumber: result.invoice.invoiceNumber,
        paidAmount: result.invoice.paidAmount,
        dueAmount: result.invoice.dueAmount,
        status: result.invoice.status,
      },
    });
  } catch (error) {
    console.error('Record payment error:', error.message);
    return sendPaymentError(res, error, 'Server error while recording payment');
  }
};

/**
 * @desc    Verify or reject student payment evidence
 * @route   PUT /api/registrar/payments/:id/verify
 * @access  Private (Registrar finance / Admin)
 */
const verifyPaymentProof = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, decision, notes, reason } = req.body;
    const rawDecision = String(decision || status || '').toUpperCase();
    const normalizedDecision = ['APPROVED', 'VERIFIED', 'SUCCESS', 'SUCCESSFUL'].includes(
      rawDecision
    )
      ? 'VERIFIED'
      : ['REJECTED', 'REJECT', 'FAILED'].includes(rawDecision)
        ? 'REJECTED'
        : null;

    if (!normalizedDecision) {
      return res.status(400).json({
        success: false,
        message: 'decision must be VERIFIED or REJECTED',
      });
    }

    const result = await reviewPayment({
      paymentId: id,
      decision: normalizedDecision,
      notes: notes ?? reason,
      actor: req.user,
      ipAddress: req.ip,
    });

    res.status(200).json({
      success: true,
      message:
        normalizedDecision === 'VERIFIED'
          ? 'Payment verified successfully'
          : 'Payment rejected successfully',
      data: {
        payment: result.payment,
        invoice: result.invoice,
      },
    });
  } catch (error) {
    console.error('Verify payment proof error:', error);
    return sendPaymentError(res, error, 'Server error while verifying payment proof');
  }
};

/**
 * @desc    Reverse a previously verified payment (auditable, no deletion)
 * @route   POST /api/registrar/payments/:id/reverse
 * @access  Private (Registrar finance / Admin)
 */
const reversePaymentProof = async (req, res) => {
  try {
    const { id } = req.params;
    const result = await reversePayment({
      paymentId: id,
      reason: req.body?.reason ?? req.body?.notes,
      actor: req.user,
      ipAddress: req.ip,
    });

    res.status(200).json({
      success: true,
      message: 'Payment reversed and invoice balance restored',
      data: {
        payment: result.payment,
        invoice: result.invoice,
      },
    });
  } catch (error) {
    console.error('Reverse payment error:', error);
    return sendPaymentError(res, error, 'Server error while reversing payment');
  }
};

// ========== STUDENT REGISTRATION MANAGEMENT ==========

/**
 * @desc    Get pending registrations for approval
 * @route   GET /api/registrar/registrations/pending
 * @access  Private (Registrar, Admin)
 */
const getPendingRegistrations = async (req, res) => {
  try {
    const registrations = await prisma.semesterRegistration.findMany({
      where: { status: 'SUBMITTED' },
      include: {
        student: {
          include: {
            user: { select: { name: true, institutionalEmail: true } },
            program: { select: { name: true, code: true } },
          },
        },
        academicSemester: { select: { name: true } },
        registrationCourse: {
          include: {
            course: { select: { code: true, title: true, credits: true } },
          },
        },
        invoice: { select: { status: true, paidAmount: true, totalAmount: true } },
      },
      orderBy: { registrationDate: 'asc' },
    });

    res.status(200).json({
      success: true,
      count: registrations.length,
      data: registrations,
    });
  } catch (error) {
    console.error('Get pending registrations error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching pending registrations',
    });
  }
};

/**
 * @desc    Approve or reject registration
 * @route   PUT /api/registrar/registrations/:id/status
 * @access  Private (Registrar, Admin)
 */
const updateRegistrationStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, rejectionReason } = req.body;

    if (status === 'APPROVED') {
      const result = await approveRegistration(id, req.user.id);
      return res.status(200).json({
        success: true,
        message: result.alreadyApproved ? 'Registration was already approved' : 'Registration approved',
        data: result,
      });
    }

    if (status === 'REJECTED') {
      const registration = await rejectRegistration(id, rejectionReason, req.user.id);
      return res.status(200).json({ success: true, data: registration });
    }

    if (!['DRAFT', 'SUBMITTED', 'WAITLISTED'].includes(status)) {
      return res.status(400).json({ success: false, message: `Unsupported registration status: ${status}` });
    }

    const registration = await prisma.semesterRegistration.update({
      where: { id },
      data: { status, rejectionReason: status === 'REJECTED' ? rejectionReason : null },
      include: {
        student: { include: { user: { select: { name: true } } } },
        registrationCourse: true,
        academicSemester: { select: { name: true } },
      },
    });

    await logAction(req.user.id, `${status}_REGISTRATION`, 'SemesterRegistration', {
      registrationId: id,
      studentId: registration.studentId,
    });

    res.status(200).json({ success: true, data: registration });
  } catch (error) {
    console.error('Update registration status error:', error);
    const statusCode = error instanceof RegistrationError ? error.statusCode : 500;
    res.status(statusCode).json({
      success: false,
      message: statusCode === 500 ? 'Server error while updating registration status' : error.message,
      ...(error.details || {}),
    });
  }
};

// ========== ADMISSIONS (NEW STUDENTS) ==========

/**
 * @desc    Submit admission application (full form)
 * @route   POST /api/registrar/admissions/apply
 * @access  Public
 */
const submitApplication = async (req, res) => {
  try {
    console.log('📥 POST /api/registrar/admissions/apply payload:', req.body);

    const {
      // Personal info
      firstName, lastName, fatherName, email, phone, dateOfBirth, gender, nationality, address,
      // Academic
      programId, intakeSemesterId, previousSchool, previousGrade,
      // Emergency contact
      emergencyContactName,
      emergencyContactPhone,
      emergencyContactRelation,
      // Guardian
      guardianName,
      guardianPhone,
      guardianRelation,
      guardianAddress,
      // Additional
      religion,
      ethnicity,
      maritalStatus,
      personalStatement,
    } = req.body;

    if (!firstName || !lastName || !email || !phone || !dateOfBirth || !programId || !intakeSemesterId) {
      console.log('❌ Admission validation failed:', { firstName, lastName, email, phone, dateOfBirth, programId, intakeSemesterId });
      return res.status(400).json({
        success: false,
        message: 'Required fields: firstName, lastName, email, phone, dateOfBirth, programId, intakeSemesterId',
        missingFields: {
          firstName: !firstName,
          lastName: !lastName,
          email: !email,
          phone: !phone,
          dateOfBirth: !dateOfBirth,
          programId: !programId,
          intakeSemesterId: !intakeSemesterId,
        },
      });
    }

    const parsedDateOfBirth = new Date(dateOfBirth);
    if (Number.isNaN(parsedDateOfBirth.getTime())) {
      return res.status(400).json({
        success: false,
        message: 'Invalid dateOfBirth. Expected ISO date format.',
      });
    }

    // Extract uploaded files
    const files = req.files || {};
    console.log('📎 Admission apply files:', {
      photo: files.photo?.[0]
        ? { filename: files.photo[0].filename, mimetype: files.photo[0].mimetype, size: files.photo[0].size }
        : null,
      transcript: files.transcript?.[0]
        ? { filename: files.transcript[0].filename, mimetype: files.transcript[0].mimetype, size: files.transcript[0].size }
        : null,
      idDocument: files.idDocument?.[0]
        ? { filename: files.idDocument[0].filename, mimetype: files.idDocument[0].mimetype, size: files.idDocument[0].size }
        : null,
    });
    const photoUrl = files.photo ? `/uploads/students/${files.photo[0].filename}` : null;
    const transcriptUrl = files.transcript ? `/uploads/admissions/${files.transcript[0].filename}` : null;
    const idDocumentUrl = files.idDocument ? `/uploads/admissions/${files.idDocument[0].filename}` : null;

    const year = new Date().getFullYear();
    const count = await prisma.admissionApplication.count({
      where: { createdAt: { gte: new Date(`${year}-01-01`) } },
    });
    const applicationNumber = `APP-${year}-${(count + 1).toString().padStart(4, '0')}`;

    const documents = {
      photoUrl,
      transcriptUrl,
      idDocumentUrl,
      emergencyContact: {
        name: emergencyContactName || null,
        phone: emergencyContactPhone || null,
        relation: emergencyContactRelation || null,
      },
      guardian: {
        name: guardianName || null,
        phone: guardianPhone || null,
        relation: guardianRelation || null,
        address: guardianAddress || null,
      },
      personal: {
        fatherName: fatherName || null,
        religion: religion || null,
        ethnicity: ethnicity || null,
        maritalStatus: maritalStatus || 'SINGLE',
        personalStatement: personalStatement || null,
      },
    };

    // Applications are stored only. No user account is created until the
    // registrar accepts the application (see processApplication).
    const application = await prisma.admissionApplication.create({
      data: {
        id: crypto.randomUUID(),
        applicationNumber,
        firstName,
        lastName,
        email,
        phone,
        dateOfBirth: parsedDateOfBirth,
        gender: gender || null,
        nationality: nationality || 'Ethiopian',
        address: address || null,
        programId,
        intakeSemesterId,
        previousSchool: previousSchool || null,
        previousGrade: previousGrade ? parseFloat(previousGrade) : null,
        documents,
        updatedAt: new Date(),
      },
      include: {
        program: { select: { name: true, code: true } },
        academicSemester: { select: { name: true } },
      },
    });

    // Register uploaded files before responding so /uploads can authorize them.
    try {
      await Promise.all([
        photoUrl && registerDocument({
          storagePath: photoUrl,
          category: DOCUMENT_CATEGORIES.ADMISSION_DOCUMENT,
          subCategory: 'PHOTO',
          admissionId: application.id,
          entityType: 'AdmissionApplication',
          entityId: application.id,
          mimeType: files.photo?.[0]?.mimetype,
          sizeBytes: files.photo?.[0]?.size,
        }),
        transcriptUrl && registerDocument({
          storagePath: transcriptUrl,
          category: DOCUMENT_CATEGORIES.ADMISSION_DOCUMENT,
          subCategory: 'TRANSCRIPT',
          admissionId: application.id,
          entityType: 'AdmissionApplication',
          entityId: application.id,
          mimeType: files.transcript?.[0]?.mimetype,
          sizeBytes: files.transcript?.[0]?.size,
        }),
        idDocumentUrl && registerDocument({
          storagePath: idDocumentUrl,
          category: DOCUMENT_CATEGORIES.ADMISSION_DOCUMENT,
          subCategory: 'ID_DOCUMENT',
          admissionId: application.id,
          entityType: 'AdmissionApplication',
          entityId: application.id,
          mimeType: files.idDocument?.[0]?.mimetype,
          sizeBytes: files.idDocument?.[0]?.size,
        }),
      ].filter(Boolean));
    } catch (documentError) {
      // Fail closed for the files (they stay unregistered and therefore
      // inaccessible) without losing the submitted application.
      console.error('Admission document registration failed:', documentError.message);
    }

    const reviewers = await prisma.user.findMany({
      where: { role: { in: ['ADMIN', 'REGISTRAR'] } },
      select: { id: true },
    });
    await Promise.all(
      reviewers.map((u) =>
        sendNotification(
          u.id,
          'New Admission Application',
          `${firstName} ${lastName} applied for ${application.program.name} (${application.applicationNumber}).`,
          'INFO',
          { link: '/registrar/admissions' },
        )
      )
    );

    await sendEmailNotification(
      email,
      `Application Received — ${application.applicationNumber}`,
      `Hello ${firstName},\n\nThank you for applying to New Generation University College. We have received your application for ${application.program.name} (${application.academicSemester.name}).\n\nYour application number is ${application.applicationNumber}. Please keep it for follow-up. The registrar will review your application and notify you of the outcome by email.\n\nOffice of the Registrar`,
    );

    res.status(201).json({
      success: true,
      message: 'Application submitted successfully. It will be reviewed by the registrar.',
      data: {
        applicationNumber: application.applicationNumber,
        status: application.status,
        program: application.program.name,
        intake: application.academicSemester.name,
      },
    });
  } catch (error) {
    console.error('Submit application error:', error);
    const isValidationError = error.code === 'P2003' || error.code === 'P2002';
    res.status(isValidationError ? 400 : 500).json({
      success: false,
      message: isValidationError ? 'Invalid program or semester selection, or duplicate data detected' : 'Server error while submitting application',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * @desc    Get all applications (for registrar review)
 * @route   GET /api/registrar/admissions
 * @access  Private (Registrar, Admin)
 */
const getApplications = async (req, res) => {
  try {
    const { status, programId } = req.query;
    
    const where = {};
    if (status) where.status = status;
    if (programId) where.programId = programId;

    const applications = await prisma.admissionApplication.findMany({
      where,
      include: {
        program: { select: { name: true, code: true } },
        academicSemester: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.status(200).json({
      success: true,
      count: applications.length,
      data: applications,
    });
  } catch (error) {
    console.error('Get applications error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching applications',
    });
  }
};

/**
 * @desc    Process application (accept/reject)
 * @route   PUT /api/registrar/admissions/:id/process
 * @access  Private (Registrar, Admin)
 */
const processApplication = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, notes } = req.body;

    const allowedStatuses = ['ACCEPTED', 'REJECTED', 'WAITLISTED', 'DOCUMENTS_PENDING', 'UNDER_REVIEW'];
    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Expected one of: ${allowedStatuses.join(', ')}`,
      });
    }

    const application = await prisma.admissionApplication.findUnique({
      where: { id },
      include: {
        program: {
          select: {
            name: true,
            departmentId: true,
            department: { select: { code: true } },
          },
        },
        academicSemester: { select: { id: true, name: true, type: true } },
      },
    });

    if (!application) {
      return res.status(404).json({ success: false, message: 'Application not found' });
    }

    // ── Non-acceptance decisions only update the application record ──
    if (status !== 'ACCEPTED') {
      const updated = await prisma.admissionApplication.update({
        where: { id },
        data: {
          status,
          reviewedBy: req.user.id,
          reviewedAt: new Date(),
          notes: notes ?? null,
        },
      });

      await logAction(req.user.id, `ADMISSION_${status}`, 'AdmissionApplication', {
        applicationId: id,
        applicationNumber: updated.applicationNumber,
      });

      const decisionMessages = {
        REJECTED: 'After review, we are unable to offer you admission at this time.',
        WAITLISTED: 'Your application has been placed on the waiting list. We will contact you if a place becomes available.',
        DOCUMENTS_PENDING: 'Your application is pending additional documents. Please contact the registrar\'s office to complete your submission.',
        UNDER_REVIEW: 'Your application is currently under review. We will notify you once a decision is made.',
      };
      await sendEmailNotification(
        application.email,
        `Admission Update — ${updated.applicationNumber}`,
        `Hello ${application.firstName},\n\n${decisionMessages[status] || `Your application status is now ${status.replace(/_/g, ' ')}.`}${notes ? `\n\nRegistrar note: ${notes}` : ''}\n\nApplication number: ${updated.applicationNumber}\n\nOffice of the Registrar`,
      );

      return res.status(200).json({
        success: true,
        message: `Application ${status.toLowerCase().replace(/_/g, ' ')}`,
        data: {
          applicationNumber: updated.applicationNumber,
          status: updated.status,
        },
      });
    }

    // ── Acceptance: create exactly one student account, transactionally ──
    let outcome = null;
    for (let attempt = 0; attempt < 3 && !outcome; attempt += 1) {
      try {
        outcome = await prisma.$transaction(async (tx) => {
          // Already converted in an earlier request — never create a duplicate.
          const existingStudent = await tx.student.findFirst({
            where: { admissionId: id },
            include: { user: { select: { id: true, institutionalEmail: true } } },
          });
          if (existingStudent) {
            return { alreadyProcessed: true, student: existingStudent };
          }

          // Atomically claim the application so concurrent accepts cannot both
          // create an account. The conditional update locks and re-checks the row.
          const claimed = await tx.admissionApplication.updateMany({
            where: {
              id,
              status: { in: ['SUBMITTED', 'UNDER_REVIEW', 'DOCUMENTS_PENDING', 'WAITLISTED', 'ACCEPTED'] },
            },
            data: {
              status: 'ENROLLED',
              reviewedBy: req.user.id,
              reviewedAt: new Date(),
              notes: notes ?? null,
            },
          });

          if (claimed.count === 0) {
            const raced = await tx.student.findFirst({
              where: { admissionId: id },
              include: { user: { select: { id: true, institutionalEmail: true } } },
            });
            if (raced) return { alreadyProcessed: true, student: raced };
            throw Object.assign(
              new Error('Application is not in a reviewable state.'),
              { statusCode: 409 }
            );
          }

          const documents = application.documents || {};
          const personal = documents.personal || {};
          const effectiveFatherName = personal.fatherName || application.lastName;
          const institutionalEmail = await generateInstitutionalEmail(
            application.firstName,
            effectiveFatherName,
            tx
          );
          const temporaryPassword = generateTemporaryPassword();
          const hashedPassword = await hashPassword(temporaryPassword);

          const user = await tx.user.create({
            data: {
              id: crypto.randomUUID(),
              name: `${application.firstName} ${application.lastName}`,
              institutionalEmail,
              recoveryEmail: application.email,
              password: hashedPassword,
              role: 'STUDENT',
              profileImage: documents.photoUrl || null,
              emailVerified: true,
              isFirstLogin: true,
              updatedAt: new Date(),
            },
          });

          const fallbackDepartment = !application.program.departmentId
            ? await getGeneralStudiesDepartment()
            : null;
          const resolvedDepartmentId = application.program.departmentId || fallbackDepartment.id;
          const departmentCode =
            application.program?.department?.code || fallbackDepartment?.code || 'GEN';
          const studentId = await generateStudentId(tx, departmentCode);

          const student = await tx.student.create({
            data: {
              id: crypto.randomUUID(),
              userId: user.id,
              studentId,
              firstName: application.firstName,
              fatherName: effectiveFatherName,
              email: institutionalEmail,
              isFirstLogin: true,
              profileCompleted: true,
              enrollmentYear: new Date().getFullYear(),
              programId: application.programId,
              departmentId: resolvedDepartmentId,
              currentYear: 1,
              currentSemester: application.academicSemester.type,
              currentSemesterId: application.academicSemester.id,
              admissionId: application.id,
              academicLevel: 'FRESHMAN',
              status: 'ACTIVE',
              updatedAt: new Date(),
            },
            include: { user: { select: { id: true, institutionalEmail: true } } },
          });

          return { alreadyProcessed: false, student, user, temporaryPassword };
        });
      } catch (error) {
        // A concurrent request may have taken the same generated email or
        // student ID. The transaction rolled back cleanly, so retry.
        if (error.code === 'P2002' && attempt < 2) continue;
        throw error;
      }
    }

    if (!outcome) {
      return res.status(500).json({
        success: false,
        message: 'Could not create the student account. Please retry.',
      });
    }

    // Transfer admission-document ownership to the newly created student
    // account. Registrar access continues to work through admissionId.
    try {
      await prisma.documentAsset.updateMany({
        where: { admissionId: application.id },
        data: {
          ownerUserId: outcome.student.userId,
          studentId: outcome.student.id,
        },
      });
      const documents = application.documents || {};
      await Promise.all([
        documents.photoUrl && registerDocument({
          storagePath: documents.photoUrl,
          category: DOCUMENT_CATEGORIES.ADMISSION_DOCUMENT,
          subCategory: 'PHOTO',
          ownerUserId: outcome.student.userId,
          studentId: outcome.student.id,
          admissionId: application.id,
          entityType: 'AdmissionApplication',
          entityId: application.id,
        }),
        documents.transcriptUrl && registerDocument({
          storagePath: documents.transcriptUrl,
          category: DOCUMENT_CATEGORIES.ADMISSION_DOCUMENT,
          subCategory: 'TRANSCRIPT',
          ownerUserId: outcome.student.userId,
          studentId: outcome.student.id,
          admissionId: application.id,
          entityType: 'AdmissionApplication',
          entityId: application.id,
        }),
        documents.idDocumentUrl && registerDocument({
          storagePath: documents.idDocumentUrl,
          category: DOCUMENT_CATEGORIES.ADMISSION_DOCUMENT,
          subCategory: 'ID_DOCUMENT',
          ownerUserId: outcome.student.userId,
          studentId: outcome.student.id,
          admissionId: application.id,
          entityType: 'AdmissionApplication',
          entityId: application.id,
        }),
      ].filter(Boolean));
    } catch (documentError) {
      console.error('Admission ownership update failed:', documentError.message);
    }

    await logAction(req.user.id, 'ACCEPT_ADMISSION', 'AdmissionApplication', {
      applicationId: id,
      applicationNumber: application.applicationNumber,
      studentId: outcome.student.studentId,
      alreadyProcessed: outcome.alreadyProcessed,
    });

    if (outcome.alreadyProcessed) {
      return res.status(200).json({
        success: true,
        message: 'Application was already accepted. The student account already exists.',
        data: {
          applicationNumber: application.applicationNumber,
          studentId: outcome.student.studentId,
          institutionalEmail: outcome.student.user?.institutionalEmail || outcome.student.email,
          alreadyProcessed: true,
        },
      });
    }

    await sendNotification(
      outcome.user.id,
      'Welcome to New Generation University College',
      `Your admission has been approved. Your student ID is ${outcome.student.studentId}. Please sign in and change your temporary password on first login.`,
      'SUCCESS',
      { link: '/dashboard' },
    );

    res.status(200).json({
      success: true,
      message: 'Application accepted and student account created. Show these credentials to the student once.',
      data: {
        applicationNumber: application.applicationNumber,
        studentId: outcome.student.studentId,
        institutionalEmail: outcome.user.institutionalEmail,
        temporaryPassword: outcome.temporaryPassword,
        alreadyProcessed: false,
      },
    });
  } catch (error) {
    console.error('Process application error:', error);
    const statusCode = error.statusCode || 500;
    res.status(statusCode).json({
      success: false,
      message: statusCode === 409 ? error.message : 'Server error while processing application',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

// ========== DASHBOARD STATS ==========

/**
 * @desc    Get all students (for registrar)
 * @route   GET /api/registrar/students
 * @access  Private (Registrar, Admin)
 */
/**
 * @desc    Get students who have not paid for the active semester
 * @route   GET /api/registrar/students/unpaid
 * @access  Private (Registrar, Admin)
 */
const getUnpaidStudents = async (req, res) => {
  try {
    const activeSemester = await prisma.academicSemester.findFirst({
      where: { isActive: true },
    });

    if (!activeSemester) {
      return res.status(200).json({ success: true, count: 0, data: [], message: 'No active semester found' });
    }

    // Unpaid students are those who have a registration for the active semester
    // but haven't marked it as paid, OR have an invoice that is not PAID/SUCCESSFUL.
    const unpaidStudents = await prisma.student.findMany({
      where: {
        status: 'ACTIVE',
        OR: [
          {
            semesterRegistration: {
              some: {
                semesterId: activeSemester.id,
                isPaid: false,
              },
            },
          },
          {
            invoice: {
              some: {
                semesterId: activeSemester.id,
                status: { notIn: ['PAID', 'SUCCESSFUL'] },
              },
            },
          },
        ],
      },
      include: {
        user: { select: { name: true, institutionalEmail: true } },
        program: { select: { name: true, code: true } },
        department: { select: { name: true, code: true } },
        semesterRegistration: {
          where: { semesterId: activeSemester.id },
          select: { status: true, isPaid: true, totalCredits: true },
        },
        invoice: {
          where: { semesterId: activeSemester.id },
          select: { invoiceNumber: true, totalAmount: true, dueAmount: true, status: true },
        },
        studentPayments: {
          where: { status: 'PENDING' },
          select: { reference: true, amount: true, createdAt: true },
        },
      },
    });

    res.status(200).json({
      success: true,
      count: unpaidStudents.length,
      data: unpaidStudents,
      activeSemester: activeSemester.name,
    });
  } catch (error) {
    console.error('Get unpaid students error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

const getStudents = async (req, res) => {
  try {
    const { search, status, programId } = req.query;
    const where = {};
    if (status) where.status = status;
    if (programId) where.programId = programId;
    if (search) {
      where.OR = [
        { studentId: { contains: search, mode: 'insensitive' } },
        { user: { name: { contains: search, mode: 'insensitive' } } },
        { user: { institutionalEmail: { contains: search, mode: 'insensitive' } } },
      ];
    }

    const students = await prisma.student.findMany({
      where,
      include: {
        user: { select: { id: true, name: true, institutionalEmail: true, createdAt: true } },
        program: { select: { name: true, code: true, degreeLevel: true } },
        department: { select: { name: true, code: true } },
        _count: { select: { enrollment: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.status(200).json({ success: true, count: students.length, data: students });
  } catch (error) {
    console.error('Get students error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * @desc    Get registrar dashboard statistics
 * @route   GET /api/registrar/dashboard/stats
 * @access  Private (Registrar, Admin)
 */
const getDashboardStats = async (req, res) => {
  try {
    const [
      totalStudents,
      pendingRegistrations,
      pendingApplications,
      totalPaymentsThisSemester,
      activeSemester,
      unpaidStudentsCount,
    ] = await Promise.all([
      prisma.student.count(),
      prisma.semesterRegistration.count({ where: { status: 'SUBMITTED' } }),
      prisma.admissionApplication.count({ where: { status: 'SUBMITTED' } }),
      prisma.payment.aggregate({
        where: {
          createdAt: { gte: new Date(new Date().getFullYear(), new Date().getMonth(), 1) },
        },
        _sum: { amount: true },
      }),
      prisma.academicSemester.findFirst({ where: { isActive: true } }),
      prisma.student.count({
        where: {
          status: 'ACTIVE',
          OR: [
            {
              semesterRegistration: {
                some: {
                  isPaid: false,
                },
              },
            },
            {
              invoice: {
                some: {
                  status: { notIn: ['PAID', 'SUCCESSFUL'] },
                },
              },
            },
          ],
        },
      }),
    ]);

    const studentsByProgram = await prisma.student.groupBy({
      by: ['programId'],
      _count: { id: true },
    });

    const programs = await prisma.program.findMany({
      where: { id: { in: studentsByProgram.map(s => s.programId) } },
      select: { id: true, name: true },
    });

    const programStats = studentsByProgram.map(s => ({
      program: programs.find(p => p.id === s.programId)?.name,
      count: s._count.id,
    }));

    const regState = activeSemester ? getRegistrationState(activeSemester) : null;

    res.status(200).json({
      success: true,
      data: {
        totalStudents,
        pendingRegistrations,
        pendingApplications,
        unpaidStudentsCount,
        paymentsThisMonth: totalPaymentsThisSemester._sum.amount || 0,
        activeSemester: activeSemester?.name || 'No active semester',
        registrationOpen: regState?.state === 'OPEN',
        registration: regState,
        activeSemesterId: activeSemester?.id || null,
        studentsByProgram: programStats,
      },
    });
  } catch (error) {
    console.error('Get dashboard stats error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching dashboard stats',
    });
  }
};

// ── Close semester registration ──────────────────────────────
const closeSemesterRegistration = async (req, res) => {
  try {
    await prisma.academicSemester.updateMany({
      where: { isActive: true },
      data: { isActive: false },
    });
    res.status(200).json({ success: true, message: 'Registration closed' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ── Approve/reject a registration (single implementation) ────
const approveRegistrationWithCourses = async (req, res) => {
  try {
    const { id } = req.params;
    const action = req.body.status || 'APPROVED';

    if (action === 'REJECTED') {
      const registration = await rejectRegistration(id, req.body.rejectionReason, req.user.id);
      return res.status(200).json({ success: true, message: 'Registration rejected', data: registration });
    }

    if (action !== 'APPROVED') {
      return res.status(400).json({
        success: false,
        message: 'Only APPROVED or REJECTED actions are supported.',
      });
    }

    const result = await approveRegistration(id, req.user.id);

    res.status(200).json({
      success: true,
      message: result.alreadyApproved
        ? 'Registration was already approved. No duplicate enrollments were created.'
        : `Registration approved: ${result.courseCount} courses, ${result.totalCredits} credits.`,
      data: result,
    });
  } catch (error) {
    console.error('Approve registration error:', error);
    const statusCode = error instanceof RegistrationError ? error.statusCode : 500;
    res.status(statusCode).json({
      success: false,
      message: statusCode === 500 ? 'Server error while approving registration' : error.message,
      ...(error.details || {}),
    });
  }
};

// ── Student lifecycle endpoints ──────────────────────────────

const progressStudentHandler = async (req, res) => {
  try {
    const { studentId } = req.params;
    const result = await progressStudent(studentId, req.user.id);
    await logAction(req.user.id, 'PROGRESS_STUDENT', 'Student', { studentId, ...result });
    res.status(200).json({ success: true, data: result });
  } catch (e) {
    res.status(400).json({ success: false, message: e.message });
  }
};

const graduateStudentHandler = async (req, res) => {
  try {
    const { studentId } = req.params;
    const result = await graduateStudent(studentId, req.user.id);
    await logAction(req.user.id, 'GRADUATE_STUDENT', 'Student', { studentId });
    res.status(200).json({ success: true, data: result });
  } catch (e) {
    res.status(400).json({ success: false, message: e.message });
  }
};

const checkGraduationHandler = async (req, res) => {
  try {
    const { studentId } = req.params;
    const result = await checkGraduationEligibility(studentId);
    res.status(200).json({ success: true, data: result });
  } catch (e) {
    res.status(400).json({ success: false, message: e.message });
  }
};

const bulkProgressHandler = async (req, res) => {
  try {
    const { programId, departmentId } = req.body;
    const filters = {};
    if (programId) filters.programId = programId;
    if (departmentId) filters.departmentId = departmentId;
    const results = await bulkProgressStudents(filters);
    const promoted = results.filter(r => r.promoted).length;
    await logAction(req.user.id, 'BULK_PROGRESS', 'Student', { promoted, total: results.length });
    res.status(200).json({ success: true, data: { results, promoted, total: results.length } });
  } catch (e) {
    res.status(500).json({ success: false, message: e.message });
  }
};

module.exports = {
  openSemesterRegistration,
  closeSemesterRegistration,
  createFeeStructure,
  generateInvoice,
  recordPayment,
  verifyPaymentProof,
  reversePaymentProof,
  getPendingRegistrations,
  updateRegistrationStatus,
  approveRegistrationWithCourses,
  submitApplication,
  getApplications,
  processApplication,
  getStudents,
  getUnpaidStudents,
  getDashboardStats,
  progressStudentHandler,
  graduateStudentHandler,
  checkGraduationHandler,
  bulkProgressHandler,
  // Exported for unit tests (account creation helpers).
  generateInstitutionalEmail,
  generateStudentId,
  generateTemporaryPassword,
};