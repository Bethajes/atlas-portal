/**
 * Admissions account-creation helpers. Verifies the institutional email
 * domain/collision handling and student ID generation without writing to the
 * database.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  generateInstitutionalEmail,
  generateStudentId,
  generateTemporaryPassword,
} = require('../src/controllers/registrar.controller');

function emailClient(existingEmails = []) {
  const existing = new Set(existingEmails);
  return {
    user: {
      findUnique: async ({ where }) => (
        existing.has(where.institutionalEmail)
          ? { id: 'existing-user', institutionalEmail: where.institutionalEmail }
          : null
      ),
    },
  };
}

test('institutional email uses the ngu.edu.et domain and normalized names', async () => {
  const email = await generateInstitutionalEmail('John', 'Doe', emailClient());
  assert.equal(email, 'john.doe@ngu.edu.et');

  const cleaned = await generateInstitutionalEmail('Mary Jane', "O'Neil", emailClient());
  assert.equal(cleaned, 'maryjane.oneil@ngu.edu.et');

  const fallback = await generateInstitutionalEmail('', '', emailClient());
  assert.equal(fallback, 'student.student@ngu.edu.et');
});

test('institutional email retries with a numeric suffix on collision', async () => {
  const client = emailClient(['john.doe@ngu.edu.et', 'john.doe1@ngu.edu.et']);
  const email = await generateInstitutionalEmail('John', 'Doe', client);
  assert.equal(email, 'john.doe2@ngu.edu.et');
});

test('student IDs use the department prefix, year, and next sequence', async () => {
  const yearSuffix = new Date().getFullYear().toString().slice(-2);
  let countQuery = null;

  const client = {
    student: {
      count: async (args) => {
        countQuery = args;
        return 4;
      },
    },
  };

  const studentId = await generateStudentId(client, 'CS');
  assert.equal(studentId, `CS-${yearSuffix}-0005`);
  assert.match(studentId, /^CS-\d{2}-0005$/);
  assert.deepEqual(countQuery.where.studentId.startsWith, `CS-${yearSuffix}-`);
});

test('student ID department codes are normalized safely', async () => {
  const client = { student: { count: async () => 0 } };
  const yearSuffix = new Date().getFullYear().toString().slice(-2);

  assert.equal(await generateStudentId(client, 'Computer Science'), `COM-${yearSuffix}-0001`);
  assert.equal(await generateStudentId(client, 'cs'), `CS-${yearSuffix}-0001`);
  assert.equal(await generateStudentId(client, ''), `GEN-${yearSuffix}-0001`);
  assert.equal(await generateStudentId(client, undefined), `GEN-${yearSuffix}-0001`);
});

test('temporary passwords are randomized and include required character classes', () => {
  const first = generateTemporaryPassword();
  const second = generateTemporaryPassword();

  assert.match(first, /^[0-9a-f]{8}A1!$/);
  assert.match(second, /^[0-9a-f]{8}A1!$/);
  assert.notEqual(first, second);
});
