const prisma = require('../services/prisma');
const asyncHandler = require('../utils/asyncHandler');
const {
  getRegistrarPermissionMatrix,
  effectiveRegistrarRole,
  hasRegistrarPermission,
} = require('../services/settings.service');

/**
 * Whether this actor may see finance figures inside mixed reports.
 * ADMIN always may; registrars need the finance.view permission (the
 * route-level checks already enforce the report's own permission, this
 * additionally strips finance fields from non-finance reports).
 */
async function actorCanViewFinance(req) {
  if (req.user.role === 'ADMIN') return true;
  if (req.user.role !== 'REGISTRAR') return false;
  const matrix = await getRegistrarPermissionMatrix();
  return hasRegistrarPermission(matrix, effectiveRegistrarRole(req.user), 'finance.view');
}

function csvEscape(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

function sendReport(req, res, { filename, columns, rows, meta = {} }) {
  const format = String(req.query.format || 'json').toLowerCase();
  if (format === 'csv') {
    const header = columns.map((c) => csvEscape(c.label)).join(',');
    const lines = rows.map((row) => columns.map((c) => csvEscape(row[c.key])).join(','));
    const csv = [header, ...lines].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}.csv"`);
    return res.status(200).send(csv);
  }
  return res.status(200).json({
    success: true,
    data: { rows, count: rows.length, ...meta },
  });
}

const getReportSummary = asyncHandler(async (req, res) => {
  const safe = async (label, fn, fallback = 0) => {
    try {
      return await fn();
    } catch (error) {
      console.error(`Report summary metric failed (${label}):`, error.message);
      return fallback;
    }
  };

  const [
    students,
    activeStudents,
    graduatedStudents,
    probationStudents,
    applications,
    pendingApplications,
    registrations,
    pendingRegistrations,
    invoices,
    unpaidInvoices,
    warningsActive,
    exitExamPassed,
    exitExamFailed,
  ] = await Promise.all([
    safe('students.total', () => prisma.student.count()),
    safe('students.active', () => prisma.student.count({ where: { status: 'ACTIVE' } })),
    safe('students.graduated', () => prisma.student.count({ where: { status: 'GRADUATED' } })),
    safe('students.probation', () => prisma.student.count({ where: { status: 'PROBATION' } })),
    safe('admissions.total', () => prisma.admissionApplication.count()),
    safe('admissions.pending', () => prisma.admissionApplication.count({ where: { status: { in: ['SUBMITTED', 'UNDER_REVIEW', 'DOCUMENTS_PENDING'] } } })),
    safe('registrations.total', () => prisma.semesterRegistration.count()),
    safe('registrations.pending', () => prisma.semesterRegistration.count({ where: { status: 'SUBMITTED' } })),
    safe('finance.invoices', () => prisma.invoice.count()),
    safe('finance.unpaidInvoices', () => prisma.invoice.count({ where: { status: { in: ['PENDING', 'OVERDUE'] } } })),
    safe('academic.activeWarnings', () => prisma.academicWarning.count({ where: { status: 'ACTIVE' } })),
    safe('academic.exitExamPassed', () => prisma.exitExamRecord.count({ where: { status: { in: ['PASSED', 'EXEMPT'] } } })),
    safe('academic.exitExamFailed', () => prisma.exitExamRecord.count({ where: { status: 'FAILED' } })),
  ]);

  const [paidAgg, dueAgg] = await Promise.all([
    safe('finance.invoiceAggregate', () => prisma.invoice.aggregate({ _sum: { paidAmount: true, totalAmount: true, dueAmount: true } }), { _sum: {} }),
    safe('finance.paymentAggregate', () => prisma.payment.aggregate({ where: { status: { in: ['APPROVED', 'SUCCESSFUL', 'SUCCESS'] } }, _sum: { amount: true }, _count: true }), { _sum: {}, _count: 0 }),
  ]);

  // Finance aggregates are stripped unless the actor holds finance.view.
  const canViewFinance = await actorCanViewFinance(req);

  return res.status(200).json({
    success: true,
    data: {
      students: { total: students, active: activeStudents, graduated: graduatedStudents, probation: probationStudents },
      admissions: { total: applications, pending: pendingApplications },
      registrations: { total: registrations, pending: pendingRegistrations },
      ...(canViewFinance
        ? {
            finance: {
              invoices: invoices,
              unpaidInvoices,
              totalInvoiced: paidAgg._sum.totalAmount || 0,
              totalPaid: paidAgg._sum.paidAmount || 0,
              totalDue: paidAgg._sum.dueAmount || 0,
              approvedPayments: dueAgg._count || 0,
              approvedPaymentAmount: dueAgg._sum.amount || 0,
            },
          }
        : {}),
      academic: { activeWarnings: warningsActive, exitExamPassed, exitExamFailed },
      generatedAt: new Date().toISOString(),
    },
  });
});

