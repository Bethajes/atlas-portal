/**
 * Official document generation.
 *
 * Documents are rendered as standalone, printable HTML from live SIS records.
 * Students/registrars can download the file and print or save it as PDF from
 * the browser. Every dynamic value is HTML-escaped.
 */

const prisma = require('./prisma');
const { computeAcademicRecord } = require('./grading.service');

const INSTITUTION_NAME = 'New Generation University College';

class DocumentError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'DocumentError';
    this.statusCode = statusCode;
    this.status = statusCode;
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatGpa(value) {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number.toFixed(2) : '0.00';
}

function displayName(student) {
  return student?.user?.name
    || [student?.firstName, student?.fatherName].filter(Boolean).join(' ')
    || 'Student';
}

function termLabel(semester) {
  const name = semester?.semesterName || semester?.name || 'Unassigned term';
  const year = semester?.semesterYear ?? semester?.year;
  return `${name}${year ? ` (${year})` : ''}`;
}

function sortTerms(terms) {
  return [...terms].sort((a, b) => {
    const yearDiff = (a.year ?? 0) - (b.year ?? 0);
    if (yearDiff !== 0) return yearDiff;
    return String(a.label).localeCompare(String(b.label));
  });
}

async function loadStudent(studentId, client = prisma) {
  const student = await client.student.findUnique({
    where: { id: studentId },
    include: {
      user: { select: { id: true, name: true, institutionalEmail: true } },
      program: {
        select: {
          id: true,
          name: true,
          code: true,
          degreeLevel: true,
          totalCredits: true,
          durationYears: true,
        },
      },
      department: { select: { id: true, name: true, code: true } },
    },
  });
  if (!student) throw new DocumentError('Student not found.', 404);
  return student;
}

function baseStudentData(student) {
  return {
    id: student.id,
    userId: student.userId,
    name: displayName(student),
    studentId: student.studentId,
    email: student.user?.institutionalEmail || student.email || '—',
    status: student.status,
    academicLevel: student.academicLevel,
    currentYear: student.currentYear,
    currentSemester: student.currentSemester,
    enrollmentYear: student.enrollmentYear,
    graduatedAt: student.graduatedAt || null,
  };
}

async function buildAcademicRecordData(studentId, client = prisma) {
  const student = await loadStudent(studentId, client);
  const record = await computeAcademicRecord(student.id, client);

  return {
    institution: INSTITUTION_NAME,
    documentType: 'ACADEMIC_RECORD',
    title: 'Unofficial Academic Record',
    generatedAt: new Date(),
    student: baseStudentData(student),
    program: student.program || {},
    department: student.department || {},
    cgpa: record.cgpa,
    attemptedCredits: record.attemptedCredits,
    earnedCredits: record.earnedCredits,
    terms: sortTerms(record.semesters.map((semester) => ({
      semesterId: semester.semesterId,
      label: termLabel(semester),
      year: semester.semesterYear,
      semesterGPA: semester.semesterGPA,
      semesterCredits: semester.semesterCredits,
      courses: semester.courses.map((course) => ({
        code: course.courseCode || '—',
        title: course.courseTitle || '—',
        credits: course.credits ?? 0,
        grade: course.letterGrade || '—',
        score: course.score,
        status: course.status,
        passed: course.passed,
      })),
    }))),
  };
}

async function buildTranscriptData(studentId, client = prisma) {
  const student = await loadStudent(studentId, client);
  const graduated = student.status === 'GRADUATED' || student.academicLevel === 'GRADUATED';
  if (!graduated) {
    throw new DocumentError(
      'Official transcript is issued after graduation. Use the academic record instead.',
      403,
    );
  }

  const record = await computeAcademicRecord(student.id, client);
  const terms = record.semesters
    .map((semester) => ({
      semesterId: semester.semesterId,
      label: termLabel(semester),
      year: semester.semesterYear,
      semesterGPA: semester.semesterGPA,
      courses: semester.courses
        .filter((course) => course.status === 'COMPLETED')
        .map((course) => ({
          code: course.courseCode || '—',
          title: course.courseTitle || '—',
          credits: course.credits ?? 0,
          grade: course.letterGrade || '—',
        })),
    }))
    .filter((term) => term.courses.length > 0);

  return {
    institution: INSTITUTION_NAME,
    documentType: 'TRANSCRIPT',
    title: 'Official Academic Transcript',
    generatedAt: new Date(),
    student: baseStudentData(student),
    program: student.program || {},
    department: student.department || {},
    degree: {
      program: student.program?.name || '—',
      code: student.program?.code || '—',
      degreeLevel: student.program?.degreeLevel || '—',
      department: student.department?.name || '—',
    },
    graduatedAt: student.graduatedAt || null,
    cgpa: record.cgpa,
    totalCreditsEarned: record.earnedCredits,
    attemptedCredits: record.attemptedCredits,
    terms: sortTerms(terms),
  };
}

