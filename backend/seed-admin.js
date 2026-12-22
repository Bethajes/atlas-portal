#!/usr/bin/env node
/**
 * DEPRECATED - disabled.
 *
 * This legacy script created admin/registrar accounts with hardcoded,
 * publicly known passwords. It has been neutralized intentionally.
 *
 * Use instead:
 *   - Initial administrator:  scripts/bootstrap-admin.js (DEPLOYMENT.md)
 *   - Development demo data:  npm run seed:demo  (development/test only)
 */
console.error(
  'seed-admin.js is disabled: it contained hardcoded credentials. ' +
    'Use npm run admin:bootstrap (see DEPLOYMENT.md).'
);
process.exit(1);
