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

module.exports = {
  DEFAULT_SETTINGS,
  getSetting,
  getNumberSetting,
  getBooleanSetting,
  getSettings,
  setSetting,
  ensureDefaultSettings,
};