async function buildRegistrationSlipData(registrationId, client = prisma) {
  const registration = await client.semesterRegistration.findUnique({
    where: { id: registrationId },
    include: {
      student: {
        include: {
          user: { select: { id: true, name: true, institutionalEmail: true } },
          program: { select: { id: true, name: true, code: true } },
          department: { select: { id: true, name: true, code: true } },
        },
      },
      academicSemester: true,
      registrationCourse: {
        include: {
          course: { select: { id: true, code: true, title: true, credits: true } },
          section: {
            include: {
              instructor: { include: { user: { select: { name: true } } } },
            },
          },
        },
        orderBy: { addedAt: 'asc' },
      },
    },
  });

  if (!registration) throw new DocumentError('Registration not found.', 404);

  const courses = (registration.registrationCourse || []).map((row) => ({
    courseId: row.courseId,
    code: row.course?.code || '—',
    title: row.course?.title || '—',
    credits: row.course?.credits ?? 0,
    instructor: row.section?.instructor?.user?.name || 'TBA',
    sectionName: row.section?.name || null,
    sectionCode: row.section?.sectionCode || null,
    status: row.status || 'ENROLLED',
  }));
  const computedCredits = courses.reduce((sum, course) => sum + Number(course.credits || 0), 0);

  return {
    institution: INSTITUTION_NAME,
    documentType: 'REGISTRATION_SLIP',
    title: 'Course Registration Slip',
    generatedAt: new Date(),
    registration: {
      id: registration.id,
      status: registration.status,
      academicYear: registration.academicYear,
      registrationDate: registration.registrationDate,
      approvedAt: registration.approvedAt,
      rejectionReason: registration.rejectionReason,
      totalCredits: registration.totalCredits || computedCredits,
    },
    student: baseStudentData(registration.student),
    program: registration.student?.program || {},
    department: registration.student?.department || {},
    semester: {
      id: registration.academicSemester?.id || null,
      name: registration.academicSemester?.name || '—',
      type: registration.academicSemester?.type || null,
      year: registration.academicSemester?.year || null,
    },
    courses,
  };
}

async function buildMyRegistrationSlipData(userId, client = prisma) {
  const student = await client.student.findUnique({
    where: { userId },
    select: { id: true },
  });
  if (!student) throw new DocumentError('Student not found.', 404);

  const activeSemester = await client.academicSemester.findFirst({
    where: { isActive: true },
    select: { id: true },
  });
  if (!activeSemester) throw new DocumentError('No active semester registration found.', 404);

  const registration = await client.semesterRegistration.findUnique({
    where: {
      studentId_semesterId: {
        studentId: student.id,
        semesterId: activeSemester.id,
      },
    },
    select: { id: true },
  });
  if (!registration) throw new DocumentError('No registration slip is available for the active semester.', 404);

  return buildRegistrationSlipData(registration.id, client);
}

