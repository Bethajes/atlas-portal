const { asyncHandler } = require('../utils/asyncHandler');
const warningService = require('../services/warning.service');

const issueWarning = asyncHandler(async (req, res) => {
  const { studentId, semesterId, type, severity, title, message } = req.body || {};
  if (!studentId) {
    return res.status(400).json({ success: false, message: 'studentId is required' });
  }
  const warning = await warningService.issueWarning({
    studentId,
    issuedById: req.user.id,
    semesterId,
    type,
    severity,
    title,
    message,
  });
  return res.status(201).json({ success: true, data: warning });
});

const listWarnings = asyncHandler(async (req, res) => {
  const { studentId, status, type, limit } = req.query;
  const warnings = await warningService.listWarnings({ studentId, status, type, limit });
  return res.status(200).json({ success: true, data: warnings, count: warnings.length });
});

const getMyWarnings = asyncHandler(async (req, res) => {
  const warnings = await warningService.getStudentWarningsByUserId(req.user.id);
  return res.status(200).json({ success: true, data: warnings, count: warnings.length });
});

const acknowledgeWarning = asyncHandler(async (req, res) => {
  const warning = await warningService.acknowledgeWarning({
    warningId: req.params.id,
    userId: req.user.id,
  });
  return res.status(200).json({ success: true, data: warning });
});

const resolveWarning = asyncHandler(async (req, res) => {
  const warning = await warningService.resolveWarning({
    warningId: req.params.id,
    resolvedById: req.user.id,
    resolutionNotes: req.body?.resolutionNotes,
  });
  return res.status(200).json({ success: true, data: warning });
});

module.exports = {
  issueWarning,
  listWarnings,
  getMyWarnings,
  acknowledgeWarning,
  resolveWarning,
};
