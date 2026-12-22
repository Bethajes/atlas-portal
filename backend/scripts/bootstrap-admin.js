#!/usr/bin/env node
/**
 * Controlled initial-administrator provisioning.
 *
 * Usage (from backend/, with production DATABASE_URL etc. configured):
 *   BOOTSTRAP_ADMIN_NAME="..." \
 *   BOOTSTRAP_ADMIN_EMAIL="admin@ngu.edu.et" \
 *   BOOTSTRAP_ADMIN_PASSWORD="<strong unique password>" \
 *   npm run admin:bootstrap
 *
 * The password is read only from the environment, never from CLI arguments
 * (which leak into shell history and process listings). It is not printed.
 * Unset BOOTSTRAP_ADMIN_* afterwards. If the account already exists this
 * script is a no-op and never changes its password. See DEPLOYMENT.md.
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const prisma = require('../src/services/prisma');
const {
  provisionInitialAdmin,
  readBootstrapCredentialsFromEnv,
} = require('../src/services/adminProvisioning.service');

async function main() {
  const credentials = readBootstrapCredentialsFromEnv(process.env);
  const { created, admin } = await provisionInitialAdmin({
    client: prisma,
    env: process.env,
    ...credentials,
  });

  if (created) {
    console.log(`Administrator created: ${admin.institutionalEmail} (${admin.id})`);
    console.log('The administrator must change this password at first login.');
  } else {
    console.log(
      `Administrator already exists: ${admin.institutionalEmail} (${admin.id}). No changes were made.`
    );
  }
}

main()
  .catch((error) => {
    console.error(`Bootstrap failed: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
