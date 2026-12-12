/**
 * Institutional policy settings.
 *
 * Policies are stored in the SystemSetting table as JSON values so that
 * thresholds (credit limits, progression requirements, graduation rules)
 * are configurable by administrators instead of being hard-coded in
 * controllers. Every read falls back to the documented default when a
 * setting has not been persisted yet, which keeps existing installations
 * working without a data migration.
 */

const prisma = require('./prisma');

const REGISTRAR_ROLES = [
  'SENIOR_REGISTRAR',
  'ADMISSIONS_OFFICER',
  'REGISTRATION_OFFICER',
  'FINANCE_OFFICER',
  'RECORDS_OFFICER',
];

const REGISTRAR_PERMISSIONS = [
  'dashboard.view',
  'admissions.view',
  'admissions.review',
  'admissions.accept',
  'registrations.view',
  'registrations.approve',
  'registrations.reject',
  'students.view',
  'students.progress',
  'students.graduate',
  'finance.view',
  'finance.manage',
  'semesters.manage',
  'documents.download',
  'notifications.send',
];

const DEFAULT_REGISTRAR_PERMISSION_MATRIX = {
  SENIOR_REGISTRAR: [...REGISTRAR_PERMISSIONS],
  ADMISSIONS_OFFICER: [
    'dashboard.view',
    'admissions.view',
    'admissions.review',
    'admissions.accept',
    'students.view',
    'documents.download',
    'notifications.send',
  ],
  REGISTRATION_OFFICER: [
    'dashboard.view',
    'registrations.view',
    'registrations.approve',
    'registrations.reject',
    'students.view',
    'students.progress',
    'semesters.manage',
    'documents.download',
    'notifications.send',
  ],
  FINANCE_OFFICER: [
    'dashboard.view',
    'students.view',
    'finance.view',
    'finance.manage',
    'documents.download',
  ],
  RECORDS_OFFICER: [
    'dashboard.view',
    'students.view',
    'students.graduate',
    'documents.download',
  ],
};

const DEFAULT_SETTINGS = {
  'registration.maxCreditsPerSemester': {
    value: 21,
    description: 'Maximum credit hours a student may register for in one semester.',
  },
  'registration.minCreditsPerSemester': {
    value: 12,
    description: 'Minimum credit hours a full-time student should register for.',
  },
  'registration.requireFinancialClearance': {
    value: true,
    description: 'Block registration while the student has unpaid, overdue invoices.',
  },
  'registration.financialClearanceGraceAmount': {
    value: 0,
    description: 'Outstanding balance (ETB) tolerated before registration is blocked.',
  },
  'registration.lateFeeAmount': {
    value: 0,
    description: 'Late registration fee (ETB) applied when a late registration request is approved.',
  },
  'registration.allowLateRegistrationRequests': {
    value: true,
    description: 'Allow students to submit late registration requests after the normal window closes.',
  },
  'academic.progressionMinCredits': {
    value: { 1: 24, 2: 56, 3: 88 },
    description: 'Completed credits required to move from one academic year to the next.',
  },
  'academic.progressionMinCGPA': {
    value: 2.0,
    description: 'Minimum cumulative GPA required for academic progression.',
  },
  'academic.graduationMinCGPA': {
    value: 2.0,
    description: 'Default minimum cumulative GPA required for graduation (program value wins).',
  },
  'academic.passingGradePoints': {
    value: 1.0,
    description: 'Minimum grade point that counts as a passed course.',
  },
  'academic.passingScore': {
    value: 50,
    description: 'Minimum numeric score that counts as passing when no letter grade is present.',
  },
  'academic.maxInstructorWeeklyHours': {
    value: 20,
    description: 'Maximum weekly contact hours before an instructor is flagged as overloaded.',
  },
  'academic.exitExamRequired': {
    value: false,
    description: 'When enabled, students must pass the configured exit exam before graduation.',
  },
  'academic.exitExamName': {
    value: 'National Exit Examination',
    description: 'Display name used for the graduation exit exam requirement.',
  },
  'academic.exitExamPassScore': {
    value: 50,
    description: 'Minimum score (percentage) required to pass the exit exam when a numeric score is recorded.',
  },
  'integration.ministry.enabled': {
    value: false,
    description: 'Enable Ministry of Education integration workflows. Keep disabled until official endpoints/credentials are authorized.',
  },
  'integration.ministry.baseUrl': {
    value: '',
    description: 'Configured Ministry of Education API base URL (set only after institutional authorization).',
  },
  'integration.ministry.authMode': {
    value: 'NONE',
    description: 'Authentication mode for Ministry integration (e.g. NONE, API_KEY, OAUTH2). Placeholder until official spec is confirmed.',
  },
  'registrar.permissions': {
    value: DEFAULT_REGISTRAR_PERMISSION_MATRIX,
    description: 'Configurable permission matrix for registrar sub-roles.',
  },
};