const getEnrollmentReport = asyncHandler(async (req, res) => {
  const { semesterId, status } = req.query;
  const where = {};
  if (semesterId) where.semesterId = String(semesterId);
  if (status) where.status = String(status).toUpperCase();

  const rows = await prisma.semesterRegistration.findMany({
    where,
    include: {
      student: { select: { studentId: true, currentYear: true, user: { select: { name: true } }, department: { select: { name: true } }, program: { select: { name: true } } } },
      academicSemester: { select: { name: true } },
      _count: { select: { registrationCourse: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 1000,
  });

  const canViewFinance = await actorCanViewFinance(req);

  const data = rows.map((r) => ({
    semester: r.academicSemester?.name || '',
    studentId: r.student?.studentId || '',
    studentName: r.student?.user?.name || '',
    program: r.student?.program?.name || '',
    department: r.student?.department?.name || '',
    year: r.student?.currentYear ?? '',
    status: r.status,
    totalCredits: r.totalCredits,
    courses: r._count.registrationCourse,
    // isPaid is a finance field: only finance.view holders receive it.
    isPaid: canViewFinance ? (r.isPaid ? 'YES' : 'NO') : '',
    registrationDate: r.registrationDate?.toISOString().slice(0, 10) || '',
  }));

  return sendReport(req, res, {
    filename: 'enrollment-report',
    columns: [
      { key: 'semester', label: 'Semester' },
      { key: 'studentId', label: 'Student ID' },
      { key: 'studentName', label: 'Student Name' },
      { key: 'program', label: 'Program' },
      { key: 'department', label: 'Department' },
      { key: 'year', label: 'Year' },
      { key: 'status', label: 'Status' },
      { key: 'totalCredits', label: 'Total Credits' },
      { key: 'courses', label: 'Courses' },
      { key: 'isPaid', label: 'Paid' },
      { key: 'registrationDate', label: 'Registration Date' },
    ],
    rows: data,
  });
});

const getStudentReport = asyncHandler(async (req, res) => {
  const { status, departmentId, programId } = req.query;
  const where = {};
  if (status) where.status = String(status).toUpperCase();
  if (departmentId) where.departmentId = String(departmentId);
  if (programId) where.programId = String(programId);

  const rows = await prisma.student.findMany({
    where,
    include: {
      user: { select: { name: true, institutionalEmail: true } },
      department: { select: { name: true } },
      program: { select: { name: true } },
    },
    orderBy: [{ currentYear: 'asc' }, { studentId: 'asc' }],
    take: 2000,
  });

  const data = rows.map((s) => ({
    studentId: s.studentId,
    name: s.user?.name || '',
    email: s.user?.institutionalEmail || '',
    program: s.program?.name || '',
    department: s.department?.name || '',
    year: s.currentYear,
    academicLevel: s.academicLevel,
    status: s.status,
    cgpa: s.cumulativeGPA ?? '',
    totalCredits: s.totalCredits ?? '',
    enrollmentYear: s.enrollmentYear,
  }));

  return sendReport(req, res, {
    filename: 'students-report',
    columns: [
      { key: 'studentId', label: 'Student ID' },
      { key: 'name', label: 'Name' },
      { key: 'email', label: 'Email' },
      { key: 'program', label: 'Program' },
      { key: 'department', label: 'Department' },
      { key: 'year', label: 'Year' },
      { key: 'academicLevel', label: 'Level' },
      { key: 'status', label: 'Status' },
      { key: 'cgpa', label: 'CGPA' },
      { key: 'totalCredits', label: 'Credits' },
      { key: 'enrollmentYear', label: 'Enrollment Year' },
    ],
    rows: data,
  });
});

const getAdmissionsReport = asyncHandler(async (req, res) => {
  const { status, programId } = req.query;
  const where = {};
  if (status) where.status = String(status).toUpperCase();
  if (programId) where.programId = String(programId);

  const rows = await prisma.admissionApplication.findMany({
    where,
    include: {
      program: { select: { name: true } },
      academicSemester: { select: { name: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 2000,
  });

  const data = rows.map((a) => ({
    applicationNumber: a.applicationNumber,
    name: `${a.firstName} ${a.lastName}`.trim(),
    email: a.email,
    phone: a.phone,
    program: a.program?.name || '',
    intake: a.academicSemester?.name || '',
    status: a.status,
    submittedAt: a.createdAt?.toISOString().slice(0, 10) || '',
    reviewedAt: a.reviewedAt?.toISOString().slice(0, 10) || '',
  }));

  return sendReport(req, res, {
    filename: 'admissions-report',
    columns: [
      { key: 'applicationNumber', label: 'Application #' },
      { key: 'name', label: 'Name' },
      { key: 'email', label: 'Email' },
      { key: 'phone', label: 'Phone' },
      { key: 'program', label: 'Program' },
      { key: 'intake', label: 'Intake' },
      { key: 'status', label: 'Status' },
      { key: 'submittedAt', label: 'Submitted' },
      { key: 'reviewedAt', label: 'Reviewed' },
    ],
    rows: data,
  });
});

const getFinanceReport = asyncHandler(async (req, res) => {
  const { status, semesterId } = req.query;
  const where = {};
  if (status) where.status = String(status).toUpperCase();
  if (semesterId) where.semesterId = String(semesterId);

  const rows = await prisma.invoice.findMany({
    where,
    include: {
      student: { select: { studentId: true, user: { select: { name: true } } } },
      academicSemester: { select: { name: true } },
    },
    orderBy: { generatedAt: 'desc' },
    take: 2000,
  });

  const data = rows.map((inv) => ({
    invoiceNumber: inv.invoiceNumber,
    studentId: inv.student?.studentId || '',
    studentName: inv.student?.user?.name || '',
    semester: inv.academicSemester?.name || '',
    totalAmount: inv.totalAmount,
    paidAmount: inv.paidAmount,
    dueAmount: inv.dueAmount,
    status: inv.status,
    dueDate: inv.dueDate?.toISOString().slice(0, 10) || '',
    generatedAt: inv.generatedAt?.toISOString().slice(0, 10) || '',
  }));

  return sendReport(req, res, {
    filename: 'finance-report',
    columns: [
      { key: 'invoiceNumber', label: 'Invoice #' },
      { key: 'studentId', label: 'Student ID' },
      { key: 'studentName', label: 'Student Name' },
      { key: 'semester', label: 'Semester' },
      { key: 'totalAmount', label: 'Total' },
      { key: 'paidAmount', label: 'Paid' },
      { key: 'dueAmount', label: 'Due' },
      { key: 'status', label: 'Status' },
      { key: 'dueDate', label: 'Due Date' },
      { key: 'generatedAt', label: 'Generated' },
    ],
    rows: data,
  });
});

const getGradesReport = asyncHandler(async (req, res) => {
  const { semesterId } = req.query;
  const where = { letterGrade: { not: null } };
  if (semesterId) where.semesterId = String(semesterId);

  const rows = await prisma.enrollment.findMany({
    where,
    include: {
      student: { select: { studentId: true, user: { select: { name: true } } } },
      course: { select: { code: true, title: true } },
      academicSemester: { select: { name: true } },
    },
    orderBy: [{ semesterId: 'desc' }, { course: { code: 'asc' } }],
    take: 3000,
  });

  const data = rows.map((e) => ({
    semester: e.academicSemester?.name || '',
    courseCode: e.course?.code || '',
    courseTitle: e.course?.title || '',
    studentId: e.student?.studentId || '',
    studentName: e.student?.user?.name || '',
    grade: e.grade ?? '',
    letterGrade: e.letterGrade || '',
    status: e.status,
  }));

  return sendReport(req, res, {
    filename: 'grades-report',
    columns: [
      { key: 'semester', label: 'Semester' },
      { key: 'courseCode', label: 'Course Code' },
      { key: 'courseTitle', label: 'Course Title' },
      { key: 'studentId', label: 'Student ID' },
      { key: 'studentName', label: 'Student Name' },
      { key: 'grade', label: 'Score' },
      { key: 'letterGrade', label: 'Letter Grade' },
      { key: 'status', label: 'Status' },
    ],
    rows: data,
  });
});

module.exports = {
  getReportSummary,
  getEnrollmentReport,
  getStudentReport,
  getAdmissionsReport,
  getFinanceReport,
  getGradesReport,
};
