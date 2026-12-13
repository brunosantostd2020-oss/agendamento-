'use strict';
function validPassword(value) {
  return typeof value === 'string' && value.length >= 6 && Buffer.byteLength(value, 'utf8') <= 72;
}
function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}
module.exports = { validPassword, normalizeEmail };
