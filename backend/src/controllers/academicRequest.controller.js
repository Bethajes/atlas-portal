const asyncHandler = require('../utils/asyncHandler');
const transferService = require('../services/transfer.service');
const withdrawalService = require('../services/withdrawal.service');
const readmissionService = require('../services/readmission.service');
const {
  DOCUMENT_CATEGORIES,
  registerDocument,
} = require('../services/documentAsset.service');

// ── Student: department transfer ────────────────────────────────────────────
const submitTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.submitTransferRequest({
    userId: req.user.id,
    toDepartmentId: req.body?.toDepartmentId,
    toProgramId: req.body?.toProgramId,
    semester: req.body?.semester,
    academicYear: req.body?.academicYear,
    reason: req.body?.reason,
  });
  res.status(201).json({ success: true, data });
});

const listMyTransfers = asyncHandler(async (req, res) => {
  const data = await transferService.listMyTransferRequests(req.user.id);
  res.status(200).json({ success: true, data, count: data.length });
});

const getMyTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.getMyTransferRequest(req.user.id, req.params.id);
  res.status(200).json({ success: true, data });
});

const cancelMyTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.cancelTransferRequest({
    userId: req.user.id,
    requestId: req.params.id,
    reason: req.body?.reason,
  });
  res.status(200).json({ success: true, data });
});

// ── Student: withdrawal ─────────────────────────────────────────────────────
const submitWithdrawal = asyncHandler(async (req, res) => {
  const uploadedUrl = req.file ? `/uploads/withdrawals/${req.file.filename}` : undefined;
  const data = await withdrawalService.submitWithdrawalRequest({
    userId: req.user.id,
    type: req.body?.type,
    reason: req.body?.reason,
    // Only a file uploaded in this request may be attached. A client-supplied
    // URL could otherwise claim another student's document.
    supportingDocumentUrl: uploadedUrl,
    effectiveDate: req.body?.effectiveDate,
    expectedReturnDate: req.body?.expectedReturnDate,
  });
  if (uploadedUrl && data?.id) {
    try {
      await registerDocument({
        storagePath: uploadedUrl,
        category: DOCUMENT_CATEGORIES.WITHDRAWAL_DOCUMENT,
        ownerUserId: req.user.id,
        studentId: data.studentId,
        entityType: 'WithdrawalRequest',
        entityId: data.id,
        uploadedBy: req.user.id,
        mimeType: req.file?.mimetype,
        sizeBytes: req.file?.size,
      });
    } catch (documentError) {
      console.error('Withdrawal document registration failed:', documentError.message);
    }
  }
  res.status(201).json({ success: true, data });
});

const listMyWithdrawals = asyncHandler(async (req, res) => {
  const data = await withdrawalService.listMyWithdrawalRequests(req.user.id);
  res.status(200).json({ success: true, data, count: data.length });
});

const getMyWithdrawal = asyncHandler(async (req, res) => {
  const data = await withdrawalService.getMyWithdrawalRequest(req.user.id, req.params.id);
  res.status(200).json({ success: true, data });
});

const cancelMyWithdrawal = asyncHandler(async (req, res) => {
  const data = await withdrawalService.cancelWithdrawalRequest({
    userId: req.user.id,
    requestId: req.params.id,
    reason: req.body?.reason,
  });
  res.status(200).json({ success: true, data });
});

// ── Student: readmission ────────────────────────────────────────────────────
const submitReadmission = asyncHandler(async (req, res) => {
  const data = await readmissionService.submitReadmissionRequest({
    userId: req.user.id,
    targetDepartmentId: req.body?.targetDepartmentId,
    targetProgramId: req.body?.targetProgramId,
    reason: req.body?.reason,
    academicYear: req.body?.academicYear,
    semester: req.body?.semester,
  });
  res.status(201).json({ success: true, data });
});

const listMyReadmissions = asyncHandler(async (req, res) => {
  const data = await readmissionService.listMyReadmissionRequests(req.user.id);
  res.status(200).json({ success: true, data, count: data.length });
});

const getMyReadmission = asyncHandler(async (req, res) => {
  const data = await readmissionService.getMyReadmissionRequest(req.user.id, req.params.id);
  res.status(200).json({ success: true, data });
});

const cancelMyReadmission = asyncHandler(async (req, res) => {
  const data = await readmissionService.cancelReadmissionRequest({
    userId: req.user.id,
    requestId: req.params.id,
    reason: req.body?.reason,
  });
  res.status(200).json({ success: true, data });
});

// ── Registrar/admin: transfer ───────────────────────────────────────────────
const listTransfers = asyncHandler(async (req, res) => {
  const data = await transferService.listTransferRequests(req.query || {});
  res.status(200).json({ success: true, data, count: data.length });
});

const getTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.getTransferRequest(req.params.id);
  res.status(200).json({ success: true, data });
});

const reviewTransferCurrentDepartment = asyncHandler(async (req, res) => {
  const data = await transferService.reviewCurrentDepartment({
    requestId: req.params.id,
    reviewerId: req.user.id,
    decision: req.body?.decision,
    comments: req.body?.comments ?? req.body?.note,
  });
  res.status(200).json({ success: true, data });
});

