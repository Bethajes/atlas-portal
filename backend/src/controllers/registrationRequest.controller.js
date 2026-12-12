const asyncHandler = require('../utils/asyncHandler');
const svc = require('../services/registrationRequest.service');

const createLateRegistrationRequest = asyncHandler(async (req, res) => {
  const data = await svc.createLateRegistrationRequest({
    userId: req.user.id,
    semesterId: req.body?.semesterId,
    reason: req.body?.reason,
  });
  res.status(201).json({ success: true, data });
});

const listMyLateRegistrationRequests = asyncHandler(async (req, res) => {
  const data = await svc.listMyLateRegistrationRequests(req.user.id);
  res.status(200).json({ success: true, data, count: data.length });
});

const listLateRegistrationRequests = asyncHandler(async (req, res) => {
  const data = await svc.listLateRegistrationRequests(req.query || {});
  res.status(200).json({ success: true, data, count: data.length });
});

const reviewLateRegistrationRequest = asyncHandler(async (req, res) => {
  const data = await svc.reviewLateRegistrationRequest({
    requestId: req.params.id,
    reviewerId: req.user.id,
    status: req.body?.status,
    reviewNote: req.body?.reviewNote,
  });
  res.status(200).json({ success: true, data });
});

const createCourseChangeRequest = asyncHandler(async (req, res) => {
  const data = await svc.createCourseChangeRequest({
    userId: req.user.id,
    semesterId: req.body?.semesterId,
    courseId: req.body?.courseId,
    sectionId: req.body?.sectionId,
    type: req.body?.type,
    reason: req.body?.reason,
  });
  res.status(201).json({ success: true, data });
});

const listMyCourseChangeRequests = asyncHandler(async (req, res) => {
  const data = await svc.listMyCourseChangeRequests(req.user.id);
  res.status(200).json({ success: true, data, count: data.length });
});

const listCourseChangeRequests = asyncHandler(async (req, res) => {
  const data = await svc.listCourseChangeRequests(req.query || {});
  res.status(200).json({ success: true, data, count: data.length });
});

const reviewCourseChangeRequest = asyncHandler(async (req, res) => {
  const data = await svc.reviewCourseChangeRequest({
    requestId: req.params.id,
    reviewerId: req.user.id,
    status: req.body?.status,
    reviewNote: req.body?.reviewNote,
  });
  res.status(200).json({ success: true, data });
});

module.exports = {
  createLateRegistrationRequest,
  listMyLateRegistrationRequests,
  listLateRegistrationRequests,
  reviewLateRegistrationRequest,
  createCourseChangeRequest,
  listMyCourseChangeRequests,
  listCourseChangeRequests,
  reviewCourseChangeRequest,
};
