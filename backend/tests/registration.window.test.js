/**
 * Registration window and eligibility helpers.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getRegistrationState,
  isRegistrationWindowOpen,
  canStudentAttemptRegistration,
} = require('../src/utils/registrationWindow');

const DAY = 24 * 60 * 60 * 1000;

function semesterWith(startOffsetDays, endOffsetDays) {
  return {
    registrationStart: new Date(Date.now() + startOffsetDays * DAY),
    registrationEnd: new Date(Date.now() + endOffsetDays * DAY),
  };
}

test('missing semesters report a closed registration window', () => {
  const state = getRegistrationState(null);
  assert.equal(state.state, 'CLOSED');
  assert.match(state.message, /No active semester/);
});

test('a future window is upcoming and an active window is open', () => {
  const upcoming = getRegistrationState(semesterWith(5, 10));
  assert.equal(upcoming.state, 'UPCOMING');
  assert.ok(upcoming.daysUntilOpen >= 4);

  const open = getRegistrationState(semesterWith(-1, 1));
  assert.equal(open.state, 'OPEN');
  assert.equal(isRegistrationWindowOpen(semesterWith(-1, 1)), true);
});

test('the registration end date is inclusive for the whole day', () => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const state = getRegistrationState({
    registrationStart: new Date(today.getTime() - 2 * DAY),
    registrationEnd: today,
  });
  assert.equal(state.state, 'OPEN');
});

test('a past window is closed', () => {
  const state = getRegistrationState(semesterWith(-10, -5));
  assert.equal(state.state, 'CLOSED');
  assert.equal(isRegistrationWindowOpen(semesterWith(-10, -5)), false);
});

test('lifecycle status gates registration eligibility', () => {
  assert.deepEqual(canStudentAttemptRegistration(null), {
    ok: false,
    reason: 'Student not found',
  });

  for (const status of ['SUSPENDED', 'WITHDRAWN', 'DROPPED']) {
    const result = canStudentAttemptRegistration({ status, academicLevel: 'FRESHMAN' });
    assert.equal(result.ok, false, status);
  }

  assert.equal(
    canStudentAttemptRegistration({ status: 'ACTIVE', academicLevel: 'APPLICANT' }).ok,
    false
  );
  assert.equal(
    canStudentAttemptRegistration({ status: 'ACTIVE', academicLevel: 'ADMITTED' }).ok,
    false
  );
  assert.equal(
    canStudentAttemptRegistration({ status: 'GRADUATED', academicLevel: 'GRADUATED' }).ok,
    false
  );
  assert.equal(
    canStudentAttemptRegistration({ status: 'ACTIVE', academicLevel: 'FRESHMAN' }).ok,
    true
  );
  assert.equal(
    canStudentAttemptRegistration({ status: 'PROBATION', academicLevel: 'SOPHOMORE' }).ok,
    true
  );
});
