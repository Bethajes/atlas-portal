const express = require('express');
const router = express.Router();
const { authenticateToken: protect } = require('../middleware/auth.middleware');
const { allowRoles } = require('../middleware/role.middleware');
const { requireRegistrarPermission } = require('../middleware/registrarPermission.middleware');
const {
  initiateUnifiedPayment,
  getUnifiedPaymentStatus,
  awashWebhook,
  initializeChapaPayment,
  chapaWebhook,
  getPaymentStatus,
  initiatePayment,
  verifyPayment,
  paymentWebhook,
  getMyInvoices,
  uploadProof,
  getMyPayments,
  getAllPayments,
  getAllPaymentsAdmin,
  getPaymentDetail,
  approvePayment,
  rejectPayment,
  reversePaymentHandler,
  providerVerifyPayment,
  generateInvoices,
  applyDiscountEndpoint,
} = require('../controllers/payment.controller');

const upload = require('../utils/upload');

// ─── Student invoice-backed payments ─────────────────────────
// Creates/reuses the semester invoice and a pending payment reference. No
// payment becomes verified from this route.
router.post('/initiate', protect, allowRoles('STUDENT'), initiatePayment);
router.get('/my-invoices', protect, allowRoles('STUDENT'), getMyInvoices);
router.post('/upload-proof', protect, allowRoles('STUDENT'), upload.single('proof'), uploadProof);
router.get('/my-payments', protect, allowRoles('STUDENT'), getMyPayments);

// ─── Student provider checkout (unlinked intents) ────────────
// Used by the ArifPay/Awash checkout page. It cannot settle an invoice.
router.post('/provider/initiate', protect, allowRoles('STUDENT'), initiateUnifiedPayment);
router.get('/provider/status/:reference', protect, allowRoles('STUDENT'), getUnifiedPaymentStatus);

// ─── Chapa card checkout ─────────────────────────────────────
router.post('/initialize', protect, allowRoles('STUDENT'), initializeChapaPayment);
router.get('/chapa/status/:tx_ref', protect, allowRoles('STUDENT'), getPaymentStatus);

// ─── Provider webhooks (public, signature-verified) ──────────
// Aliases support the existing /api/webhooks mount without trusting the body.
router.post('/webhook', chapaWebhook);
router.post('/chapa/webhook', chapaWebhook);
router.post('/awash', awashWebhook);
router.post('/awash/webhook', awashWebhook);

// ─── Disabled legacy entry points ────────────────────────────
// These return 410 and perform no database writes. The legacy webhook is also
// reachable through the historical /api/pay and /api/webhooks mounts.
router.post('/verify', protect, allowRoles('STUDENT'), verifyPayment);
router.post('/legacy-webhook', paymentWebhook);

// ─── Finance review and reconciliation ───────────────────────
router.get('/', protect, requireRegistrarPermission('finance.view'), getAllPayments);
router.get(
  '/admin/payments',
  protect,
  requireRegistrarPermission('finance.view'),
  getAllPaymentsAdmin
);
router.get(
  '/admin/payments/:id',
  protect,
  requireRegistrarPermission('finance.view'),
  getPaymentDetail
);
router.put(
  '/admin/payments/:id/approve',
  protect,
  requireRegistrarPermission('finance.manage'),
  approvePayment
);
router.put(
  '/admin/payments/:id/reject',
  protect,
  requireRegistrarPermission('finance.manage'),
  rejectPayment
);
router.post(
  '/admin/payments/:id/reverse',
  protect,
  requireRegistrarPermission('finance.manage'),
  reversePaymentHandler
);
router.post(
  '/admin/payments/:id/provider-verify',
  protect,
  requireRegistrarPermission('finance.manage'),
  providerVerifyPayment
);

// ─── Invoice management ──────────────────────────────────────
router.post(
  '/admin/invoices/generate',
  protect,
  requireRegistrarPermission('finance.manage'),
  generateInvoices
);
router.put(
  '/admin/invoices/:id/discount',
  protect,
  requireRegistrarPermission('finance.manage'),
  applyDiscountEndpoint
);

module.exports = router;
