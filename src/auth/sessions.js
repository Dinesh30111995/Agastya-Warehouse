const crypto = require('crypto');
const config = require('../config');

/**
 * Server-side session store.
 *
 * Sessions live in this process, not in the client's database, because the
 * schema is off limits. The cookie carries an opaque 256-bit random id and
 * nothing else, so there is no signed payload a client could tamper with and
 * no secret to leak. Restarting the server signs everyone out, which is an
 * acceptable trade for a POC and the thing to revisit when this moves to
 * multiple instances (see notes in AUTH.md).
 */

const sessions = new Map();

const now = () => Date.now();

function newSessionId() {
  return crypto.randomBytes(32).toString('base64url');
}

/** Creates a session. Called only after credentials have been verified. */
function create(user, context = {}) {
  const id = newSessionId();
  const createdAt = now();
  sessions.set(id, {
    id,
    userId: user.id,
    user,
    createdAt,
    lastSeenAt: createdAt,
    // A CSRF token tied to this session, handed to the page and echoed back.
    csrfToken: crypto.randomBytes(32).toString('base64url'),
    userAgent: context.userAgent || null,
    ip: context.ip || null,
  });
  return sessions.get(id);
}

/**
 * Returns a live session and refreshes its idle timer, or null when it is
 * missing, idle too long, or past its absolute lifetime.
 */
function get(id) {
  if (typeof id !== 'string' || !id) return null;
  const session = sessions.get(id);
  if (!session) return null;

  const t = now();
  if (t - session.lastSeenAt > config.auth.idleTimeout) {
    sessions.delete(id);
    return null;
  }
  if (t - session.createdAt > config.auth.absoluteTimeout) {
    sessions.delete(id);
    return null;
  }

  session.lastSeenAt = t;
  return session;
}

function destroy(id) {
  return sessions.delete(id);
}

/** Drops every session for a user, e.g. after a password change. */
function destroyAllForUser(userId) {
  let removed = 0;
  for (const [id, s] of sessions) {
    if (s.userId === userId) { sessions.delete(id); removed++; }
  }
  return removed;
}

/** Removes expired entries so the map cannot grow without bound. */
function sweep() {
  const t = now();
  let removed = 0;
  for (const [id, s] of sessions) {
    if (t - s.lastSeenAt > config.auth.idleTimeout
        || t - s.createdAt > config.auth.absoluteTimeout) {
      sessions.delete(id);
      removed++;
    }
  }
  return removed;
}

const count = () => sessions.size;

let timer = null;
function startSweeper(intervalMs = 5 * 60 * 1000) {
  if (timer) return timer;
  timer = setInterval(sweep, intervalMs);
  timer.unref(); // never hold the process open
  return timer;
}
function stopSweeper() {
  if (timer) { clearInterval(timer); timer = null; }
}

module.exports = {
  create, get, destroy, destroyAllForUser,
  sweep, count, startSweeper, stopSweeper,
};
