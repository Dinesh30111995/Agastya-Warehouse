const config = require('../config');

/**
 * Failed sign-in throttling.
 *
 * This matters more than usual here: MST_USER passwords are short, shared and
 * stored in plaintext, so an unthrottled login endpoint would let anyone walk
 * the whole user list with a handful of guesses. Counting per email and per IP
 * separately blunts both targeted guessing and spraying one password across
 * many accounts.
 */

const buckets = new Map();

const now = () => Date.now();
const keyFor = (kind, value) => `${kind}:${String(value || '').toLowerCase()}`;

/** Allowance for this identifier kind, falling back to the stricter email limit. */
function limitFor(kind) {
  const limits = config.auth.maxAttempts;
  if (typeof limits === 'number') return limits;
  return limits[kind] ?? limits.email ?? 8;
}

function peek(kind, value) {
  const key = keyFor(kind, value);
  const bucket = buckets.get(key);
  if (!bucket) return { failures: 0, lockedUntil: 0, locked: false };
  if (bucket.lockedUntil && bucket.lockedUntil <= now()) {
    buckets.delete(key);
    return { failures: 0, lockedUntil: 0, locked: false };
  }
  // Failures decay once the window passes with no further attempts.
  if (!bucket.lockedUntil && now() - bucket.lastFailureAt > config.auth.lockoutWindow) {
    buckets.delete(key);
    return { failures: 0, lockedUntil: 0, locked: false };
  }
  return {
    failures: bucket.failures,
    lockedUntil: bucket.lockedUntil || 0,
    locked: !!bucket.lockedUntil && bucket.lockedUntil > now(),
  };
}

/** Checks every identifier, returning the longest active lock. */
function check(identifiers) {
  let retryAfterMs = 0;
  for (const [kind, value] of identifiers) {
    const state = peek(kind, value);
    if (state.locked) retryAfterMs = Math.max(retryAfterMs, state.lockedUntil - now());
  }
  return { allowed: retryAfterMs === 0, retryAfterMs };
}

function recordFailure(identifiers) {
  for (const [kind, value] of identifiers) {
    const key = keyFor(kind, value);
    const bucket = buckets.get(key) || { failures: 0, lastFailureAt: 0, lockedUntil: 0 };
    bucket.failures += 1;
    bucket.lastFailureAt = now();
    if (bucket.failures >= limitFor(kind)) {
      bucket.lockedUntil = now() + config.auth.lockoutWindow;
    }
    buckets.set(key, bucket);
  }
}

function recordSuccess(identifiers) {
  for (const [kind, value] of identifiers) buckets.delete(keyFor(kind, value));
}

function sweep() {
  const t = now();
  for (const [key, b] of buckets) {
    const expired = b.lockedUntil ? b.lockedUntil <= t
      : t - b.lastFailureAt > config.auth.lockoutWindow;
    if (expired) buckets.delete(key);
  }
}

const size = () => buckets.size;
const reset = () => buckets.clear();

module.exports = { check, recordFailure, recordSuccess, peek, sweep, size, reset };
