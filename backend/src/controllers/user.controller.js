const prisma = require('../services/prisma');
const {
  getNotifications,
  getUnreadNotificationCount,
  markAsRead,
  markAllAsRead,
  sendNotification,
  NOTIFICATION_TYPES,
  normalizeNotificationType,
  getNotificationPreferences,
  updateNotificationPreferences,
} = require('../services/notification.service');
const asyncHandler = require('../utils/asyncHandler');

function parseBoolean(value) {
  return value === true || ['1', 'true', 'yes'].includes(String(value ?? '').toLowerCase());
}

/**
 * @desc    Get current user's notifications
 * @route   GET /api/users/notifications?limit=50&unreadOnly=false
 * @access  Private
 */
const getMyNotifications = asyncHandler(async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const unreadOnly = parseBoolean(req.query.unreadOnly);
  const [notifications, unreadCount] = await Promise.all([
    getNotifications(req.user.id, { limit, unreadOnly }),
    getUnreadNotificationCount(req.user.id),
  ]);
  res.status(200).json({
    success: true,
    data: notifications,
    meta: {
      unreadCount,
      returned: notifications.length,
      limit,
      unreadOnly,
    },
  });
});

/**
 * @desc    Get current user's unread notification count
 * @route   GET /api/users/notifications/unread-count
 * @access  Private
 */
const getMyUnreadNotificationCount = asyncHandler(async (req, res) => {
  const unreadCount = await getUnreadNotificationCount(req.user.id);
  res.status(200).json({ success: true, data: { unreadCount } });
});

/**
 * @desc    Mark one of the current user's notifications as read
 * @route   PUT /api/users/notifications/:id/read
 * @access  Private
 */
const markRead = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await markAsRead(id, req.user.id);
  if (!result?.count) {
    return res.status(404).json({ success: false, message: 'Notification not found' });
  }
  return res.status(200).json({
    success: true,
    message: 'Notification marked as read',
    data: { updated: result.count },
  });
});

/**
 * @desc    Mark all of the current user's notifications as read
 * @route   PUT /api/users/notifications/read-all
 * @access  Private
 */
const markAllRead = asyncHandler(async (req, res) => {
  const result = await markAllAsRead(req.user.id);
  return res.status(200).json({
    success: true,
    message: 'All notifications marked as read',
    data: { updated: result?.count ?? 0 },
  });
});

/**
 * @desc    Send a notification (direct message) to a user
 * @route   POST /api/users/notifications
 * @access  Private (Instructor, Admin, Registrar)
 */
const sendUserNotification = asyncHandler(async (req, res) => {
  const { userId, title, message, type } = req.body || {};
  const cleanTitle = String(title ?? '').trim();
  const cleanMessage = String(message ?? '').trim();
  const cleanType = type ? normalizeNotificationType(type) : 'INFO';

  if (!userId || !cleanTitle || !cleanMessage) {
    return res.status(400).json({ success: false, message: 'userId, title, and message are required' });
  }
  if (type && !NOTIFICATION_TYPES.includes(String(type).trim().toUpperCase())) {
    return res.status(400).json({
      success: false,
      message: `Invalid notification type. Expected one of: ${NOTIFICATION_TYPES.join(', ')}`,
    });
  }

  const targetUser = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true },
  });
  if (!targetUser) {
    return res.status(404).json({ success: false, message: 'Recipient user not found' });
  }

  if (req.user.role === 'INSTRUCTOR') {
    const allowed = await prisma.sectionEnrollment.findFirst({
      where: {
        section: { instructor: { userId: req.user.id } },
        student: { userId },
      },
      select: { id: true },
    });
    if (!allowed) {
      return res.status(403).json({ success: false, message: 'You can only message students in your sections' });
    }
  }

  const notif = await sendNotification(userId, cleanTitle, cleanMessage, cleanType);
  if (!notif) {
    return res.status(500).json({ success: false, message: 'Could not send notification' });
  }
  return res.status(201).json({ success: true, data: notif });
});

/**
 * @desc    Get current user's notification preferences
 * @route   GET /api/users/notifications/preferences
 * @access  Private
 */
const getMyNotificationPreferences = asyncHandler(async (req, res) => {
  const preferences = await getNotificationPreferences(req.user.id);
  return res.status(200).json({ success: true, data: preferences });
});

/**
 * @desc    Update current user's notification preferences
 * @route   PUT /api/users/notifications/preferences
 * @access  Private
 */
const updateMyNotificationPreferences = asyncHandler(async (req, res) => {
  const { inAppEnabled, emailEnabled } = req.body || {};
  if (inAppEnabled !== undefined && typeof inAppEnabled !== 'boolean') {
    return res.status(400).json({ success: false, message: 'inAppEnabled must be a boolean' });
  }
  if (emailEnabled !== undefined && typeof emailEnabled !== 'boolean') {
    return res.status(400).json({ success: false, message: 'emailEnabled must be a boolean' });
  }
  const preferences = await updateNotificationPreferences(req.user.id, { inAppEnabled, emailEnabled });
  return res.status(200).json({
    success: true,
    message: 'Notification preferences updated',
    data: {
      inAppEnabled: preferences.inAppEnabled,
      emailEnabled: preferences.emailEnabled,
    },
  });
});

module.exports = {
  getMyNotifications,
  getMyUnreadNotificationCount,
  markRead,
  markAllRead,
  getMyNotificationPreferences,
  updateMyNotificationPreferences,
  sendUserNotification,
};
