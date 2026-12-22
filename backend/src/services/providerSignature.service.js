/**
 * Provider signature helpers.
 *
 * Signatures are always computed over the exact received bytes. Re-serializing
 * a parsed JSON body is not byte-stable and must never be used for webhook
 * authentication.
 */

const crypto = require('crypto');

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''), 'utf8');
  const b = Buffer.from(String(right || ''), 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function hmacSha256Hex(payload, secret) {
  if (!secret) return null;
  if (typeof payload !== 'string' && !Buffer.isBuffer(payload)) return null;
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

function verifyHmacSignature(payload, signature, secret) {
  if (!secret || !signature) return false;
  const expected = hmacSha256Hex(payload, secret);
  if (!expected) return false;
  return safeEqual(expected.toLowerCase(), String(signature).trim().toLowerCase());
}

function hashPayload(value) {
  return crypto
    .createHash('sha256')
    .update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value))
    .digest('hex');
}

module.exports = {
  safeEqual,
  hmacSha256Hex,
  verifyHmacSignature,
  hashPayload,
};
