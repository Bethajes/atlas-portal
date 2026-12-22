/**
 * Increment 3 / R-06 deployment & seed security regressions.
 *
 * Proves, without touching any real database:
 *  1. Production deployment does not run demo seeds (render.yaml / package.json)
 *  2. Development seeding is allowed with an explicit strong demo password
 *  3. Test seeding is allowed the same way
 *  4. Existing administrator credentials are never overwritten by seeding
 *     or by bootstrap (create-if-missing only, audited no-op otherwise)
 *  5. Missing required production secrets fail closed (library + server.js)
 *  6. Demo accounts cannot be provisioned in production/staging
 *     (library + spawning prisma/seed.js, which must exit before any DB work)
 *  7. `prisma migrate deploy` cannot trigger a seed (no prisma.seed hook)
 *
 * The old published demo password is assembled at runtime so this file does
 * not itself reintroduce a credential string into the codebase.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const BACKEND_DIR = path.join(__dirname, '..');
const REPO_DIR = path.join(BACKEND_DIR, '..');

const {
  assertDemoSeedAllowed,
  assertSecureConfiguration,
  assertServerStartupEnvironment,
  collectSecureConfigurationIssues,
  resolveEnvironment,
  ConfigurationError,
} = require('../src/config/environment');
const { ensureSeedUser } = require('../prisma/seedSupport');
const {
  provisionInitialAdmin,
  rotateAdminPassword,
} = require('../src/services/adminProvisioning.service');
const { hashPassword, comparePassword } = require('../src/utils/hash');

const OLD_DEMO_PASSWORD = ['Test', '123!'].join('');
const OLD_ADMIN_PASSWORD = ['admin', '123'].join('');
const STRONG_DEMO_PASSWORD = 'DemoSeed!Pass2026';
const STRONG_ADMIN_PASSWORD = 'Bootstrap!Pass2026';
const ROTATED_PASSWORD = 'Rotated!Pass2026';

function validProductionEnv(overrides = {}) {
  return {
    APP_ENV: 'production',
    NODE_ENV: 'production',
    DATABASE_URL:
      'postgresql://atlas:Str0ngDbPass!2026@db.example.com:5432/atlas_portal?schema=public',
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    REFRESH_SECRET: crypto.randomBytes(32).toString('hex'),
    FRONTEND_URL: 'https://portal.example.edu.et',
    ...overrides,
  };
}

function fakeClient(existingUser = null) {
  const calls = { create: [], update: [], audit: [], resetDeleteMany: [] };
  const client = {
    calls,
    user: {
      findUnique: async ({ where }) =>
        existingUser && where.institutionalEmail === existingUser.institutionalEmail
          ? existingUser
          : null,
      create: async ({ data }) => {
        calls.create.push(data);
        return { ...data, createdAt: new Date() };
      },
      update: async ({ where, data }) => {
        calls.update.push({ where, data });
        Object.assign(existingUser, data);
        return existingUser;
      },
    },
    auditLog: {
      create: async ({ data }) => {
        calls.audit.push(data);
        return data;
      },
    },
    passwordResetToken: {
      deleteMany: async (args) => {
        calls.resetDeleteMany.push(args);
        return { count: 0 };
      },
    },
    $transaction: async (work) => work(client),
  };
  return client;
}

function runNode(args, envOverrides) {
  return spawnSync(process.execPath, args, {
    cwd: BACKEND_DIR,
    encoding: 'utf8',
    timeout: 20000,
    env: { ...process.env, ...envOverrides },
  });
}

function readRepoFile(relativePath) {
  return fs.readFileSync(path.join(REPO_DIR, relativePath), 'utf8');
}

// ── 1. Production deployment does not run demo seeds ──────────────────────

test('R-06 (1): Render build command runs migrations only, never a seed', () => {
  const render = readRepoFile('render.yaml');
  const buildLine = render
    .split('\n')
    .find((line) => line.includes('buildCommand:'));
  assert.ok(buildLine, 'render.yaml must define a buildCommand');
  assert.match(buildLine, /prisma migrate deploy/);
  assert.doesNotMatch(buildLine, /seed/i);
  assert.doesNotMatch(buildLine, /db push|migrate reset/);
});

test('R-06 (1): backend package scripts expose no production seed path', () => {
  const pkg = JSON.parse(readRepoFile('backend/package.json'));
  assert.equal(pkg.scripts.seed, undefined, 'plain "seed" script must not exist');
  assert.equal(pkg.scripts['seed:demo'], 'node prisma/seed.js');
  assert.match(pkg.scripts['db:migrate:deploy'], /prisma migrate deploy/);
  assert.doesNotMatch(pkg.scripts['db:migrate:deploy'], /seed/);
});

// ── 7. Migration deployment does not trigger seed execution ───────────────

test('R-06 (7): no prisma.seed hook, so migrate/db commands cannot seed', () => {
  const pkg = JSON.parse(readRepoFile('backend/package.json'));
  assert.equal(pkg.prisma, undefined, 'prisma.seed hook must be removed');
});

test('R-06 (7): no migration SQL contains demo accounts or credentials', () => {
  const migrationsDir = path.join(BACKEND_DIR, 'prisma', 'migrations');
  const sqlFiles = [];
  for (const entry of fs.readdirSync(migrationsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sqlPath = path.join(migrationsDir, entry.name, 'migration.sql');
    if (fs.existsSync(sqlPath)) sqlFiles.push(sqlPath);
  }
  assert.ok(sqlFiles.length > 0, 'expected migration files to scan');
  for (const file of sqlFiles) {
    const sql = fs.readFileSync(file, 'utf8');
    assert.ok(!sql.includes(OLD_DEMO_PASSWORD), `${file} embeds the old demo password`);
    assert.ok(!sql.includes(OLD_ADMIN_PASSWORD), `${file} embeds the old admin password`);
    assert.ok(!/INSERT INTO "User"/.test(sql), `${file} inserts user rows`);
  }
});

// ── 2 + 3. Development and test seeding still work ────────────────────────

test('R-06 (2): development demo seeding is allowed with a strong env password', async () => {
  const password = assertDemoSeedAllowed({
    APP_ENV: 'development',
    NODE_ENV: 'development',
    SEED_DEMO_PASSWORD: STRONG_DEMO_PASSWORD,
  });
  assert.equal(password, STRONG_DEMO_PASSWORD);

  const client = fakeClient(null);
  const { user, created } = await ensureSeedUser(client, {
    email: 'Demo.User@Atlas.EDU',
    name: 'Demo User',
    role: 'STUDENT',
    passwordHash: '$2b$12$fakehashvaluefortestonly0000000000000000000',
  });
  assert.equal(created, true);
  assert.equal(client.calls.create.length, 1);
  assert.equal(user.institutionalEmail, 'demo.user@atlas.edu');
  assert.equal(user.isFirstLogin, true, 'seeded users must change password at first login');
});

test('R-06 (3): test demo seeding is allowed with a strong env password', () => {
  const password = assertDemoSeedAllowed({
    APP_ENV: 'test',
    NODE_ENV: 'test',
    SEED_DEMO_PASSWORD: STRONG_DEMO_PASSWORD,
  });
  assert.equal(password, STRONG_DEMO_PASSWORD);
});

test('R-06 (2): demo seeding fails without SEED_DEMO_PASSWORD (no default exists)', () => {
  assert.throws(
    () =>
      assertDemoSeedAllowed({
        APP_ENV: 'development',
        NODE_ENV: 'development',
      }),
    (error) =>
      error instanceof ConfigurationError && /SEED_DEMO_PASSWORD/.test(error.message)
  );
});

test('R-06 (2): demo seeding rejects weak passwords', () => {
  assert.throws(
    () =>
      assertDemoSeedAllowed({
        APP_ENV: 'development',
        NODE_ENV: 'development',
        SEED_DEMO_PASSWORD: OLD_DEMO_PASSWORD,
      }),
    /does not meet the security policy/
  );
});

// ── 6. Demo accounts cannot be provisioned in production ──────────────────

test('R-06 (6): demo seeding is refused in production and staging', () => {
  for (const env of [
    { APP_ENV: 'production', NODE_ENV: 'production' },
    { APP_ENV: 'staging', NODE_ENV: 'production' },
    { APP_ENV: 'staging', NODE_ENV: 'staging' },
  ]) {
    assert.throws(
      () => assertDemoSeedAllowed({ ...env, SEED_DEMO_PASSWORD: STRONG_DEMO_PASSWORD }),
      (error) =>
        error instanceof ConfigurationError && /disabled|Use the administrator bootstrap/.test(error.message),
      `seed must be refused for ${env.APP_ENV}/${env.NODE_ENV}`
    );
  }
});

test('R-06 (6): spawning prisma/seed.js in production exits before any DB work', () => {
  const result = runNode(['prisma/seed.js'], {
    APP_ENV: 'production',
    NODE_ENV: 'production',
    SEED_DEMO_PASSWORD: STRONG_DEMO_PASSWORD,
  });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  assert.equal(result.status, 1, `seed.js must fail closed in production:\n${output}`);
  assert.match(output, /Refusing to seed demo data/);
  assert.match(output, /disabled in production/);
});

test('R-06 (6): ambiguous environments are refused instead of guessed', () => {
  assert.throws(
    () => resolveEnvironment({ APP_ENV: 'production', NODE_ENV: 'development' }),
    /disagree/
  );
  assert.equal(
    resolveEnvironment({ APP_ENV: 'staging', NODE_ENV: 'production' }),
    'staging',
    'staging may run with production Node runtime behavior'
  );
});

// ── 4. Existing administrator credentials are never overwritten ───────────

test('R-06 (4): demo seed returns existing users untouched (no password reset)', async () => {
  const existing = {
    id: 'admin-existing',
    institutionalEmail: 'admin@atlas.edu',
    name: 'Admin User',
    role: 'ADMIN',
    password: '$2b$12$preexistingoperatorchosenhash0000000000000000',
    isFirstLogin: false,
  };
  const client = fakeClient(existing);
  const { user, created } = await ensureSeedUser(client, {
    email: 'admin@atlas.edu',
    name: 'Admin User',
    role: 'ADMIN',
    passwordHash: '$2b$12$seedhashthatmustnotbeapplied000000000000000',
    extra: { adminRole: 'SUPER_ADMIN' },
  });
  assert.equal(created, false);
  assert.equal(user, existing);
  assert.equal(client.calls.create.length, 0);
  assert.equal(client.calls.update.length, 0);
  assert.equal(
    existing.password,
    '$2b$12$preexistingoperatorchosenhash0000000000000000',
    'existing password hash must be preserved byte-for-byte'
  );
});

test('R-06 (4): bootstrap is create-if-missing only and audits the skip', async () => {
  const existing = {
    id: 'admin-existing',
    institutionalEmail: 'root.admin@example.edu.et',
    name: 'Root Admin',
    role: 'ADMIN',
    adminRole: 'SUPER_ADMIN',
    password: '$2b$12$preexistingoperatorchosenhash0000000000000000',
    emailVerified: true,
    isFirstLogin: false,
  };
  const client = fakeClient(existing);
  const { created, admin } = await provisionInitialAdmin({
    client,
    env: validProductionEnv(),
    name: 'Root Admin',
    email: 'root.admin@example.edu.et',
    password: STRONG_ADMIN_PASSWORD,
  });
  assert.equal(created, false);
  assert.equal(client.calls.create.length, 0, 'bootstrap must not recreate existing accounts');
  assert.equal(client.calls.update.length, 0, 'bootstrap must not modify existing accounts');
  assert.equal(existing.password, '$2b$12$preexistingoperatorchosenhash0000000000000000');
  assert.equal(admin.password, undefined, 'returned admin must not contain a password hash');
  assert.equal(client.calls.audit.length, 1);
  assert.equal(client.calls.audit[0].action, 'ADMIN_BOOTSTRAP_SKIPPED');
  assert.equal(client.calls.audit[0].userId, 'admin-existing');
});

test('R-06 (4): bootstrap creates a hashed SUPER_ADMIN with forced first-login change', async () => {
  const client = fakeClient(null);
  const { created, admin } = await provisionInitialAdmin({
    client,
    env: validProductionEnv(),
    name: 'Root Admin',
    email: 'Root.Admin@Example.EDU.ET',
    password: STRONG_ADMIN_PASSWORD,
  });
  assert.equal(created, true);
  assert.equal(client.calls.create.length, 1);
  const createData = client.calls.create[0];
  assert.equal(createData.role, 'ADMIN');
  assert.equal(createData.adminRole, 'SUPER_ADMIN');
  assert.equal(createData.institutionalEmail, 'root.admin@example.edu.et');
  assert.equal(createData.isFirstLogin, true);
  assert.ok(
    await comparePassword(STRONG_ADMIN_PASSWORD, createData.password),
    'created password must be a bcrypt hash of the env-supplied password'
  );
  assert.notEqual(createData.password, STRONG_ADMIN_PASSWORD);
  assert.equal(admin.password, undefined);
  assert.equal(client.calls.audit.length, 1);
  assert.equal(client.calls.audit[0].action, 'ADMIN_BOOTSTRAPPED');
  assert.ok(
    !JSON.stringify(client.calls.audit[0].details).includes(STRONG_ADMIN_PASSWORD),
    'audit details must never contain the password'
  );
});

test('R-06 (4): bootstrap rejects weak passwords without creating anything', async () => {
  const client = fakeClient(null);
  await assert.rejects(
    provisionInitialAdmin({
      client,
      env: validProductionEnv(),
      name: 'Root Admin',
      email: 'root.admin@example.edu.et',
      password: OLD_ADMIN_PASSWORD,
    }),
    (error) => error.code === 'WEAK_PASSWORD'
  );
  assert.equal(client.calls.create.length, 0);
});

// ── 5. Missing production secrets fail safely ─────────────────────────────

test('R-06 (5): incomplete production configuration is reported per-variable', () => {
  const { issues } = collectSecureConfigurationIssues({
    APP_ENV: 'production',
    NODE_ENV: 'production',
  });
  const variables = issues.map((issue) => issue.variable);
  for (const expected of ['DATABASE_URL', 'JWT_SECRET', 'REFRESH_SECRET', 'FRONTEND_URL']) {
    assert.ok(variables.includes(expected), `missing ${expected} must be reported`);
  }
  assert.throws(
    () => assertSecureConfiguration({ APP_ENV: 'production', NODE_ENV: 'production' }),
    (error) =>
      error instanceof ConfigurationError &&
      /Missing or unsafe production configuration/.test(error.message)
  );
});

test('R-06 (5): placeholder production secrets are rejected', () => {
  const env = validProductionEnv({
    JWT_SECRET: 'change-me-with-a-long-random-hex-string',
    REFRESH_SECRET: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  });
  const variables = collectSecureConfigurationIssues(env).issues.map((i) => i.variable);
  assert.ok(variables.includes('JWT_SECRET'), 'placeholder JWT secret must be rejected');
  assert.ok(variables.includes('REFRESH_SECRET'), 'repetitive refresh secret must be rejected');
});

test('R-06 (5): a complete production configuration passes the startup gate', () => {
  assert.equal(assertServerStartupEnvironment(validProductionEnv()), 'production');
  assert.equal(
    assertServerStartupEnvironment({ APP_ENV: 'development', NODE_ENV: 'development' }),
    'development',
    'development keeps local defaults and must not require production secrets'
  );
});

test('R-06 (5): server.js exits non-zero instead of booting with missing secrets', () => {
  const result = runNode(['server.js'], {
    APP_ENV: 'production',
    NODE_ENV: 'production',
    DATABASE_URL: '',
    JWT_SECRET: '',
    REFRESH_SECRET: '',
    FRONTEND_URL: '',
    PORT: '0',
  });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  assert.equal(result.status, 1, `server must fail closed:\n${output}`);
  assert.match(output, /Refusing to start: Missing or unsafe production configuration/);
});

// ── Administrator rotation (secure credential rotation procedure) ─────────

test('R-06: rotation replaces the hash, forces re-login change, revokes resets, audits', async () => {
  const existing = {
    id: 'admin-1',
    institutionalEmail: 'root.admin@example.edu.et',
    name: 'Root Admin',
    role: 'ADMIN',
    adminRole: 'SUPER_ADMIN',
    password: await hashPassword(STRONG_ADMIN_PASSWORD),
    emailVerified: true,
    isFirstLogin: false,
  };
  const client = fakeClient(existing);
  const { admin } = await rotateAdminPassword({
    client,
    env: { APP_ENV: 'development', NODE_ENV: 'development' },
    email: 'root.admin@example.edu.et',
    newPassword: ROTATED_PASSWORD,
  });
  assert.equal(client.calls.update.length, 1);
  assert.ok(await comparePassword(ROTATED_PASSWORD, existing.password));
  assert.ok(
    !(await comparePassword(STRONG_ADMIN_PASSWORD, existing.password)),
    'old password must no longer verify'
  );
  assert.equal(existing.isFirstLogin, true, 'rotation must force a change at next login');
  assert.equal(client.calls.resetDeleteMany.length, 1, 'unused reset tokens must be revoked');
  assert.equal(client.calls.audit.length, 1);
  assert.equal(client.calls.audit[0].action, 'ADMIN_PASSWORD_ROTATED');
  assert.ok(!JSON.stringify(client.calls.audit[0].details).includes(ROTATED_PASSWORD));
  assert.equal(admin.password, undefined);
});

test('R-06: rotation refuses non-admins, unknown accounts, and unchanged passwords', async () => {
  const student = {
    id: 'stu-1',
    institutionalEmail: 'student@example.edu.et',
    name: 'Student',
    role: 'STUDENT',
    password: await hashPassword(STRONG_ADMIN_PASSWORD),
    isFirstLogin: false,
  };
  const studentClient = fakeClient(student);
  await assert.rejects(
    rotateAdminPassword({
      client: studentClient,
      env: { APP_ENV: 'development', NODE_ENV: 'development' },
      email: 'student@example.edu.et',
      newPassword: ROTATED_PASSWORD,
    }),
    (error) => error.code === 'NOT_AN_ADMIN'
  );
  assert.equal(studentClient.calls.update.length, 0);

  const emptyClient = fakeClient(null);
  await assert.rejects(
    rotateAdminPassword({
      client: emptyClient,
      env: { APP_ENV: 'development', NODE_ENV: 'development' },
      email: 'ghost@example.edu.et',
      newPassword: ROTATED_PASSWORD,
    }),
    (error) => error.code === 'ADMIN_NOT_FOUND'
  );

  const admin = {
    id: 'admin-1',
    institutionalEmail: 'root.admin@example.edu.et',
    name: 'Root Admin',
    role: 'ADMIN',
    password: await hashPassword(STRONG_ADMIN_PASSWORD),
    isFirstLogin: false,
  };
  const adminClient = fakeClient(admin);
  await assert.rejects(
    rotateAdminPassword({
      client: adminClient,
      env: { APP_ENV: 'development', NODE_ENV: 'development' },
      email: 'root.admin@example.edu.et',
      newPassword: STRONG_ADMIN_PASSWORD,
    }),
    (error) => error.code === 'PASSWORD_UNCHANGED'
  );
  assert.equal(adminClient.calls.update.length, 0);
});

test('R-06: bootstrap CLI fails closed when BOOTSTRAP_ADMIN_* are unset', () => {
  const result = runNode(['scripts/bootstrap-admin.js'], {
    APP_ENV: 'production',
    NODE_ENV: 'production',
    BOOTSTRAP_ADMIN_NAME: '',
    BOOTSTRAP_ADMIN_EMAIL: '',
    BOOTSTRAP_ADMIN_PASSWORD: '',
  });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  assert.equal(result.status, 1, `bootstrap must fail:\n${output}`);
  assert.match(output, /Missing required bootstrap variables/);
});

// ── Static scans: no working credentials in shipping code/docs ────────────

test('R-06: seed, deployment config, and legacy scripts contain no demo credentials', () => {
  const files = [
    'backend/prisma/seed.js',
    'backend/prisma/seedSupport.js',
    'backend/package.json',
    'render.yaml',
    'backend/seed-admin.js',
    'backend/test-user.js',
    'backend/test-login.js',
    'backend/test-auth-controller.js',
    'backend/seed-dept-head.js',
    'backend/test-course.sh',
    'SYSTEM_STATUS.md',
    'DEPLOYMENT.md',
  ];
  for (const relative of files) {
    const content = readRepoFile(relative);
    assert.ok(
      !content.includes(OLD_DEMO_PASSWORD),
      `${relative} must not publish the old demo password`
    );
    assert.ok(
      !content.includes(OLD_ADMIN_PASSWORD),
      `${relative} must not publish the old admin password`
    );
  }
});

test('R-06: server startup validates the secure environment before listening', () => {
  const server = readRepoFile('backend/server.js');
  const guardIndex = server.indexOf('assertServerStartupEnvironment(process.env)');
  const listenIndex = server.indexOf('app.listen');
  assert.ok(guardIndex > 0, 'server.js must call the startup environment gate');
  assert.ok(listenIndex > guardIndex, 'gate must run before app.listen');
});
