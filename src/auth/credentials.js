const crypto = require('crypto');
const { verifyPassword: verifyScrypt } = require('./passwords');

/**
 * Verifies a supplied password against whatever is stored in MST_USER.PASS.
 *
 * MST_USER.PASS currently holds plaintext. We cannot change that here: the
 * database and its schema are off limits. What we can do is make the
 * comparison itself safe and leave a seam so that the day those values become
 * hashes, this is the only function that needs to recognise them.
 *
 * Detection is by format, so plaintext and hashed rows can coexist during any
 * future migration.
 */

/** Comparing digests keeps the time constant regardless of length or content. */
function constantTimeEquals(a, b) {
  const ha = crypto.createHash('sha256').update(String(a), 'utf8').digest();
  const hb = crypto.createHash('sha256').update(String(b), 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

const FORMATS = [
  { name: 'scrypt', test: (s) => s.startsWith('scrypt$'), verify: (p, s) => verifyScrypt(p, s) },
  {
    name: 'plaintext',
    test: () => true,
    verify: async (p, s) => constantTimeEquals(p, s),
  },
];

function storedFormat(stored) {
  if (typeof stored !== 'string' || stored === '') return null;
  return FORMATS.find((f) => f.test(stored)) || null;
}

/**
 * @returns {Promise<{ok: boolean, format: string|null}>}
 */
async function verifyCredential(supplied, stored) {
  const format = storedFormat(stored);
  if (!format || typeof supplied !== 'string' || supplied === '') {
    return { ok: false, format: format ? format.name : null };
  }
  return { ok: await format.verify(supplied, stored), format: format.name };
}

module.exports = { verifyCredential, storedFormat, constantTimeEquals };
