const asyncHandler = require('../utils/asyncHandler');
const deficiencyService = require('../services/deficiency.service');
const prisma = require('../services/prisma');

const getMyDeficiencies = asyncHandler(async (req, res) => {
  const student = await prisma.student.findUnique({ where: { userId: req.user.id }, select: { id: true } });
  if (!student) return res.status(404).json({ success: false, message: 'Student record not found' });
  const report = await deficiencyService.getStudentDeficiencyReport(student.id);
  return res.status(200).json({ success: true, data: report });
});

const getStudentDeficiencies = asyncHandler(async (req, res) => {
  const report = await deficiencyService.getStudentDeficiencyReport(req.params.studentId);
  return res.status(200).json({ success: true, data: report });
});

const listDeficiencyReports = asyncHandler(async (req, res) => {
  const reports = await deficiencyService.listDeficiencyReports(req.query || {});
  return res.status(200).json({ success: true, data: reports, count: reports.length });
});

module.exports = { getMyDeficiencies, getStudentDeficiencies, listDeficiencyReports };
