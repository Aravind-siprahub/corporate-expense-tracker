import assert from 'node:assert/strict';
import test from 'node:test';
import {
  settingsOrganisationInput,
  settingsProfileInput,
} from '../../../packages/validators/index.ts';

test('saving a profile without a password change sends only normalised profile fields', () => {
  assert.deepEqual(
    settingsProfileInput(' Test Administrator ', 'ADMIN@example.test ', '', ''),
    {
      name: 'Test Administrator',
      email: 'admin@example.test',
    }
  );
  assert.throws(
    () => settingsProfileInput('Administrator', 'invalid', '', ''),
    /work email/
  );
});

test('changing a password requires both fields and the backend password length', () => {
  const oldPassword = 'test-current-password';
  const newPassword = 'test-new-password';
  assert.throws(
    () =>
      settingsProfileInput(
        'Administrator',
        'admin@example.test',
        '',
        newPassword
      ),
    /current password/
  );
  assert.throws(
    () =>
      settingsProfileInput(
        'Administrator',
        'admin@example.test',
        oldPassword,
        ''
      ),
    /new password/
  );
  assert.throws(
    () =>
      settingsProfileInput(
        'Administrator',
        'admin@example.test',
        oldPassword,
        'short'
      ),
    /8 to 128/
  );
  assert.equal(
    settingsProfileInput(
      'Administrator',
      'admin@example.test',
      oldPassword,
      newPassword
    ).newPassword,
    newPassword
  );
});

test('organisation settings clear optional fields and reject invalid names and GSTINs', () => {
  assert.deepEqual(settingsOrganisationInput(' Finance QA ', ' ', ''), {
    name: 'Finance QA',
    legalName: null,
    gstin: null,
  });
  assert.throws(
    () => settingsOrganisationInput('', '', ''),
    /organisation name/
  );
  assert.throws(
    () => settingsOrganisationInput('Finance QA', 'x', ''),
    /registered name/
  );
  assert.throws(
    () => settingsOrganisationInput('Finance QA', '', 'invalid'),
    /GSTIN/
  );
});
