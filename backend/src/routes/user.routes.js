const express = require('express');
const router = express.Router();
const {
  getMyNotifications,
  getMyUnreadNotificationCount,
  markRead,
  markAllRead,
  getMyNotificationPreferences,
  updateMyNotificationPreferences,
  sendUserNotification,
} = require('../controllers/user.controller');
const { protect, authorizeRoles } = require('../middleware/auth.middleware');
const { requireRegistrarPermission } = require('../middleware/registrarPermission.middleware');

router.use(protect);

router.get('/notifications', getMyNotifications);
router.get('/notifications/unread-count', getMyUnreadNotificationCount);
router.get('/notifications/preferences', getMyNotificationPreferences);
router.put('/notifications/preferences', updateMyNotificationPreferences);
router.post('/notifications', authorizeRoles('INSTRUCTOR', 'ADMIN', 'REGISTRAR'), requireRegistrarPermission('notifications.send', { allowNonRegistrar: true }), sendUserNotification);
router.put('/notifications/read-all', markAllRead);
router.put('/notifications/:id/read', markRead);

module.exports = router;
