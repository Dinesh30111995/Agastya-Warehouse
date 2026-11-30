const crypto = require('crypto');

/**
 * Password hashing with scrypt from Node's standard library.
 *
 * scrypt is memory-hard, which is what makes GPU cracking expensive. Parameters
 * follow the OWASP minimum of N >= 2^15 with r = 8, p = 1.
 *
 * Stored format (self-describing, so parameters can be raised later without
 * invalidating existing hashes):
 *   scrypt$N$r$p$<salt-base64>$<hash-base64>
 */

const N = 32768; // 2^15 CPU/memory cost
const R = 8;     // block size
const P = 1;     // parallelisation
const SALT_BYTES = 16;
const KEY_BYTES = 64;

// scrypt needs roughly 128 * N * r bytes; give it headroom over the 32 MB default.
const MAX_MEM = 128 * N * R * 2;

function scrypt(password, salt, { n = N, r = R, p = P } = {}) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      Buffer.from(password, 'utf8'),
      salt,
      KEY_BYTES,
      { N: n, r, p, maxmem: Math.max(MAX_MEM, 128 * n * r * 2) },
      (err, key) => (err ? reject(err) : resolve(key))
    );
  });
}

async function hashPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('Password must be a non-empty string');
  }
  const salt = crypto.randomBytes(SALT_BYTES);
  const key = await scrypt(password, salt);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

/**
 * Verifies a password against a stored hash in constant time.
 * Returns false rather than throwing on a malformed hash, so a corrupt record
 * cannot be distinguished from a wrong password.
 */
async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;

  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return false;

  let salt;
  let expected;
  try {
    salt = Buffer.from(parts[4], 'base64');
    expected = Buffer.from(parts[5], 'base64');
  } catch {
    return false;
  }
  if (salt.length === 0 || expected.length === 0) return false;

  let actual;
  try {
    actual = await scrypt(password, salt, { n, r, p });
  } catch {
    return false;
  }

  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/**
 * A hash of a throwaway value, used to spend comparable CPU time when no
 * account matches. Without this, a fast rejection reveals which emails exist.
 */
let decoyHash = null;
async function spendVerificationTime() {
  if (!decoyHash) decoyHash = await hashPassword(crypto.randomBytes(16).toString('hex'));
  await verifyPassword('not-the-password', decoyHash);
}

/** Basic strength floor for passwords this app creates. */
function checkStrength(password) {
  const problems = [];
  if (typeof password !== 'string' || password.length < 12) {
    problems.push('must be at least 12 characters');
  }
  if (!/[a-z]/.test(password)) problems.push('needs a lowercase letter');
  if (!/[A-Z]/.test(password)) problems.push('needs an uppercase letter');
  if (!/[0-9]/.test(password)) problems.push('needs a digit');
  return problems;
}

module.exports = { hashPassword, verifyPassword, spendVerificationTime, checkStrength };
