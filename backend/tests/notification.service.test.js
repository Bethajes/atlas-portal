/**
 * Notification ownership, validation, and event helpers.
 * Prisma delegates are patched directly and restored after every test.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const prisma = require('../src/services/prisma');
const {
  sendNotification,
  getNotifications,
  markAsRead,
  markAllAsRead,
  normalizeNotificationType,
} = require('../src/services/notification.service');
const {
  markRead,
  sendUserNotification,
} = require('../src/controllers/user.controller');

function patch(t, object, method, implementation) {
  const original = object[method];
  object[method] = implementation;
  t.after(() => {
    object[method] = original;
  });
}

function mockRes() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test('sendNotification trims text and normalizes the type', async (t) => {
  let created = null;
  patch(t, prisma.notification, 'create', async ({ data }) => {
    created = data;
    return { id: 'notif-1', ...data };
  });

  const result = await sendNotification('user-1', '  Grade Posted  ', '  CS101: A  ', 'success');

  assert.equal(result.id, 'notif-1');
  assert.deepEqual(created, {
    userId: 'user-1',
    title: 'Grade Posted',
    message: 'CS101: A',
    type: 'SUCCESS',
  });
});

test('sendNotification rejects empty messages without creating a record', async (t) => {
  let calls = 0;
  patch(t, prisma.notification, 'create', async () => {
    calls += 1;
    return {};
  });

  assert.equal(await sendNotification('user-1', '', 'Message'), null);
  assert.equal(await sendNotification('user-1', 'Title', '   '), null);
  assert.equal(calls, 0);
});

test('notification type normalization falls back to INFO for unknown values', () => {
  assert.equal(normalizeNotificationType('warning'), 'WARNING');
  assert.equal(normalizeNotificationType('URGENT'), 'INFO');
  assert.equal(normalizeNotificationType(null), 'INFO');
});

test('getNotifications scopes by user, unread state, and capped limit', async (t) => {
  let query = null;
  patch(t, prisma.notification, 'findMany', async (args) => {
    query = args;
    return [];
  });

  await getNotifications('user-1', { limit: 500, unreadOnly: true });

  assert.deepEqual(query.where, { userId: 'user-1', isRead: false });
  assert.equal(query.take, 100);
});

test('markAsRead is scoped to the notification owner', async (t) => {
  let update = null;
  patch(t, prisma.notification, 'updateMany', async (args) => {
    update = args;
    return { count: 1 };
  });

  const result = await markAsRead('notif-1', 'user-1');

  assert.equal(result.count, 1);
  assert.deepEqual(update.where, { id: 'notif-1', userId: 'user-1' });
  assert.deepEqual(update.data, { isRead: true });
});

test('markAllAsRead only updates unread notifications for the current user', async (t) => {
  let update = null;
  patch(t, prisma.notification, 'updateMany', async (args) => {
    update = args;
    return { count: 3 };
  });

  const result = await markAllAsRead('user-1');

  assert.equal(result.count, 3);
  assert.deepEqual(update.where, { userId: 'user-1', isRead: false });
});

test('mark-read controller returns 404 when the notification is not owned', async (t) => {
  patch(t, prisma.notification, 'updateMany', async () => ({ count: 0 }));
  const res = mockRes();

  await markRead({ params: { id: 'notif-1' }, user: { id: 'user-1' } }, res);

  assert.equal(res.statusCode, 404);
  assert.equal(res.body.success, false);
});

test('send notification controller rejects invalid types and unknown recipients', async (t) => {
  patch(t, prisma.user, 'findUnique', async () => null);

  const invalidRes = mockRes();
  await sendUserNotification(
    { user: { id: 'registrar-1', role: 'REGISTRAR' }, body: { userId: 'user-1', title: 'Hello', message: 'Hi', type: 'URGENT' } },
    invalidRes,
  );
  assert.equal(invalidRes.statusCode, 400);

  const missingRes = mockRes();
  await sendUserNotification(
    { user: { id: 'registrar-1', role: 'REGISTRAR' }, body: { userId: 'missing-user', title: 'Hello', message: 'Hi', type: 'INFO' } },
    missingRes,
  );
  assert.equal(missingRes.statusCode, 404);
});
