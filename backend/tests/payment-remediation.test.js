/**
 * Increment 2 payment regressions (R-04 / R-05).
 *
 * All provider data is fictional. The provider adapter is injected only for
 * these tests; production starts with an empty adapter registry and fails
 * closed with 503 for invoice-linked provider verification.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const prisma = require('../src/services/prisma');
const {
  reviewPayment,
  reversePayment,
  recordManualPayment,
} = require('../src/services/paymentSettlement.service');
const {
  verifyProviderPayment,
  registerProviderAdapter,
  clearProviderAdapters,
} = require('../src/services/paymentProvider.service');
const {
  verifyHmacSignature,
  hmacSha256Hex,
} = require('../src/services/providerSignature.service');
const {
  requireRegistrarPermission,
} = require('../src/middleware/registrarPermission.middleware');
const {
  verifyPayment,
  paymentWebhook,
  chapaWebhook,
  awashWebhook,
} = require('../src/controllers/payment.controller');
const awashService = require('../src/services/providers/awashService');
const chapaService = require('../src/services/chapa.service');
const paymentService = require('../src/services/paymentService');
const {
  getOutstandingPriorBalance,
} = require('../src/services/registration.service');

function patch(t, object, method, implementation) {
  const original = object[method];
  object[method] = implementation;
  t.after(() => {
    object[method] = original;
  });
}

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function makeInvoice(overrides = {}) {
  return {
    id: 'inv-1',
    invoiceNumber: 'INV-TEST-1',
    referenceNumber: 'ATL-INV-1',
    studentId: 'student-1',
    semesterId: 'sem-1',
    totalAmount: 100,
    paidAmount: 0,
    dueAmount: 100,
    discountAmount: 0,
    lateFeeApplied: false,
    status: 'PENDING',
    dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    notes: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makePayment(overrides = {}) {
  return {
    id: 'pay-1',
    studentId: 'student-1',
    invoiceId: 'inv-1',
    amount: 100,
    currency: 'ETB',
    reference: 'PAY-REF-1',
    referenceNumber: 'ATL-REF-1',
    bankTransactionId: 'TX-1',
    externalId: null,
    provider: 'TESTBANK',
    status: 'PENDING',
    paymentMethod: 'BANK_TRANSFER',
    notes: null,
    receiptNumber: null,
    verifiedAt: null,
    verifiedBy: null,
    verificationMethod: null,
    paymentDate: null,
    paidAt: null,
    proofUrl: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeStore({ invoice = {}, payment = {} } = {}) {
  return {
    invoice: [makeInvoice(invoice)],
    payment: [makePayment(payment)],
    paymentEvent: [],
    student: [
      {
        id: 'student-1',
        studentId: 'ATL-001',
        userId: 'student-user',
        user: { name: 'Test Student' },
      },
    ],
    user: [
      {
        id: 'finance-1',
        name: 'Finance Officer',
        role: 'REGISTRAR',
        registrarRole: 'FINANCE_OFFICER',
        institutionalEmail: null,
        recoveryEmail: null,
      },
      {
        id: 'student-user',
        name: 'Test Student',
        role: 'STUDENT',
        institutionalEmail: null,
        recoveryEmail: null,
      },
    ],
    auditLog: [],
    notification: [],
  };
}

function matchesStatus(row, condition) {
  if (!condition) return true;
  if (typeof condition === 'string') return row.status === condition;
  if (Array.isArray(condition.in)) return condition.in.includes(row.status);
  if (Array.isArray(condition.notIn)) return !condition.notIn.includes(row.status);
  return true;
}

function installFakeDatabase(t, store) {
  const enrichPayment = (payment, include = {}) => {
    if (!payment) return null;
    const result = { ...payment };
    if (include.invoice) {
      result.invoice = store.invoice.find((invoice) => invoice.id === payment.invoiceId) || null;
    }
    if (include.student) {
      result.student = store.student.find((student) => student.id === payment.studentId) || null;
    }
    return result;
  };

  const enrichInvoice = (invoice, include = {}) => {
    if (!invoice) return null;
    const result = { ...invoice };
    if (include.payment) {
      result.payment = store.payment
        .filter((payment) => payment.invoiceId === invoice.id)
        .map((payment) => ({
          id: payment.id,
          amount: payment.amount,
          status: payment.status,
        }));
    }
    return result;
  };

  const invoiceDelegate = {
    findUnique: async ({ where, include }) =>
      enrichInvoice(store.invoice.find((invoice) => invoice.id === where.id), include),
    findFirst: async ({ where }) =>
      store.invoice.find(
        (invoice) =>
          (!where.studentId || invoice.studentId === where.studentId) &&
          (!where.semesterId || invoice.semesterId === where.semesterId)
      ) || null,
    findMany: async ({ where = {} } = {}) =>
      store.invoice
        .filter((invoice) => {
          if (where.studentId && invoice.studentId !== where.studentId) return false;
          if (where.semesterId && invoice.semesterId !== where.semesterId) return false;
          if (where.dueAmount?.gt !== undefined && !(invoice.dueAmount > where.dueAmount.gt)) {
            return false;
          }
          if (!matchesStatus(invoice, where.status)) return false;
          return true;
        })
        .map((invoice) => ({ ...invoice })),
    update: async ({ where, data }) => {
      const invoice = store.invoice.find((row) => row.id === where.id);
      assert.ok(invoice, `Missing invoice ${where.id}`);
      Object.assign(invoice, data);
      return { ...invoice };
    },
    aggregate: async ({ where = {} } = {}) => {
      const rows = store.invoice.filter(
        (invoice) =>
          (!where.studentId || invoice.studentId === where.studentId) &&
          (!where.semesterId || invoice.semesterId === where.semesterId)
      );
      return { _sum: { dueAmount: rows.reduce((sum, row) => sum + row.dueAmount, 0) } };
    },
  };

  const paymentDelegate = {
    findUnique: async ({ where, include }) => {
      const payment = store.payment.find(
        (row) =>
          (where.id && row.id === where.id) ||
          (where.reference && row.reference === where.reference)
      );
      return enrichPayment(payment, include);
    },
    findFirst: async ({ where = {} } = {}) => {
      const payment = store.payment.find(
        (row) =>
          (!where.invoiceId || row.invoiceId === where.invoiceId) &&
          (!where.studentId || row.studentId === where.studentId) &&
          matchesStatus(row, where.status)
      );
      return enrichPayment(payment, { invoice: true, student: true });
    },
    findMany: async () => store.payment.map((row) => enrichPayment(row, { invoice: true, student: true })),
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const payment of store.payment) {
        if (where.id && payment.id !== where.id) continue;
        if (!matchesStatus(payment, where.status)) continue;
        Object.assign(payment, data);
        count += 1;
      }
      return { count };
    },
    create: async ({ data }) => {
      for (const [field, unique] of [
        ['reference', true],
        ['referenceNumber', true],
        ['bankTransactionId', true],
        ['externalId', true],
        ['receiptNumber', true],
      ]) {
        if (!unique || data[field] === undefined || data[field] === null) continue;
        if (store.payment.some((payment) => payment[field] === data[field])) {
          const error = new Error(`Unique constraint failed on ${field}`);
          error.code = 'P2002';
          throw error;
        }
      }
      const created = {
        id: crypto.randomUUID(),
        createdAt: new Date(),
        updatedAt: new Date(),
        currency: 'ETB',
        status: 'PENDING',
        ...data,
      };
      store.payment.push(created);
      return { ...created };
    },
  };

  const paymentEventDelegate = {
    create: async ({ data }) => {
      const eventId = data.eventId || crypto.randomUUID();
      if (
        store.paymentEvent.some(
          (event) => event.provider === data.provider && event.eventId === eventId
        )
      ) {
        const error = new Error('Unique constraint failed on provider/eventId');
        error.code = 'P2002';
        throw error;
      }
      const created = {
        id: crypto.randomUUID(),
        eventId,
        status: 'RECEIVED',
        receivedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
      store.paymentEvent.push(created);
      return { ...created };
    },
    update: async ({ where, data }) => {
      const event = store.paymentEvent.find((row) => row.id === where.id);
      assert.ok(event, `Missing payment event ${where.id}`);
      Object.assign(event, data, { updatedAt: new Date() });
      return { ...event };
    },
    findUnique: async ({ where }) => {
      if (where.id) {
        return store.paymentEvent.find((row) => row.id === where.id) || null;
      }
      if (where.provider_eventId) {
        return (
          store.paymentEvent.find(
            (row) =>
              row.provider === where.provider_eventId.provider &&
              row.eventId === where.provider_eventId.eventId
          ) || null
        );
      }
      return null;
    },
  };

  const tx = {
    $queryRaw: async () => [],
    invoice: invoiceDelegate,
    payment: paymentDelegate,
    paymentEvent: paymentEventDelegate,
    semesterRegistration: {
      updateMany: async () => ({ count: 1 }),
    },
  };

  let queue = Promise.resolve();
  const fake = {
    ...tx,
    user: {
      findUnique: async ({ where }) => store.user.find((user) => user.id === where.id) || null,
      findMany: async ({ where } = {}) => {
        const ids = where?.id?.in || [];
        return store.user.filter((user) => !ids.length || ids.includes(user.id));
      },
    },
    auditLog: {
      create: async ({ data }) => {
        store.auditLog.push(data);
        return data;
      },
    },
    notificationPreference: {
      findUnique: async () => null,
    },
    notification: {
      create: async ({ data }) => {
        store.notification.push(data);
        return data;
      },
    },
    $transaction: (callback) => {
      const run = () => callback(tx);
      const result = queue.then(run, run);
      queue = result.then(
        () => undefined,
        () => undefined
      );
      return result;
    },
  };

  for (const [key, value] of Object.entries(fake)) {
    if (key === 'user') {
      patch(t, prisma.user, 'findUnique', value.findUnique);
      patch(t, prisma.user, 'findMany', value.findMany);
    } else if (key === 'auditLog') {
      patch(t, prisma.auditLog, 'create', value.create);
    } else if (key === 'notificationPreference') {
      patch(t, prisma.notificationPreference, 'findUnique', value.findUnique);
    } else if (key === 'notification') {
      patch(t, prisma.notification, 'create', value.create);
    } else if (key === '$transaction') {
      patch(t, prisma, '$transaction', value);
    } else if (key === '$queryRaw') {
      patch(t, prisma, '$queryRaw', value);
    } else {
      for (const [method, implementation] of Object.entries(value)) {
        patch(t, prisma[key], method, implementation);
      }
    }
  }

  return { store, tx, fake };
}

function registerFictionalAdapter(t, resultFactory) {
  clearProviderAdapters();
  const adapter = {
    verifyTransaction: async (args) => resultFactory(args),
  };
  registerProviderAdapter('TESTBANK', adapter);
  t.after(() => clearProviderAdapters());
  return adapter;
}

// 1. Predictable fake references are rejected.
test('R-04: predictable bank references are rejected by the disabled self-verification endpoint', async (t) => {
  let databaseTouched = false;
  patch(t, prisma.payment, 'update', async () => {
    databaseTouched = true;
    return {};
  });

  const req = {
    body: { referenceNumber: 'ATL-REF-1', bankTransactionId: 'AWB-12345' },
    user: { id: 'student-user', role: 'STUDENT' },
  };
  const res = mockRes();
  await verifyPayment(req, res);

  assert.equal(res.statusCode, 410);
  assert.equal(res.body.code, 'LEGACY_VERIFICATION_DISABLED');
  assert.equal(databaseTouched, false);
});

// 2. Legacy webhook cannot forge successful status.
test('R-05: legacy webhook cannot forge a successful payment status', async (t) => {
  let databaseTouched = false;
  patch(t, prisma.payment, 'update', async () => {
    databaseTouched = true;
    return {};
  });
  patch(t, prisma.invoice, 'update', async () => {
    databaseTouched = true;
    return {};
  });

  const req = {
    body: {
      referenceNumber: 'ATL-REF-1',
      bankTransactionId: 'AWB-12345',
      amount: 100,
      status: 'SUCCESS',
    },
  };
  const res = mockRes();
  await paymentWebhook(req, res);

  assert.equal(res.statusCode, 410);
  assert.equal(res.body.code, 'LEGACY_WEBHOOK_DISABLED');
  assert.equal(databaseTouched, false);
});

// 3. Invalid provider signature is rejected.
test('R-05: webhook with an invalid provider signature is rejected before database access', async (t) => {
  const originalSecret = process.env.CHAPA_WEBHOOK_SECRET;
  process.env.CHAPA_WEBHOOK_SECRET = 'fictional-test-secret';
  t.after(() => {
    if (originalSecret === undefined) delete process.env.CHAPA_WEBHOOK_SECRET;
    else process.env.CHAPA_WEBHOOK_SECRET = originalSecret;
  });

  assert.equal(
    verifyHmacSignature(
      '{"tx_ref":"ATL-TEST"}',
      hmacSha256Hex('{"tx_ref":"ATL-TEST"}', 'fictional-test-secret'),
      'fictional-test-secret'
    ),
    true
  );
  assert.equal(
    verifyHmacSignature('{"tx_ref":"ATL-TEST"}', 'not-a-signature', 'fictional-test-secret'),
    false
  );

  let databaseTouched = false;
  patch(t, prisma.studentPayment, 'findUnique', async () => {
    databaseTouched = true;
    return null;
  });

  const req = {
    rawBody: Buffer.from('{"tx_ref":"ATL-TEST","status":"success"}'),
    body: { tx_ref: 'ATL-TEST', status: 'success' },
    headers: { 'x-chapa-signature': 'invalid-signature' },
  };
  const res = mockRes();
  await chapaWebhook(req, res);

  assert.equal(res.statusCode, 401);
  assert.equal(databaseTouched, false);
});

// 4. Valid provider verification succeeds.
test('R-04: valid server-side provider verification settles once', async (t) => {
  const store = makeStore();
  installFakeDatabase(t, store);
  registerFictionalAdapter(t, ({ transactionRef }) => ({
    provider: 'TESTBANK',
    transactionRef,
    invoiceReference: 'INV-TEST-1',
    status: 'SUCCESS',
    amount: 100,
    currency: 'ETB',
    paidAt: new Date().toISOString(),
  }));

  const result = await verifyProviderPayment({
    paymentId: 'pay-1',
    provider: 'TESTBANK',
    eventId: 'event-valid-1',
    transactionRef: 'TX-1',
    occurredAt: new Date().toISOString(),
    actor: { id: 'finance-1' },
  });

  assert.equal(result.idempotent, false);
  assert.equal(store.payment[0].status, 'SUCCESSFUL');
  assert.equal(store.payment[0].verificationMethod, 'BANK_API');
  assert.ok(store.payment[0].receiptNumber);
  assert.equal(store.invoice[0].paidAmount, 100);
  assert.equal(store.invoice[0].dueAmount, 0);
  assert.equal(store.invoice[0].status, 'PAID');
  assert.equal(store.paymentEvent[0].status, 'PROCESSED');
});

// 5. Duplicate provider events are handled idempotently.
test('R-04: duplicate provider events do not double-credit the invoice', async (t) => {
  const store = makeStore();
  installFakeDatabase(t, store);
  registerFictionalAdapter(t, ({ transactionRef }) => ({
    provider: 'TESTBANK',
    transactionRef,
    invoiceReference: 'INV-TEST-1',
    status: 'SUCCESS',
    amount: 100,
    currency: 'ETB',
  }));

  const payload = {
    paymentId: 'pay-1',
    provider: 'TESTBANK',
    eventId: 'event-duplicate-1',
    transactionRef: 'TX-1',
    occurredAt: new Date().toISOString(),
  };
  await verifyProviderPayment(payload);
  const second = await verifyProviderPayment(payload);

  assert.equal(second.idempotent, true);
  assert.equal(store.invoice[0].paidAmount, 100);
  assert.equal(store.invoice[0].dueAmount, 0);
});

// 6. Amount mismatch is rejected.
test('R-04: provider amount mismatch is rejected', async (t) => {
  const store = makeStore();
  installFakeDatabase(t, store);
  registerFictionalAdapter(t, ({ transactionRef }) => ({
    provider: 'TESTBANK',
    transactionRef,
    invoiceReference: 'INV-TEST-1',
    status: 'SUCCESS',
    amount: 99,
    currency: 'ETB',
  }));

  await assert.rejects(
    () =>
      verifyProviderPayment({
        paymentId: 'pay-1',
        provider: 'TESTBANK',
        eventId: 'event-amount-mismatch',
        transactionRef: 'TX-1',
      }),
    (error) => error.code === 'AMOUNT_MISMATCH'
  );

  assert.equal(store.payment[0].status, 'PENDING');
  assert.equal(store.invoice[0].paidAmount, 0);
  assert.equal(store.invoice[0].dueAmount, 100);
});

// 7. Currency mismatch is rejected.
test('R-04: provider currency mismatch is rejected', async (t) => {
  const store = makeStore();
  installFakeDatabase(t, store);
  registerFictionalAdapter(t, ({ transactionRef }) => ({
    provider: 'TESTBANK',
    transactionRef,
    invoiceReference: 'INV-TEST-1',
    status: 'SUCCESS',
    amount: 100,
    currency: 'USD',
  }));

  await assert.rejects(
    () =>
      verifyProviderPayment({
        paymentId: 'pay-1',
        provider: 'TESTBANK',
        eventId: 'event-currency-mismatch',
        transactionRef: 'TX-1',
      }),
    (error) => error.code === 'CURRENCY_MISMATCH'
  );
  assert.equal(store.invoice[0].paidAmount, 0);
});

// 8. Invoice mismatch is rejected.
test('R-04: provider invoice mismatch is rejected', async (t) => {
  const store = makeStore();
  installFakeDatabase(t, store);
  registerFictionalAdapter(t, ({ transactionRef }) => ({
    provider: 'TESTBANK',
    transactionRef,
    invoiceReference: 'INV-OTHER',
    status: 'SUCCESS',
    amount: 100,
    currency: 'ETB',
  }));

  await assert.rejects(
    () =>
      verifyProviderPayment({
        paymentId: 'pay-1',
        provider: 'TESTBANK',
        eventId: 'event-invoice-mismatch',
        transactionRef: 'TX-1',
      }),
    (error) => error.code === 'INVOICE_MISMATCH'
  );
  assert.equal(store.invoice[0].paidAmount, 0);
});

// 9. Expired/replayed events are rejected.
test('R-04: expired provider events are rejected without settling', async (t) => {
  const store = makeStore();
  installFakeDatabase(t, store);
  registerFictionalAdapter(t, ({ transactionRef }) => ({
    provider: 'TESTBANK',
    transactionRef,
    invoiceReference: 'INV-TEST-1',
    status: 'SUCCESS',
    amount: 100,
    currency: 'ETB',
  }));

  await assert.rejects(
    () =>
      verifyProviderPayment({
        paymentId: 'pay-1',
        provider: 'TESTBANK',
        eventId: 'event-expired-1',
        transactionRef: 'TX-1',
        occurredAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      }),
    (error) => error.code === 'EXPIRED_PROVIDER_EVENT'
  );

  assert.equal(store.payment[0].status, 'PENDING');
  assert.equal(store.invoice[0].paidAmount, 0);
  assert.equal(store.paymentEvent[0].status, 'REJECTED');
});

// 10. Unauthorized finance users cannot verify payments.
test('R-04: admissions officers cannot use finance.manage', async (t) => {
  patch(t, prisma.user, 'findUnique', async ({ where }) =>
    where.id === 'reg-admissions'
      ? {
          id: 'reg-admissions',
          role: 'REGISTRAR',
          registrarRole: 'ADMISSIONS_OFFICER',
        }
      : null
  );
  patch(t, prisma.systemSetting, 'findUnique', async ({ where }) => {
    if (where.key !== 'registrar.permissions') return null;
    return {
      key: where.key,
      value: {
        ADMISSIONS_OFFICER: ['admissions.view', 'admissions.review'],
        FINANCE_OFFICER: ['finance.view', 'finance.manage'],
      },
    };
  });

  const middleware = requireRegistrarPermission('finance.manage');
  const req = {
    user: { id: 'reg-admissions', role: 'REGISTRAR' },
    body: {},
    params: {},
  };
  const res = mockRes();
  let nextCalled = false;
  await middleware(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.requiredPermission, 'finance.manage');
});

// 11. Authorized manual verification works.
test('R-04: authorized manual finance verification settles the invoice', async (t) => {
  const store = makeStore();
  installFakeDatabase(t, store);

  const result = await reviewPayment({
    paymentId: 'pay-1',
    decision: 'VERIFIED',
    notes: 'Bank receipt and transaction reference match the invoice.',
    actor: { id: 'finance-1' },
  });

  assert.equal(result.payment.status, 'SUCCESSFUL');
  assert.equal(result.payment.verificationMethod, 'MANUAL');
  assert.equal(result.payment.verifiedBy, 'finance-1');
  assert.ok(result.payment.receiptNumber);
  assert.equal(result.invoice.paidAmount, 100);
  assert.equal(result.invoice.dueAmount, 0);
  assert.equal(result.invoice.status, 'PAID');
  assert.ok(
    store.paymentEvent.some(
      (event) => event.eventType === 'MANUAL_VERIFICATION' && event.status === 'ACCEPTED'
    )
  );
  assert.ok(store.auditLog.some((entry) => entry.action === 'PAYMENT_VERIFIED'));
});

// 12. Rejected payments do not update invoice balances.
test('R-04: rejected payments do not reduce the invoice balance', async (t) => {
  const store = makeStore();
  installFakeDatabase(t, store);

  const result = await reviewPayment({
    paymentId: 'pay-1',
    decision: 'REJECTED',
    notes: 'Receipt belongs to a different semester.',
    actor: { id: 'finance-1' },
  });

  assert.equal(result.payment.status, 'REJECTED');
  assert.equal(result.invoice.paidAmount, 0);
  assert.equal(result.invoice.dueAmount, 100);
  assert.notEqual(result.invoice.status, 'PAID');
  assert.ok(
    store.paymentEvent.some(
      (event) => event.eventType === 'MANUAL_REJECTION' && event.status === 'ACCEPTED'
    )
  );
});

// 13. Reversed payments restore outstanding balances.
test('R-04: reversed payments restore the outstanding balance', async (t) => {
  const store = makeStore({
    invoice: { paidAmount: 100, dueAmount: 0, status: 'PAID' },
    payment: {
      status: 'SUCCESSFUL',
      verificationMethod: 'MANUAL',
      verifiedBy: 'finance-1',
      verifiedAt: new Date(),
      receiptNumber: 'RCP-1',
      paidAt: new Date(),
    },
  });
  installFakeDatabase(t, store);

  const result = await reversePayment({
    paymentId: 'pay-1',
    reason: 'Bank confirmed the transfer was returned.',
    actor: { id: 'finance-1' },
  });

  assert.equal(result.payment.status, 'REFUNDED');
  assert.equal(result.invoice.paidAmount, 0);
  assert.equal(result.invoice.dueAmount, 100);
  assert.equal(result.invoice.status, 'PENDING');
  assert.ok(
    store.paymentEvent.some(
      (event) => event.eventType === 'MANUAL_REVERSAL' && event.status === 'ACCEPTED'
    )
  );
  assert.ok(store.auditLog.some((entry) => entry.action === 'PAYMENT_REVERSED'));
});

// 14. Concurrent verification does not double-credit.
test('R-04: concurrent provider verification credits the invoice only once', async (t) => {
  const store = makeStore();
  installFakeDatabase(t, store);
  registerFictionalAdapter(t, async ({ transactionRef }) => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    return {
      provider: 'TESTBANK',
      transactionRef,
      invoiceReference: 'INV-TEST-1',
      status: 'SUCCESS',
      amount: 100,
      currency: 'ETB',
    };
  });

  const [first, second] = await Promise.all([
    verifyProviderPayment({
      paymentId: 'pay-1',
      provider: 'TESTBANK',
      eventId: 'event-concurrent-a',
      transactionRef: 'TX-1',
      occurredAt: new Date().toISOString(),
    }),
    verifyProviderPayment({
      paymentId: 'pay-1',
      provider: 'TESTBANK',
      eventId: 'event-concurrent-b',
      transactionRef: 'TX-1',
      occurredAt: new Date().toISOString(),
    }),
  ]);

  assert.ok(first.idempotent === false || second.idempotent === false);
  assert.ok(first.idempotent === true || second.idempotent === true);
  assert.equal(store.invoice[0].paidAmount, 100);
  assert.equal(store.invoice[0].dueAmount, 0);
  assert.equal(
    store.paymentEvent.filter((event) => event.status === 'PROCESSED').length,
    1
  );
});

// 15. Financial clearance excludes unverified payments.
test('R-05: financial clearance still sees the balance when evidence is rejected', async (t) => {
  const store = makeStore();
  installFakeDatabase(t, store);

  await reviewPayment({
    paymentId: 'pay-1',
    decision: 'REJECTED',
    notes: 'Unverified bank slip.',
    actor: { id: 'finance-1' },
  });

  const outstanding = await getOutstandingPriorBalance('student-1', 'sem-current');
  assert.equal(outstanding.total, 100);
  assert.equal(outstanding.invoices.length, 1);
  assert.equal(outstanding.invoices[0].id, 'inv-1');
});

// Extra: duplicate transaction references are prevented.
test('R-04: duplicate manual transaction references are rejected', async (t) => {
  const store = makeStore({
    invoice: { totalAmount: 200, dueAmount: 200 },
    payment: { amount: 100, bankTransactionId: null },
  });
  installFakeDatabase(t, store);

  await recordManualPayment({
    invoiceId: 'inv-1',
    amount: 100,
    paymentMethod: 'CASH',
    transactionRef: 'BANK-REF-DUPLICATE',
    notes: 'First recorded payment.',
    actor: { id: 'finance-1' },
  });

  await assert.rejects(
    () =>
      recordManualPayment({
        invoiceId: 'inv-1',
        amount: 100,
        paymentMethod: 'CASH',
        transactionRef: 'BANK-REF-DUPLICATE',
        notes: 'Duplicate attempt.',
        actor: { id: 'finance-1' },
      }),
    (error) => error.code === 'DUPLICATE_TRANSACTION_REFERENCE'
  );

  assert.equal(store.invoice[0].paidAmount, 100);
  assert.equal(store.invoice[0].dueAmount, 100);
});

// Extra: overpayment is rejected unless explicitly supported.
test('R-04: manual verification cannot overpay an invoice', async (t) => {
  const store = makeStore({
    invoice: { totalAmount: 100, dueAmount: 100 },
    payment: { amount: 150 },
  });
  installFakeDatabase(t, store);

  await assert.rejects(
    () =>
      reviewPayment({
        paymentId: 'pay-1',
        decision: 'VERIFIED',
        notes: 'Amount does not match the invoice.',
        actor: { id: 'finance-1' },
      }),
    (error) => error.code === 'PAYMENT_EXCEEDS_BALANCE'
  );

  assert.equal(store.payment[0].status, 'PENDING');
  assert.equal(store.invoice[0].paidAmount, 0);
});

// ─── Increment 5 final-verification regressions ───────────────────────────

function setEnvForTest(t, key, value) {
  const original = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  });
}

test('R-05 (inc5): missing provider authentication is rejected on both webhooks', async (t) => {
  // No secret configured -> fail closed 503 before touching any payment.
  setEnvForTest(t, 'CHAPA_WEBHOOK_SECRET', undefined);
  setEnvForTest(t, 'ARIFPAY_WEBHOOK_SECRET', undefined);

  let dbTouched = false;
  patch(t, prisma.studentPayment, 'findUnique', async () => {
    dbTouched = true;
    return null;
  });
  patch(t, prisma.payment, 'findFirst', async () => {
    dbTouched = true;
    return null;
  });

  const chapaRes = mockRes();
  await chapaWebhook(
    { rawBody: Buffer.from('{"tx_ref":"ATL-1"}'), body: { tx_ref: 'ATL-1', status: 'success' }, headers: {} },
    chapaRes
  );
  assert.equal(chapaRes.statusCode, 503);
  assert.equal(chapaRes.body.code, 'WEBHOOK_NOT_CONFIGURED');

  const awashRes = mockRes();
  await awashWebhook(
    { rawBody: Buffer.from('{"reference":"ATL-1"}'), body: { reference: 'ATL-1', status: 'SUCCESS' }, headers: {} },
    awashRes
  );
  assert.equal(awashRes.statusCode, 503);

  // Secret configured but signature header absent -> 401, still no DB access.
  setEnvForTest(t, 'CHAPA_WEBHOOK_SECRET', 'fictional-chapa-secret');
  const noSigRes = mockRes();
  await chapaWebhook(
    { rawBody: Buffer.from('{"tx_ref":"ATL-1"}'), body: { tx_ref: 'ATL-1', status: 'success' }, headers: {} },
    noSigRes
  );
  assert.equal(noSigRes.statusCode, 401);
  assert.equal(dbTouched, false);
});

test('R-05 (inc5): invoice-linked verification fails closed (503) with no provider adapter', async (t) => {
  const store = makeStore();
  installFakeDatabase(t, store);
  clearProviderAdapters();
  t.after(() => clearProviderAdapters());

  await assert.rejects(
    () =>
      verifyProviderPayment({
        paymentId: 'pay-1',
        provider: 'AWASH',
        eventId: 'evt-no-adapter',
        transactionRef: 'TX-1',
        occurredAt: new Date().toISOString(),
      }),
    (error) => error.code === 'PROVIDER_NOT_CONFIGURED' && error.statusCode === 503
  );

  assert.equal(store.payment[0].status, 'PENDING');
  assert.equal(store.invoice[0].paidAmount, 0);
  assert.equal(store.paymentEvent.length, 0, 'no event may be recorded without an adapter');
});

test('R-04 (inc5): a student cannot approve or reverse their own payment', async (t) => {
  const store = makeStore();
  installFakeDatabase(t, store);

  await assert.rejects(
    () =>
      reviewPayment({
        paymentId: 'pay-1',
        decision: 'VERIFIED',
        notes: 'self approval attempt',
        actor: { id: 'student-user' },
      }),
    (error) => error.code === 'SELF_APPROVAL_BLOCKED' && error.statusCode === 403
  );
  assert.equal(store.payment[0].status, 'PENDING');
  assert.equal(store.invoice[0].paidAmount, 0);

  const settledStore = makeStore({
    invoice: { paidAmount: 100, dueAmount: 0, status: 'PAID' },
    payment: { status: 'SUCCESSFUL', verificationMethod: 'MANUAL', verifiedBy: 'finance-1' },
  });
  installFakeDatabase(t, settledStore);
  await assert.rejects(
    () =>
      reversePayment({
        paymentId: 'pay-1',
        reason: 'self reversal attempt',
        actor: { id: 'student-user' },
      }),
    (error) => error.code === 'SELF_APPROVAL_BLOCKED'
  );
  assert.equal(settledStore.payment[0].status, 'SUCCESSFUL');
  assert.equal(settledStore.invoice[0].dueAmount, 0);
});

test('R-04 (inc5): rejection requires a reason; verification records reviewer, timestamp, and reason', async (t) => {
  const store = makeStore();
  installFakeDatabase(t, store);

  await assert.rejects(
    () =>
      reviewPayment({
        paymentId: 'pay-1',
        decision: 'REJECTED',
        notes: '',
        actor: { id: 'finance-1' },
      }),
    (error) => error.code === 'REJECTION_REASON_REQUIRED'
  );
  assert.equal(store.payment[0].status, 'PENDING');

  const result = await reviewPayment({
    paymentId: 'pay-1',
    decision: 'VERIFIED',
    notes: 'Bank receipt matches invoice and transaction reference.',
    actor: { id: 'finance-1' },
  });

  assert.equal(result.payment.verifiedBy, 'finance-1');
  assert.ok(result.payment.verifiedAt instanceof Date, 'verifiedAt must be recorded');
  assert.equal(result.payment.notes, 'Bank receipt matches invoice and transaction reference.');
  const event = store.paymentEvent.find((e) => e.eventType === 'MANUAL_VERIFICATION');
  assert.ok(event);
  assert.equal(event.actorUserId, 'finance-1');
  assert.equal(event.message, 'Bank receipt matches invoice and transaction reference.');
  const audit = store.auditLog.find((e) => e.action === 'PAYMENT_VERIFIED');
  assert.ok(audit);
  assert.equal(audit.details.notes, 'Bank receipt matches invoice and transaction reference.');
});

test('R-05 (inc5): financial clearance ignores pending (unverified) payments', async (t) => {
  const store = makeStore();
  installFakeDatabase(t, store);

  // Payment is still PENDING with uploaded evidence only; no review happened.
  assert.equal(store.payment[0].status, 'PENDING');
  const outstanding = await getOutstandingPriorBalance('student-1', 'sem-current');
  assert.equal(outstanding.total, 100, 'pending payment must not reduce the outstanding balance');
  assert.equal(store.invoice[0].paidAmount, 0);
  assert.equal(store.invoice[0].status, 'PENDING');
});

test('R-04 (inc5): concurrent manual verifications credit the invoice only once', async (t) => {
  const store = makeStore();
  installFakeDatabase(t, store);

  const results = await Promise.allSettled([
    reviewPayment({
      paymentId: 'pay-1',
      decision: 'VERIFIED',
      notes: 'Concurrent reviewer A.',
      actor: { id: 'finance-1' },
    }),
    reviewPayment({
      paymentId: 'pay-1',
      decision: 'VERIFIED',
      notes: 'Concurrent reviewer B.',
      actor: { id: 'finance-2' },
    }),
  ]);

  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(store.invoice[0].paidAmount, 100);
  assert.equal(store.invoice[0].dueAmount, 0);
  assert.equal(
    store.paymentEvent.filter((e) => e.eventType === 'MANUAL_VERIFICATION').length,
    1
  );
});

test('R-05 (inc5): signed Chapa webhook settles once; replay is idempotent; amount mismatch rejected', async (t) => {
  setEnvForTest(t, 'CHAPA_WEBHOOK_SECRET', 'fictional-chapa-secret');
  const secret = 'fictional-chapa-secret';

  const row = {
    id: 'sp-1',
    reference: 'ATL-TX-1',
    amount: 100,
    status: 'PENDING',
    isPaid: false,
    studentId: 'student-1',
    paidAt: null,
  };
  patch(t, prisma.studentPayment, 'findUnique', async () => row);
  patch(t, prisma.studentPayment, 'updateMany', async ({ where, data }) => {
    if (where.id === row.id && row.isPaid === where.isPaid) {
      Object.assign(row, data);
      return { count: 1 };
    }
    return { count: 0 };
  });

  let verifyCalls = 0;
  patch(t, chapaService, 'verifyTransaction', async () => {
    verifyCalls += 1;
    return {
      status: 'success',
      data: { status: 'success', amount: 100, currency: 'ETB', tx_ref: 'ATL-TX-1' },
    };
  });

  const raw = Buffer.from(JSON.stringify({ tx_ref: 'ATL-TX-1', status: 'success' }));
  const signedReq = () => ({
    rawBody: raw,
    body: { tx_ref: 'ATL-TX-1', status: 'success' },
    headers: { 'x-chapa-signature': hmacSha256Hex(raw, secret) },
  });

  const first = mockRes();
  await chapaWebhook(signedReq(), first);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.verified, true);
  assert.equal(row.isPaid, true);
  assert.equal(verifyCalls, 1);

  // Exact replay: answered idempotently without a second provider lookup.
  const replay = mockRes();
  await chapaWebhook(signedReq(), replay);
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.idempotent, true);
  assert.equal(verifyCalls, 1);

  // Amount mismatch on a fresh intent: rejected, nothing credited.
  const row2 = { ...row, id: 'sp-2', reference: 'ATL-TX-2', isPaid: false, status: 'PENDING' };
  patch(t, prisma.studentPayment, 'findUnique', async () => row2);
  patch(t, chapaService, 'verifyTransaction', async () => ({
    status: 'success',
    data: { status: 'success', amount: 999, currency: 'ETB', tx_ref: 'ATL-TX-2' },
  }));
  const raw2 = Buffer.from(JSON.stringify({ tx_ref: 'ATL-TX-2', status: 'success' }));
  const mismatch = mockRes();
  await chapaWebhook(
    {
      rawBody: raw2,
      body: { tx_ref: 'ATL-TX-2', status: 'success' },
      headers: { 'x-chapa-signature': hmacSha256Hex(raw2, secret) },
    },
    mismatch
  );
  assert.equal(mismatch.statusCode, 409);
  assert.equal(row2.isPaid, false);
});

test('R-05 (inc5): Awash unlinked webhook rejects currency mismatch and settles replay-safely', async (t) => {
  setEnvForTest(t, 'ARIFPAY_WEBHOOK_SECRET', 'fictional-arifpay-secret');
  const secret = 'fictional-arifpay-secret';

  const payment = {
    id: 'pay-u1',
    invoiceId: null,
    status: 'PROCESSING',
    amount: 100,
    currency: 'ETB',
    reference: 'REF-U1',
    referenceNumber: 'REF-U1',
    externalId: 'EXT-1',
    provider: 'AWASH',
  };
  patch(t, prisma.payment, 'findFirst', async () => payment);

  let verifyCalls = 0;
  patch(t, awashService, 'verifyTransaction', async () => {
    verifyCalls += 1;
    return { success: true, amount: 100, currency: 'USD', reference: 'REF-U1' };
  });

  let transactionCalled = false;
  patch(t, prisma, '$transaction', async () => {
    transactionCalled = true;
  });

  const raw = Buffer.from(JSON.stringify({ reference: 'REF-U1', status: 'SUCCESS' }));
  const signedReq = () => ({
    rawBody: raw,
    body: { reference: 'REF-U1', status: 'SUCCESS' },
    headers: { 'x-arifpay-signature': hmacSha256Hex(raw, secret) },
  });

  const mismatch = mockRes();
  await awashWebhook(signedReq(), mismatch);
  assert.equal(mismatch.statusCode, 409);
  assert.match(mismatch.body.message, /Currency mismatch/);
  assert.equal(transactionCalled, false, 'currency mismatch must not write');
  assert.equal(payment.status, 'PROCESSING');

  // Matching currency settles exactly once; replay short-circuits idempotently.
  patch(t, awashService, 'verifyTransaction', async () => {
    verifyCalls += 1;
    return { success: true, amount: 100, currency: 'ETB', reference: 'REF-U1' };
  });
  const events = [];
  patch(t, prisma, '$transaction', async (work) => {
    const tx = {
      payment: {
        updateMany: async ({ data }) => {
          if (!['PENDING', 'PROCESSING'].includes(payment.status)) return { count: 0 };
          Object.assign(payment, data);
          return { count: 1 };
        },
      },
      paymentEvent: {
        create: async ({ data }) => {
          events.push(data);
          return data;
        },
      },
    };
    return work(tx);
  });

  const ok = mockRes();
  await awashWebhook(signedReq(), ok);
  assert.equal(ok.statusCode, 200, JSON.stringify(ok.body));
  assert.equal(payment.status, 'SUCCESSFUL');
  assert.equal(events.length, 1);
  const callsAfterSettle = verifyCalls;

  const replay = mockRes();
  await awashWebhook(signedReq(), replay);
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.idempotent, true);
  assert.equal(verifyCalls, callsAfterSettle, 'replay must not re-verify with the provider');
  assert.equal(events.length, 1);
});

test('R-04 (inc5): payment status lookup rejects currency mismatch and settles conditionally once', async (t) => {
  const payment = {
    id: 'pay-u2',
    reference: 'REF-U2',
    provider: 'AWASH',
    status: 'PROCESSING',
    externalId: 'EXT-2',
    amount: 100,
    currency: 'ETB',
    expiresAt: new Date(Date.now() + 60_000),
  };
  patch(t, prisma.payment, 'findUnique', async () => payment);
  patch(t, awashService, 'verifyTransaction', async () => ({
    success: true,
    amount: 100,
    currency: 'USD',
    reference: 'REF-U2',
  }));

  await assert.rejects(() => paymentService.getStatus('REF-U2'), /currency/);
  assert.equal(payment.status, 'PROCESSING');

  patch(t, awashService, 'verifyTransaction', async () => ({
    success: true,
    amount: 100,
    currency: 'ETB',
    reference: 'REF-U2',
  }));
  const events = [];
  patch(t, prisma, '$transaction', async (work) => {
    const tx = {
      payment: {
        updateMany: async ({ where, data }) => {
          if (!where.status.in.includes(payment.status)) return { count: 0 };
          Object.assign(payment, data);
          return { count: 1 };
        },
        findUnique: async () => payment,
      },
      paymentEvent: {
        create: async ({ data }) => {
          events.push(data);
          return data;
        },
      },
    };
    return work(tx);
  });

  const settled = await paymentService.getStatus('REF-U2');
  assert.equal(settled.status, 'SUCCESSFUL');
  assert.equal(events.length, 1);

  // Second lookup sees the settled row and returns it without another event.
  const again = await paymentService.getStatus('REF-U2');
  assert.equal(again.status, 'SUCCESSFUL');
  assert.equal(events.length, 1);
});
