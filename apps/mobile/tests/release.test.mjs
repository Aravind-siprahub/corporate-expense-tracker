import assert from 'node:assert/strict';
import test from 'node:test';
import { validateReleaseUrl } from '../scripts/check-release.cjs';
import { LoginSchema, RegisterSchema, ResetPasswordSchema, isValidGstin } from '../../../packages/validators/index.ts';

test('production requires a usable HTTPS API base URL', () => {
  assert.doesNotThrow(() => validateReleaseUrl('https://api.example.com'));
  for (const url of [undefined, '', 'api.example.com', 'http://api.example.com', 'https://user:pass@api.example.com', 'https://api.example.com/?debug=1', 'https://api.example.com/']) {
    assert.throws(() => validateReleaseUrl(url));
  }
});

test('shared auth schemas preserve existing login passwords and validate new passwords', () => {
  assert.ok(LoginSchema.safeParse({ email: 'person@example.com', password: 'old' }).success);
  assert.ok(!LoginSchema.safeParse({ email: 'person', password: '' }).success);
  assert.ok(!RegisterSchema.safeParse({ name: 'P', email: 'person@example.com', password: 'short' }).success);
  assert.ok(!ResetPasswordSchema.safeParse({ email: 'person@example.com', code: '12', newPassword: 'long-enough' }).success);
});

test('supplier GSTIN checks the checksum', () => {
  assert.ok(isValidGstin('27AAPFU0939F1ZV'));
  assert.ok(!isValidGstin('27AAPFU0939F1Z0'));
});
