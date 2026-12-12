const prisma = require('./prisma');
const emailService = require('./email.service');

const DEFAULT_NOTIFICATION_PREFERENCES = { inAppEnabled: true, emailEnabled: true };

async function getNotificationPreferences(userId) {
  if (!userId) return { ...DEFAULT_NOTIFICATION_PREFERENCES };
  try {
    const row = await prisma.notificationPreference.findUnique({ where: { userId } });
    if (!row) return { ...DEFAULT_NOTIFICATION_PREFERENCES };
    return {
      inAppEnabled: row.inAppEnabled !== false,
      emailEnabled: row.emailEnabled !== false,
    };
  } catch {
    return { ...DEFAULT_NOTIFICATION_PREFERENCES };
  }
}

async function updateNotificationPreferences(userId, values = {}) {
  const data = {};
  if (typeof values.inAppEnabled === 'boolean') data.inAppEnabled = values.inAppEnabled;
  if (typeof values.emailEnabled === 'boolean') data.emailEnabled = values.emailEnabled;
  return prisma.notificationPreference.upsert({
    where: { userId },
    update: data,
    create: {
      userId,
      inAppEnabled: data.inAppEnabled ?? true,
      emailEnabled: data.emailEnabled ?? true,
    },
  });
}

const NOTIFICATION_TYPES = ['INFO', 'SUCCESS', 'WARNING', 'ERROR'];

function normalizeNotificationType(type = 'INFO') {
  const normalized = String(type || 'INFO').trim().toUpperCase();
  return NOTIFICATION_TYPES.includes(normalized) ? normalized : 'INFO';
}

function normalizeNotificationLink(link) {
  const value = String(link ?? '').trim();
  if (!value || value.length > 300) return null;
  // Only internal absolute paths are allowed (no external/open redirects).
  if (!value.startsWith('/') || value.startsWith('//')) return null;
  return value;
}

function normalizeText(value, maxLength) {
  const text = String(value ?? '').trim();
  return text.slice(0, maxLength);
}

/**
 * Send an in-app notification to a user.
 * Invalid input is rejected here so callers do not create empty records.
 */
const sendNotification = async (userId, title, message, type = 'INFO', options = {}) => {
  const cleanTitle = normalizeText(title, 160);
  const cleanMessage = normalizeText(message, 1000);
  if (!userId || !cleanTitle || !cleanMessage) {
    console.error('Send notification error: userId, title, and message are required');
    return null;
  }

  const preferences = await getNotificationPreferences(userId);
  const cleanType = normalizeNotificationType(type);

  let created = null;
  if (preferences.inAppEnabled) {
    try {
      created = await prisma.notification.create({
        data: {
          userId,
          title: cleanTitle,
          message: cleanMessage,
          type: cleanType,
          link: normalizeNotificationLink(options.link),
        },
      });
    } catch (error) {
      console.error('Send notification error:', error);
      return null;
    }
  }

  if (options.sendEmail !== false && preferences.emailEnabled) {
    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { institutionalEmail: true, recoveryEmail: true },
      });
      const recipient = user?.institutionalEmail || user?.recoveryEmail;
      if (recipient) {
        await emailService.sendNotificationEmail(recipient, cleanTitle, cleanMessage);
      }
    } catch (error) {
      console.error('Send notification email error:', error);
    }
  }

  return created;
};

/**
 * Best-effort email-only notification (e.g. admission applicants who do not
 * have an account yet). Never throws.
 */
async function sendEmailNotification(to, title, message) {
  try {
    return await emailService.sendNotificationEmail(to, title, message);
  } catch (error) {
    console.error('Send email notification error:', error);
    return { sent: false, reason: 'send-failed' };
  }
}

/**
 * Send the same notification to multiple users, de-duplicated.
 */
const sendNotifications = async (userIds = [], title, message, type = 'INFO', options = {}) => {
  const uniqueUserIds = [...new Set((userIds || []).filter(Boolean))];
  const results = await Promise.allSettled(
    uniqueUserIds.map((userId) => sendNotification(userId, title, message, type, options)),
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
  DEFAULT_NOTIFICATION_PREFERENCES,
  normalizeNotificationType,
  normalizeNotificationLink,
  getNotificationPreferences,
  updateNotificationPreferences,
  sendNotification,
  sendNotifications,
  sendEmailNotification,
  getNotifications,
  getUnreadNotificationCount,
  markAsRead,
  markAllAsRead,
};