function clone(value) {
  if (value === null || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value));
}

function defaultEntry(key) {
  return DEFAULT_SETTINGS[key] || null;
}

/**
 * Read a single setting. Returns the persisted value when present, otherwise
 * the documented default. Never throws: a missing table or database error
 * degrades to the default so policy reads cannot take the API down.
 */
async function getSetting(key) {
  const fallback = defaultEntry(key);
  try {
    const row = await prisma.systemSetting.findUnique({ where: { key } });
    if (row) return clone(row.value);
  } catch (error) {
    // Settings must never break business flows; fall through to the default.
  }
  return fallback ? clone(fallback.value) : null;
}

async function getNumberSetting(key) {
  const value = await getSetting(key);
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

async function getBooleanSetting(key) {
  return Boolean(await getSetting(key));
}

/**
 * Read several settings at once with a single query.
 */
async function getSettings(keys) {
  const result = {};
  let rows = [];
  try {
    rows = await prisma.systemSetting.findMany({ where: { key: { in: keys } } });
  } catch (error) {
    rows = [];
  }
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  for (const key of keys) {
    result[key] = stored.has(key)
      ? clone(stored.get(key))
      : (defaultEntry(key) ? clone(defaultEntry(key).value) : null);
  }
  return result;
}

/**
 * Persist a setting. `client` may be a transaction client so policy changes
 * commit atomically with related writes.
 */
async function setSetting(key, value, updatedById = null, client = prisma) {
  const description = defaultEntry(key)?.description ?? null;
  return client.systemSetting.upsert({
    where: { key },
    update: { value: value, updatedById },
    create: { key, value: value, description, updatedById },
  });
}

/**
 * Insert defaults that are not yet present. Existing values are preserved.
 */
async function ensureDefaultSettings(client = prisma) {
  for (const [key, entry] of Object.entries(DEFAULT_SETTINGS)) {
    const existing = await client.systemSetting.findUnique({ where: { key } });
    if (!existing) {
      await client.systemSetting.create({
        data: { key, value: entry.value, description: entry.description },
      });
    }
  }
}

function effectiveRegistrarRole(userOrRole) {
  const role = typeof userOrRole === 'string' ? userOrRole : userOrRole?.registrarRole;
  return REGISTRAR_ROLES.includes(role) ? role : 'SENIOR_REGISTRAR';
}

function normalizeRegistrarPermissionMatrix(value) {
  const matrix = {};
  for (const role of REGISTRAR_ROLES) {
    const configured = value?.[role];
    if (Array.isArray(configured)) {
      matrix[role] = [...new Set(configured.filter((permission) => REGISTRAR_PERMISSIONS.includes(permission)))];
    } else {
      matrix[role] = [...DEFAULT_REGISTRAR_PERMISSION_MATRIX[role]];
    }
  }
  return matrix;
}

async function getRegistrarPermissionMatrix() {
  return normalizeRegistrarPermissionMatrix(await getSetting('registrar.permissions'));
}

function hasRegistrarPermission(matrix, registrarRole, permission) {
  const role = effectiveRegistrarRole(registrarRole);
  return (matrix?.[role] || []).includes(permission);
}

module.exports = {
  DEFAULT_SETTINGS,
  REGISTRAR_ROLES,
  REGISTRAR_PERMISSIONS,
  DEFAULT_REGISTRAR_PERMISSION_MATRIX,
  getSetting,
  getNumberSetting,
  getBooleanSetting,
  getSettings,
  setSetting,
  ensureDefaultSettings,
  effectiveRegistrarRole,
  normalizeRegistrarPermissionMatrix,
  getRegistrarPermissionMatrix,
  hasRegistrarPermission,
};
