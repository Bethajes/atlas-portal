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

    // Get invoice
    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: { student: true },
    });

    if (!invoice) {
      return res.status(404).json({
        success: false,
        message: 'Invoice not found',
      });
    }

    // Generate receipt number
    const receiptNumber = `RCP-${Date.now()}-${Math.random().toString(36).substr(2, 6).toUpperCase()}`;

    // Create payment
    const payment = await prisma.payment.create({
      data: {
        invoiceId,
        studentId: invoice.studentId,
        amount,
        paymentMethod: paymentMethod || 'CASH',
        referenceNumber: `REG-${Date.now()}`,
        receiptNumber,
        status: 'SUCCESSFUL',
        paymentDate: new Date(),
        verifiedAt: new Date(),
        verifiedBy: req.user.id,
        notes,
        updatedAt: new Date(),
      },
    });

    // Update invoice
    const paidAmount = invoice.paidAmount + amount;
    const dueAmount = invoice.totalAmount - paidAmount;
    
    let status = 'PENDING';
    if (dueAmount <= 0) status = 'SUCCESSFUL';

    await prisma.invoice.update({
      where: { id: invoiceId },
      data: {
        paidAmount,
        dueAmount,
        status,
      },
    });

    // Update student registration payment status if fully paid
    if (status === 'SUCCESSFUL') {
      await prisma.semesterRegistration.updateMany({
        where: {
          studentId: invoice.studentId,
          semesterId: invoice.semesterId,
        },
        data: { isPaid: true },
      });
    }

    await sendNotification(
      invoice.student.userId,
      'Payment Recorded',
      `Your payment of ETB ${amount} was recorded (receipt ${receiptNumber}) for invoice ${invoice.invoiceNumber}.`,
      'SUCCESS',
      { link: '/payment' },
    );

    res.status(201).json({
      success: true,
      data: payment,
      receiptNumber,
    });
  } catch (error) {
    console.error('Record payment error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while recording payment',
    });
  }
};

/**
 * @desc    Verify student payment proof
 * @route   PUT /api/registrar/payments/:id/verify
 * @access  Private (Registrar, Admin)
 */
const verifyPaymentProof = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, notes } = req.body;

    const payment = await prisma.payment.update({
      where: { id },
      data: {
        status: status === 'APPROVED' ? 'SUCCESSFUL' : 'FAILED',
        verifiedAt: status === 'APPROVED' ? new Date() : null,
        verifiedBy: req.user.id,
        notes: notes || null,
        updatedAt: new Date(),
      },
      include: {
        invoice: true,
        student: { include: { user: { select: { name: true } } } },
      },
    });

    if (status === 'APPROVED') {
      // Update invoice
      await prisma.invoice.update({
        where: { id: payment.invoiceId },
        data: {
          paidAmount: payment.amount,
          dueAmount: 0,
          status: 'SUCCESSFUL',
          updatedAt: new Date(),
        },
      });

      // Update registration
      await prisma.semesterRegistration.updateMany({
        where: {
          studentId: payment.studentId,
          semesterId: payment.invoice.semesterId,
        },
        data: { isPaid: true },
      });
    }

    await sendNotification(
      payment.student?.userId,
      status === 'APPROVED' ? 'Payment Verified' : 'Payment Rejected',
      status === 'APPROVED'
        ? `Your payment of ETB ${payment.amount} for invoice ${payment.invoice.invoiceNumber} has been verified. Thank you.`
        : `Your payment proof for invoice ${payment.invoice.invoiceNumber} was rejected.${notes ? ` Reason: ${notes}` : ''} Please contact the registrar's office.`,
      status === 'APPROVED' ? 'SUCCESS' : 'WARNING',
      { link: '/payment' },
    );

    res.status(200).json({
      success: true,
      message: `Payment ${status.toLowerCase()} successfully`,
      data: payment,
    });
  } catch (error) {
    console.error('Verify payment proof error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while verifying payment proof',
    });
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