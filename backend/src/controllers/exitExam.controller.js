const { asyncHandler } = require('../utils/asyncHandler');
const exitExamService = require('../services/exitExam.service');

const recordExitExam = asyncHandler(async (req, res) => {
  const { studentId, examName, examDate, score, maxScore, passed, status, attemptNumber, notes } = req.body || {};
  if (!studentId) {
    return res.status(400).json({ success: false, message: 'studentId is required' });
  }
  const record = await exitExamService.recordExitExam({
    studentId,
    recordedById: req.user.id,
    examName,
    examDate,
    score,
    maxScore,
    passed,
    status,
    attemptNumber,
    notes,
  });
  return res.status(201).json({ success: true, data: record });
});

const listExitExamRecords = asyncHandler(async (req, res) => {
  const { studentId, status, limit } = req.query;
  const records = await exitExamService.listExitExamRecords({ studentId, status, limit });
  return res.status(200).json({ success: true, data: records, count: records.length });
});

const getMyExitExamStatus = asyncHandler(async (req, res) => {
  const data = await exitExamService.getStudentExitExamByUserId(req.user.id);
  return res.status(200).json({ success: true, data });
});

module.exports = {
  recordExitExam,
  listExitExamRecords,
  getMyExitExamStatus,
};
