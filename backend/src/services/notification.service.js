const prisma = require('./prisma');

const NOTIFICATION_TYPES = ['INFO', 'SUCCESS', 'WARNING', 'ERROR'];

function normalizeNotificationType(type = 'INFO') {
  const normalized = String(type || 'INFO').trim().toUpperCase();
  return NOTIFICATION_TYPES.includes(normalized) ? normalized : 'INFO';
}

function normalizeText(value, maxLength) {
  const text = String(value ?? '').trim();
  return text.slice(0, maxLength);
}

/**
 * Send an in-app notification to a user.
 * Invalid input is rejected here so callers do not create empty records.
 */
const sendNotification = async (userId, title, message, type = 'INFO') => {
  const cleanTitle = normalizeText(title, 160);
  const cleanMessage = normalizeText(message, 1000);
  if (!userId || !cleanTitle || !cleanMessage) {
    console.error('Send notification error: userId, title, and message are required');
    return null;
  }

  try {
    return await prisma.notification.create({
      data: {
        userId,
        title: cleanTitle,
        message: cleanMessage,
        type: normalizeNotificationType(type),
      },
    });
  } catch (error) {
    console.error('Send notification error:', error);
    return null;
  }
};

/**
 * Send the same notification to multiple users, de-duplicated.
 */
const sendNotifications = async (userIds = [], title, message, type = 'INFO') => {
  const uniqueUserIds = [...new Set((userIds || []).filter(Boolean))];
  const results = await Promise.allSettled(
    uniqueUserIds.map((userId) => sendNotification(userId, title, message, type)),
  );
  return results.filter((result) => result.status === 'fulfilled' && result.value).length;
};

/**
 * Get a user's notifications, newest first.
 * Options: { limit = 50, unreadOnly = false }
 */
const getNotifications = async (userId, options = {}) => {
  const limit = Math.min(100, Math.max(1, Number(options.limit) || 50));
  return prisma.notification.findMany({
    where: {
      userId,
      ...(options.unreadOnly ? { isRead: false } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
};

const getUnreadNotificationCount = async (userId) => {
  return prisma.notification.count({
    where: { userId, isRead: false },
  });
};

/**
 * Mark one of the current user's notifications as read. The userId scope is
 * mandatory so a user cannot mutate another user's notifications.
 */
const markAsRead = async (id, userId) => {
  if (!id || !userId) return { count: 0 };
  return prisma.notification.updateMany({
    where: { id, userId },
    data: { isRead: true },
  });
};

const markAllAsRead = async (userId) => {
  if (!userId) return { count: 0 };
  return prisma.notification.updateMany({
    where: { userId, isRead: false },
    data: { isRead: true },
  });
};

module.exports = {
  NOTIFICATION_TYPES,
  normalizeNotificationType,
  sendNotification,
  sendNotifications,
  getNotifications,
  getUnreadNotificationCount,
  markAsRead,
  markAllAsRead,
};
