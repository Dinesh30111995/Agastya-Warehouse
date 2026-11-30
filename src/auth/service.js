const config = require('../config');
const repo = require('./userRepository');
const { verifyCredential } = require('./credentials');
const { spendVerificationTime } = require('./passwords');
const rateLimit = require('./rateLimit');
const sessions = require('./sessions');

/**
 * POC sign-in allow list.
 *
 * Only the addresses in config.auth.allowedEmails may sign in. An empty list
 * means no restriction. Checked before the database is touched, so a blocked
 * address costs nothing and reveals nothing about whether it exists.
 */
const isAllowedEmail = (email) => config.auth.allowedEmails.length === 0
  || config.auth.allowedEmails.includes(email);

const BLOCKED_MESSAGE = 'This is a proof of concept. Sign-in is limited to the '
  + 'authorised account; please contact the administrator for access.';

/**
 * Sign-in orchestration against the existing MST_USER table.
 *
 * Rules applied here:
 *  - One generic failure message. The caller cannot tell an unknown email from
 *    a wrong password, so the endpoint can't be used to enumerate accounts.
 *  - Comparable work is done even when no account matches, so response time
 *    does not leak whether the email exists.
 *  - Email is not unique in MST_USER. When several active rows share an
 *    address, the lowest ID whose password matches wins, deterministically,
 *    and the result flags the ambiguity instead of hiding it.
 */

const GENERIC_FAILURE = 'Email or password is incorrect.';

async function login({ email, password, ip, userAgent }) {
  const normalisedEmail = String(email || '').trim().toLowerCase();

  if (!normalisedEmail || !password) {
    return { ok: false, status: 400, error: 'Email and password are both required.' };
  }

  // POC: everyone except the allowed account is refused here, before any
  // query runs and before the throttle is touched. A blocked address cannot
  // consume another account's attempt budget.
  if (!isAllowedEmail(normalisedEmail)) {
    console.warn(`[auth] blocked sign-in attempt for ${normalisedEmail} from ${ip}`);
    return { ok: false, status: 403, error: BLOCKED_MESSAGE };
  }

  const identifiers = [['email', normalisedEmail], ['ip', ip]];

  const limit = rateLimit.check(identifiers);
  if (!limit.allowed) {
    const seconds = Math.ceil(limit.retryAfterMs / 1000);
    return {
      ok: false,
      status: 429,
      error: `Too many failed attempts. Try again in ${Math.ceil(seconds / 60)} minute(s).`,
      retryAfterSeconds: seconds,
    };
  }

  const candidates = await repo.findActiveByEmail(normalisedEmail);

  if (candidates.length === 0) {
    // Spend similar CPU to a real verification before failing.
    await spendVerificationTime();
    rateLimit.recordFailure(identifiers);
    return { ok: false, status: 401, error: GENERIC_FAILURE };
  }

  // Check every candidate so the work does not depend on which row matches.
  let matched = null;
  let format = null;
  for (const row of candidates) {
    const result = await verifyCredential(password, row.PASS);
    if (result.ok && !matched) { matched = row; format = result.format; }
  }

  if (!matched) {
    rateLimit.recordFailure(identifiers);
    return { ok: false, status: 401, error: GENERIC_FAILURE };
  }

  rateLimit.recordSuccess(identifiers);

  const ambiguous = candidates.length > 1;
  const user = repo.toPublicUser(matched, {
    // Surfaced so the signed-in user can see which row they became.
    ambiguousEmail: ambiguous,
    matchedRowCount: candidates.length,
    credentialFormat: format,
  });

  // A fresh session id on every login closes session fixation.
  const session = sessions.create(user, { ip, userAgent });

  return { ok: true, status: 200, user, session, ambiguous };
}

function logout(sessionId) {
  return sessions.destroy(sessionId);
}

/** Re-reads the user so a disabled or deleted account loses access promptly. */
async function refresh(session) {
  const row = await repo.findActiveById(session.userId);
  if (!row) {
    sessions.destroy(session.id);
    return null;
  }

  // Also enforced here, not just at login: a session created before the allow
  // list changed would otherwise survive it.
  if (!isAllowedEmail(String(row.EMAIL || '').trim().toLowerCase())) {
    sessions.destroy(session.id);
    return null;
  }
  session.user = repo.toPublicUser(row, {
    ambiguousEmail: session.user.ambiguousEmail,
    matchedRowCount: session.user.matchedRowCount,
    credentialFormat: session.user.credentialFormat,
  });
  return session.user;
}

module.exports = {
  login, logout, refresh, isAllowedEmail, GENERIC_FAILURE, BLOCKED_MESSAGE,
};
