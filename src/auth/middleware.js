const config = require('../config');
const sessions = require('./sessions');

/**
 * Cookie handling, session attachment, route guards and CSRF checks.
 * No external cookie or session dependency: the parsing needed is small and
 * explicit, and fewer dependencies means less to audit.
 */

const COOKIE = config.auth.cookieName;

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      out[name] = part.slice(eq + 1).trim();
    }
  }
  return out;
}

function setSessionCookie(res, sessionId) {
  const attrs = [
    `${COOKIE}=${encodeURIComponent(sessionId)}`,
    'Path=/',
    'HttpOnly',          // unreadable from JavaScript, so XSS cannot steal it
    'SameSite=Strict',   // not sent on cross-site requests, blocking CSRF
  ];
  // Session cookie with no Max-Age: the server decides the real lifetime.
  if (config.auth.secureCookies) attrs.push('Secure');
  res.append('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(res) {
  const attrs = [`${COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (config.auth.secureCookies) attrs.push('Secure');
  res.append('Set-Cookie', attrs.join('; '));
}

/** Attaches req.session and req.user when a valid session cookie is present. */
function attachSession(req, res, next) {
  req.cookies = parseCookies(req.headers.cookie);
  const session = sessions.get(req.cookies[COOKIE]);
  req.session = session || null;
  req.user = session ? session.user : null;
  next();
}

const wantsHtml = (req) =>
  (req.headers.accept || '').includes('text/html') && req.method === 'GET';

/** Blocks anything unauthenticated: JSON gets 401, pages get redirected. */
function requireAuth(req, res, next) {
  if (req.session) return next();
  if (wantsHtml(req)) {
    const target = encodeURIComponent(req.originalUrl || '/');
    return res.redirect(302, `/login.html?next=${target}`);
  }
  return res.status(401).json({ error: 'Authentication required.' });
}

/**
 * CSRF defence for state-changing requests.
 *
 * SameSite=Strict already stops the browser sending the cookie cross-site.
 * This adds a second, independent check: the caller must echo the session's
 * CSRF token in a header, which a cross-origin page cannot read.
 */
function requireCsrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (!req.session) return res.status(401).json({ error: 'Authentication required.' });

  const supplied = req.headers['x-csrf-token'];
  const { constantTimeEquals } = require('./credentials');
  if (!supplied || !constantTimeEquals(supplied, req.session.csrfToken)) {
    return res.status(403).json({ error: 'Invalid or missing CSRF token.' });
  }
  return next();
}

/** Security headers appropriate for an app with no inline third-party scripts. */
function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  // Pages are never cached, so a signed-out browser cannot show stale data.
  if (wantsHtml(req)) res.setHeader('Cache-Control', 'no-store');
  next();
}

module.exports = {
  attachSession, requireAuth, requireCsrf, securityHeaders,
  setSessionCookie, clearSessionCookie, parseCookies,
};