function documentLayout({ title, badge, subtitle, metaRows, bodyHtml, footerNote }) {
  const rows = (metaRows || [])
    .map(([label, value]) => `
      <div class="meta-item">
        <span>${escapeHtml(label)}</span>
        <strong>${escapeHtml(value ?? '—')}</strong>
      </div>`)
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — ${escapeHtml(INSTITUTION_NAME)}</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #17233b; background: #eef2f7; }
    .page { max-width: 880px; margin: 28px auto; background: #fff; border: 1px solid #d9e2ee; }
    .header { padding: 34px 42px 26px; border-bottom: 4px solid #075da8; }
    .institution { margin: 0 0 8px; font-size: 12px; letter-spacing: .18em; text-transform: uppercase; color: #65758b; font-weight: 700; }
    .title-row { display: flex; justify-content: space-between; gap: 24px; align-items: flex-start; }
    h1 { margin: 0; font-size: 30px; line-height: 1.15; }
    .subtitle { margin: 8px 0 0; color: #5f7088; }
    .badge { border: 1px solid #075da8; color: #075da8; border-radius: 999px; padding: 7px 12px; font-size: 11px; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; white-space: nowrap; }
    .meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; padding: 24px 42px; background: #f7faff; border-bottom: 1px solid #e3eaf3; }
    .meta-item span { display: block; font-size: 10px; font-weight: 800; letter-spacing: .12em; text-transform: uppercase; color: #75859c; margin-bottom: 5px; }
    .meta-item strong { font-size: 14px; }
    .content { padding: 28px 42px 36px; }
    h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .1em; color: #075da8; border-bottom: 1px solid #dbe5f1; padding-bottom: 8px; margin: 28px 0 14px; }
    h2:first-child { margin-top: 0; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th { text-align: left; font-size: 10px; letter-spacing: .1em; text-transform: uppercase; color: #71839a; padding: 9px 8px; border-bottom: 2px solid #dbe5f1; }
    td { padding: 9px 8px; border-bottom: 1px solid #e8eef5; vertical-align: top; }
    .num { text-align: center; white-space: nowrap; }
    .summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin: 0 0 8px; }
    .summary-card { border: 1px solid #dbe5f1; background: #f7faff; padding: 14px; }
    .summary-card span { display: block; font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: .1em; color: #71839a; margin-bottom: 6px; }
    .summary-card strong { font-size: 20px; }
    .empty { color: #71839a; font-size: 13px; padding: 14px 0; }
    .footer { padding: 18px 42px 26px; border-top: 1px solid #e3eaf3; color: #71839a; font-size: 11px; line-height: 1.55; }
    @media (max-width: 680px) {
      .page { margin: 0; border: 0; }
      .header, .meta, .content, .footer { padding-left: 20px; padding-right: 20px; }
      .meta, .summary { grid-template-columns: 1fr 1fr; }
      .title-row { flex-direction: column; }
    }
    @media print {
      body { background: #fff; }
      .page { margin: 0; border: 0; max-width: none; }
      .header, .meta, .content, .footer { padding-left: 0; padding-right: 0; }
    }
  </style>
</head>
<body>
  <main class="page">
    <header class="header">
      <p class="institution">${escapeHtml(INSTITUTION_NAME)}</p>
      <div class="title-row">
        <div>
          <h1>${escapeHtml(title)}</h1>
          <p class="subtitle">${escapeHtml(subtitle || '')}</p>
        </div>
        <span class="badge">${escapeHtml(badge)}</span>
      </div>
    </header>
    <section class="meta">${rows}</section>
    <section class="content">${bodyHtml}</section>
    <footer class="footer">
      ${escapeHtml(footerNote)}<br />
      Generated on ${escapeHtml(formatDate(new Date()))} from the student information system.
    </footer>
  </main>
</body>
</html>`;
}

function studentMetaRows(data) {
  return [
    ['Student', data.student?.name],
    ['Student ID', data.student?.studentId],
    ['Institutional email', data.student?.email],
    ['Program', data.program?.name || data.degree?.program],
    ['Department', data.department?.name || data.degree?.department],
    ['Status', data.student?.status],
  ];
}

function coursesTable(courses, { includeStatus = false } = {}) {
  if (!courses?.length) return '<p class="empty">No courses recorded.</p>';
  const headers = ['Code', 'Course title', 'Credits', 'Grade', ...(includeStatus ? ['Status'] : [])];
  const rows = courses.map((course) => `
    <tr>
      <td><strong>${escapeHtml(course.code)}</strong></td>
      <td>${escapeHtml(course.title)}</td>
      <td class="num">${escapeHtml(course.credits ?? 0)}</td>
      <td class="num">${escapeHtml(course.grade ?? '—')}</td>
      ${includeStatus ? `<td>${escapeHtml(course.status || (course.passed ? 'Passed' : '—'))}</td>` : ''}
    </tr>`).join('');
  return `<table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>`;
}

function renderAcademicRecordDocument(data) {
  const summary = `
    <div class="summary">
      <div class="summary-card"><span>Cumulative GPA</span><strong>${escapeHtml(formatGpa(data.cgpa))}</strong></div>
      <div class="summary-card"><span>Credits earned</span><strong>${escapeHtml(data.earnedCredits ?? 0)}</strong></div>
      <div class="summary-card"><span>Credits attempted</span><strong>${escapeHtml(data.attemptedCredits ?? 0)}</strong></div>
    </div>`;
  const terms = (data.terms || []).map((term) => `
    <h2>${escapeHtml(term.label)}${term.semesterGPA != null ? ` · GPA ${escapeHtml(formatGpa(term.semesterGPA))}` : ''}</h2>
    ${coursesTable(term.courses, { includeStatus: true })}`).join('');

  return documentLayout({
    title: data.title,
    badge: 'Unofficial',
    subtitle: 'Live academic record generated from completed and attempted coursework.',
    metaRows: studentMetaRows(data),
    bodyHtml: `${summary}${terms || '<p class="empty">No academic record entries yet.</p>'}`,
    footerNote: 'This is an unofficial academic record. The official transcript is issued after graduation by the Office of the Registrar.',
  });
}

function renderTranscriptDocument(data) {
  const summary = `
    <div class="summary">
      <div class="summary-card"><span>Cumulative GPA</span><strong>${escapeHtml(formatGpa(data.cgpa))}</strong></div>
      <div class="summary-card"><span>Credits earned</span><strong>${escapeHtml(data.totalCreditsEarned ?? data.earnedCredits ?? 0)}</strong></div>
      <div class="summary-card"><span>Graduated</span><strong>${escapeHtml(formatDate(data.graduatedAt))}</strong></div>
    </div>`;
  const terms = (data.terms || []).map((term) => `
    <h2>${escapeHtml(term.label)}${term.semesterGPA != null ? ` · GPA ${escapeHtml(formatGpa(term.semesterGPA))}` : ''}</h2>
    ${coursesTable(term.courses)}`).join('');

  return documentLayout({
    title: data.title,
    badge: 'Official',
    subtitle: `${data.degree?.program || ''} · ${data.degree?.degreeLevel || ''}`.trim(),
    metaRows: studentMetaRows(data),
    bodyHtml: `${summary}${terms || '<p class="empty">No completed coursework recorded.</p>'}`,
    footerNote: 'This official transcript was generated from the student information system. For verification, contact the Office of the Registrar.',
  });
}

function renderRegistrationSlipDocument(data) {
  const courses = (data.courses || []).map((course) => ({
    ...course,
    grade: course.sectionCode || course.sectionName || 'TBA',
  }));
  const body = `
    <h2>Registered courses</h2>
    ${courses.length ? `<table>
      <thead><tr><th>Code</th><th>Course title</th><th>Instructor</th><th>Section</th><th class="num">Credits</th><th>Status</th></tr></thead>
      <tbody>${courses.map((course) => `
        <tr>
          <td><strong>${escapeHtml(course.code)}</strong></td>
          <td>${escapeHtml(course.title)}</td>
          <td>${escapeHtml(course.instructor || 'TBA')}</td>
          <td>${escapeHtml(course.sectionName ? `Sec ${course.sectionName}` : 'TBA')}</td>
          <td class="num">${escapeHtml(course.credits ?? 0)}</td>
          <td>${escapeHtml(course.status || 'ENROLLED')}</td>
        </tr>`).join('')}
      </tbody>
    </table>` : '<p class="empty">No courses on this registration slip.</p>'}
    <h2>Registration summary</h2>
    <p>Total credits: <strong>${escapeHtml(data.registration?.totalCredits ?? 0)}</strong> · Status: <strong>${escapeHtml(data.registration?.status || '—')}</strong></p>
    ${data.registration?.rejectionReason ? `<p>Rejection reason: ${escapeHtml(data.registration.rejectionReason)}</p>` : ''}`;

  return documentLayout({
    title: data.title,
    badge: data.registration?.status || 'Registration',
    subtitle: `${data.semester?.name || ''} · ${data.registration?.academicYear || ''}`.trim(),
    metaRows: [
      ['Student', data.student?.name],
      ['Student ID', data.student?.studentId],
      ['Program', data.program?.name],
      ['Semester', data.semester?.name],
      ['Registration date', formatDate(data.registration?.registrationDate)],
      ['Approved', data.registration?.approvedAt ? formatDate(data.registration.approvedAt) : '—'],
    ],
    bodyHtml: body,
    footerNote: 'Keep this slip for your records. Enrollment becomes effective only when the registration status is APPROVED.',
  });
}

async function buildAdmissionLetterData(applicationId, client = prisma) {
  const application = await client.admissionApplication.findUnique({
    where: { id: applicationId },
    include: {
      program: {
        select: {
          id: true,
          name: true,
          code: true,
          degreeLevel: true,
          department: { select: { id: true, name: true, code: true } },
        },
      },
      academicSemester: { select: { id: true, name: true, type: true, year: true } },
    },
  });
  if (!application) throw new DocumentError('Admission application not found.', 404);

  const student = await client.student.findFirst({
    where: { admissionId: application.id },
    include: {
      user: { select: { id: true, name: true, institutionalEmail: true } },
    },
  });
  if (!student) {
    throw new DocumentError('An admission letter is available only after the application is accepted and a student account is created.', 409);
  }

  return {
    institution: INSTITUTION_NAME,
    documentType: 'ADMISSION_LETTER',
    title: 'Admission Letter',
    generatedAt: new Date(),
    application: {
      id: application.id,
      applicationNumber: application.applicationNumber,
      status: application.status,
      reviewedAt: application.reviewedAt,
      applicantName: `${application.firstName || ''} ${application.lastName || ''}`.trim(),
      email: application.email,
      phone: application.phone,
    },
    student: baseStudentData(student),
    program: application.program || {},
    department: application.program?.department || {},
    semester: {
      id: application.academicSemester?.id || null,
      name: application.academicSemester?.name || '—',
      type: application.academicSemester?.type || null,
      year: application.academicSemester?.year || null,
    },
  };
}

function renderAdmissionLetterDocument(data) {
  const applicantName = data.student?.name || data.application?.applicantName || 'Student';
  const programName = data.program?.name || 'the admitted programme';
  const intake = data.semester?.name && data.semester.name !== '—'
    ? data.semester.name
    : 'the upcoming intake';
  const body = `
    <p>Dear ${escapeHtml(applicantName)},</p>
    <p>Congratulations! New Generation University College is pleased to offer you admission to <strong>${escapeHtml(programName)}</strong> for <strong>${escapeHtml(intake)}</strong>.</p>
    <p>Your student account has been created with student ID <strong>${escapeHtml(data.student?.studentId || '—')}</strong> and institutional email <strong>${escapeHtml(data.student?.email || '—')}</strong>. Your temporary password will be provided separately by the registrar's office. Please sign in and change it immediately, then complete your first-semester course registration during the registration window.</p>
    <p>Keep this letter with your admission documents. If any detail above is incorrect, contact the Office of the Registrar with your application number <strong>${escapeHtml(data.application?.applicationNumber || '—')}</strong>.</p>
    <p>We look forward to welcoming you to New Generation University College.</p>
    <p style="margin-top:28px;">Office of the Registrar<br />${escapeHtml(INSTITUTION_NAME)}</p>`;

  return documentLayout({
    title: data.title,
    badge: 'Admitted',
    subtitle: `${data.program?.name || ''} · ${data.semester?.name || ''}`.trim(),
    metaRows: [
      ['Applicant', applicantName],
      ['Application no.', data.application?.applicationNumber],
      ['Student ID', data.student?.studentId],
      ['Institutional email', data.student?.email],
      ['Program', data.program?.name],
      ['Intake', data.semester?.name],
    ],
    bodyHtml: body,
    footerNote: 'This letter confirms admission and account creation only. It does not contain the temporary password, which is issued separately once by the registrar.',
  });
}

function safeFilenamePart(value) {
  return String(value || 'document')
    .replace(/[^a-zA-Z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'document';
}

function documentFilename(kind, data) {
  const studentId = safeFilenamePart(data?.student?.studentId || 'student');
  const semester = data?.semester?.name ? `-${safeFilenamePart(data.semester.name)}` : '';
  if (kind === 'admission-letter') {
    return `NGU-admission-letter-${safeFilenamePart(data?.student?.studentId || data?.application?.applicationNumber || 'applicant')}.html`;
  }
  if (kind === 'transcript') return `NGU-transcript-${studentId}.html`;
  if (kind === 'registration-slip') return `NGU-registration-slip-${studentId}${semester}.html`;
  return `NGU-academic-record-${studentId}.html`;
}

module.exports = {
  DocumentError,
  INSTITUTION_NAME,
  escapeHtml,
  formatDate,
  formatGpa,
  buildAcademicRecordData,
  buildTranscriptData,
  buildRegistrationSlipData,
  buildMyRegistrationSlipData,
  buildAdmissionLetterData,
  renderAcademicRecordDocument,
  renderTranscriptDocument,
  renderRegistrationSlipDocument,
  renderAdmissionLetterDocument,
  documentFilename,
  safeFilenamePart,
};
