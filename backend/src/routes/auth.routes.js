const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middleware/auth.middleware');
const {
  login,
  getMe,
  refreshToken,
  forgotPassword,
  resetPassword,
  changePassword,
} = require('../controllers/auth.controller');

// Self-registration is disabled. Student accounts are created only when the
// registrar accepts an admission application (POST /api/registrar/admissions/apply).
router.post('/register', (req, res) => {
  res.status(403).json({
    success: false,
    message: 'Self-registration is disabled. Submit an admission application at /apply.',
  });
});
router.post('/login', login);
router.post('/change-password', authenticateToken, changePassword);
router.post('/refresh-token', refreshToken);
router.post('/forgot-password', forgotPassword);
router.post('/reset-password/:token', resetPassword);
router.get('/me', authenticateToken, getMe);

module.exports = router;
