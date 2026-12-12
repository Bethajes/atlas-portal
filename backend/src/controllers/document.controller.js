const prisma = require('../services/prisma');
const logAction = require('../utils/audit');
const {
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
} = require('../services/document.service');

function handleDocumentError(res, error, fallbackMessage) {
  const statusCode = error.statusCode || error.status || 500;
  if (statusCode >= 500) console.error('Document generation error:', error);
  return res.status(statusCode).json({
    success: false,
    message: statusCode >= 500 ? fallbackMessage : error.message,
  });
}

function sendHtmlDocument(res, html, filename) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).send(html);
}

async function getOwnStudentId(req, res) {
  const student = await prisma.student.findUnique({
    where: { userId: req.user.id },
    select: { id: true },
  });
  if (!student) {
    res.status(404).json({ success: false, message: 'Student not found' });
    return null;
  }
  return student.id;
}

const downloadMyAcademicRecordDocument = async (req, res) => {
  try {
    const studentId = await getOwnStudentId(req, res);
    if (!studentId) return;
    const data = await buildAcademicRecordData(studentId);
    await logAction(req.user.id, 'DOWNLOAD_ACADEMIC_RECORD', 'StudentDocument', {
      studentId: data.student.id,
      studentNumber: data.student.studentId,
    });
    return sendHtmlDocument(
      res,
      renderAcademicRecordDocument(data),
      documentFilename('academic-record', data),
    );
  } catch (error) {
    return handleDocumentError(res, error, 'Server error while generating academic record');
  }
};

const downloadMyTranscriptDocument = async (req, res) => {
  try {
    const studentId = await getOwnStudentId(req, res);
    if (!studentId) return;
    const data = await buildTranscriptData(studentId);
    await logAction(req.user.id, 'DOWNLOAD_TRANSCRIPT', 'StudentDocument', {
      studentId: data.student.id,
      studentNumber: data.student.studentId,
    });
    return sendHtmlDocument(
      res,
      renderTranscriptDocument(data),
      documentFilename('transcript', data),
    );
  } catch (error) {
    return handleDocumentError(res, error, 'Server error while generating transcript');
  }
};

const downloadStudentAcademicRecordDocument = async (req, res) => {
  try {
    const data = await buildAcademicRecordData(req.params.studentId);
    await logAction(req.user.id, 'DOWNLOAD_STUDENT_ACADEMIC_RECORD', 'StudentDocument', {
      studentId: data.student.id,
      studentNumber: data.student.studentId,
    });
    return sendHtmlDocument(
      res,
      renderAcademicRecordDocument(data),
      documentFilename('academic-record', data),
    );
  } catch (error) {
    return handleDocumentError(res, error, 'Server error while generating academic record');
  }
};

const downloadStudentTranscriptDocument = async (req, res) => {
  try {
    const data = await buildTranscriptData(req.params.studentId);
    await logAction(req.user.id, 'DOWNLOAD_STUDENT_TRANSCRIPT', 'StudentDocument', {
      studentId: data.student.id,
      studentNumber: data.student.studentId,
    });
    return sendHtmlDocument(
      res,
      renderTranscriptDocument(data),
      documentFilename('transcript', data),
    );
  } catch (error) {
    return handleDocumentError(res, error, 'Server error while generating transcript');
  }
};

const downloadMyRegistrationSlipDocument = async (req, res) => {
  try {
    const data = await buildMyRegistrationSlipData(req.user.id);
    await logAction(req.user.id, 'DOWNLOAD_REGISTRATION_SLIP', 'RegistrationDocument', {
      registrationId: data.registration.id,
      studentId: data.student.id,
      studentNumber: data.student.studentId,
    });
    return sendHtmlDocument(
      res,
      renderRegistrationSlipDocument(data),
      documentFilename('registration-slip', data),
    );
  } catch (error) {
    return handleDocumentError(res, error, 'Server error while generating registration slip');
  }
};

const downloadRegistrationSlipDocument = async (req, res) => {
  try {
    const data = await buildRegistrationSlipData(req.params.id);
    await logAction(req.user.id, 'DOWNLOAD_REGISTRATION_SLIP', 'RegistrationDocument', {
      registrationId: data.registration.id,
      studentId: data.student.id,
      studentNumber: data.student.studentId,
    });
    return sendHtmlDocument(
      res,
      renderRegistrationSlipDocument(data),
      documentFilename('registration-slip', data),
    );
  } catch (error) {
    return handleDocumentError(res, error, 'Server error while generating registration slip');
  }
};

const downloadAdmissionLetterDocument = async (req, res) => {
  try {
    const data = await buildAdmissionLetterData(req.params.id);
    await logAction(req.user.id, 'DOWNLOAD_ADMISSION_LETTER', 'AdmissionDocument', {
      applicationId: data.application.id,
      applicationNumber: data.application.applicationNumber,
      studentNumber: data.student.studentId,
    });
    return sendHtmlDocument(
      res,
      renderAdmissionLetterDocument(data),
      documentFilename('admission-letter', data),
    );
  } catch (error) {
    return handleDocumentError(res, error, 'Server error while generating admission letter');
  }
};

module.exports = {
  downloadMyAcademicRecordDocument,
  downloadMyTranscriptDocument,
  downloadStudentAcademicRecordDocument,
  downloadStudentTranscriptDocument,
  downloadMyRegistrationSlipDocument,
  downloadRegistrationSlipDocument,
  downloadAdmissionLetterDocument,
};