const reviewTransferReceivingDepartment = asyncHandler(async (req, res) => {
  const data = await transferService.reviewReceivingDepartment({
    requestId: req.params.id,
    reviewerId: req.user.id,
    decision: req.body?.decision,
    comments: req.body?.comments ?? req.body?.note,
  });
  res.status(200).json({ success: true, data });
});

const getTransferEquivalencyCandidates = asyncHandler(async (req, res) => {
  const data = await transferService.getEquivalencyCandidates(req.params.id);
  res.status(200).json({ success: true, data });
});

const evaluateTransferEquivalencies = asyncHandler(async (req, res) => {
  const data = await transferService.evaluateCourseEquivalencies({
    requestId: req.params.id,
    reviewerId: req.user.id,
    equivalencies: req.body?.equivalencies,
    comments: req.body?.comments ?? req.body?.note,
  });
  res.status(200).json({ success: true, data });
});

const decideTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.decideTransfer({
    requestId: req.params.id,
    reviewerId: req.user.id,
    decision: req.body?.decision,
    note: req.body?.note,
  });
  res.status(200).json({ success: true, data });
});

const finalizeTransfer = asyncHandler(async (req, res) => {
  const data = await transferService.finalizeTransfer({
    requestId: req.params.id,
    finalizedById: req.user.id,
  });
  res.status(200).json({ success: true, data });
});

// ── Registrar/admin: withdrawal ─────────────────────────────────────────────
const listWithdrawals = asyncHandler(async (req, res) => {
  const data = await withdrawalService.listWithdrawalRequests(req.query || {});
  res.status(200).json({ success: true, data, count: data.length });
});

const getWithdrawal = asyncHandler(async (req, res) => {
  const data = await withdrawalService.getWithdrawalRequest(req.params.id);
  res.status(200).json({ success: true, data });
});

const reviewWithdrawalDepartment = asyncHandler(async (req, res) => {
  const data = await withdrawalService.reviewWithdrawalDepartment({
    requestId: req.params.id,
    reviewerId: req.user.id,
    decision: req.body?.decision,
    note: req.body?.note,
  });
  res.status(200).json({ success: true, data });
});

const reviewWithdrawalClearance = asyncHandler(async (req, res) => {
  const data = await withdrawalService.reviewWithdrawalClearance({
    requestId: req.params.id,
    reviewerId: req.user.id,
    status: req.body?.status,
    note: req.body?.note,
  });
  res.status(200).json({ success: true, data });
});

const decideWithdrawal = asyncHandler(async (req, res) => {
  const data = await withdrawalService.decideWithdrawal({
    requestId: req.params.id,
    reviewerId: req.user.id,
    decision: req.body?.decision,
    note: req.body?.note,
  });
  res.status(200).json({ success: true, data });
});

// ── Registrar/admin: readmission ────────────────────────────────────────────
const listReadmissions = asyncHandler(async (req, res) => {
  const data = await readmissionService.listReadmissionRequests(req.query || {});
  res.status(200).json({ success: true, data, count: data.length });
});

const getReadmission = asyncHandler(async (req, res) => {
  const data = await readmissionService.getReadmissionRequest(req.params.id);
  res.status(200).json({ success: true, data });
});

const verifyReadmission = asyncHandler(async (req, res) => {
  const data = await readmissionService.verifyReadmissionRecords({
    requestId: req.params.id,
    reviewerId: req.user.id,
    note: req.body?.note,
  });
  res.status(200).json({ success: true, data });
});

const reviewReadmissionDepartment = asyncHandler(async (req, res) => {
  const data = await readmissionService.reviewReadmissionDepartment({
    requestId: req.params.id,
    reviewerId: req.user.id,
    decision: req.body?.decision,
    note: req.body?.note,
  });
  res.status(200).json({ success: true, data });
});

const reviewReadmissionClearance = asyncHandler(async (req, res) => {
  const data = await readmissionService.reviewReadmissionClearance({
    requestId: req.params.id,
    reviewerId: req.user.id,
    status: req.body?.status,
    note: req.body?.note,
  });
  res.status(200).json({ success: true, data });
});

const decideReadmission = asyncHandler(async (req, res) => {
  const data = await readmissionService.decideReadmission({
    requestId: req.params.id,
    reviewerId: req.user.id,
    decision: req.body?.decision,
    note: req.body?.note,
  });
  res.status(200).json({ success: true, data });
});

module.exports = {
  submitTransfer,
  listMyTransfers,
  getMyTransfer,
  cancelMyTransfer,
  submitWithdrawal,
  listMyWithdrawals,
  getMyWithdrawal,
  cancelMyWithdrawal,
  submitReadmission,
  listMyReadmissions,
  getMyReadmission,
  cancelMyReadmission,
  listTransfers,
  getTransfer,
  reviewTransferCurrentDepartment,
  reviewTransferReceivingDepartment,
  getTransferEquivalencyCandidates,
  evaluateTransferEquivalencies,
  decideTransfer,
  finalizeTransfer,
  listWithdrawals,
  getWithdrawal,
  reviewWithdrawalDepartment,
  reviewWithdrawalClearance,
  decideWithdrawal,
  listReadmissions,
  getReadmission,
  verifyReadmission,
  reviewReadmissionDepartment,
  reviewReadmissionClearance,
  decideReadmission,
};
