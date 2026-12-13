const test = require('node:test');
const assert = require('node:assert/strict');
const { validPassword, normalizeEmail } = require('../middleware/inputSecurity');
test('validates password type and bcrypt byte limit', () => {
  assert.equal(validPassword('123456'), true);
  assert.equal(validPassword('short'), false);
  assert.equal(validPassword('a'.repeat(72)), true);
  assert.equal(validPassword('a'.repeat(73)), false);
  assert.equal(validPassword('é'.repeat(37)), false);
  assert.equal(validPassword(null), false);
  assert.equal(validPassword(['123456']), false);
});
test('normalizes email and rejects malformed types', () => {
  assert.equal(normalizeEmail(' A@EXAMPLE.COM '), 'a@example.com');
  assert.equal(normalizeEmail(null), '');
  assert.equal(normalizeEmail(['a@example.com']), '');
});
