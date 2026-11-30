const express = require('express');
const service = require('./service');
const repo = require('./userRepository');
const sessions = require('./sessions');
const { setSessionCookie, clearSessionCookie, requireAuth, requireCsrf } = require('./middleware');

const router = express.Router();

// Small JSON bodies only: a login payload has no reason to be large.
const jsonBody = express.json({ limit: '4kb' });

const clientIp = (req) => req.ip || req.socket?.remoteAddress || 'unknown';

/** POST /api/auth/login  { email, password } */
router.post('/login', jsonBody, async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const result = await service.login({
      email,
      password,
      ip: clientIp(req),
      userAgent: req.headers['user-agent'] || null,
    });

    if (!result.ok) {
      if (result.retryAfterSeconds) res.setHeader('Retry-After', result.retryAfterSeconds);
      return res.status(result.status).json({ error: result.error });
    }

    setSessionCookie(res, result.session.id);
    return res.json({
      user: result.user,
      csrfToken: result.session.csrfToken,
      ambiguousEmail: result.ambiguous,
    });
  } catch (e) {
    // Never leak a database error to an unauthenticated caller.
    console.error('[auth] login failed:', e.message);
    return res.status(500).json({ error: 'Sign-in is unavailable right now.' });
  }
});

/** POST /api/auth/logout */
router.post('/logout', requireAuth, requireCsrf, (req, res) => {
  service.logout(req.session.id);
  clearSessionCookie(res);
  res.json({ ok: true });
});

/** GET /api/auth/me — who am I, and a fresh CSRF token for this session. */
router.get('/me', requireAuth, async (req, res) => {
  try {
    const user = await service.refresh(req.session);
    if (!user) {
      clearSessionCookie(res);
      return res.status(401).json({ error: 'Session is no longer valid.' });
    }
    res.json({
      user,
      csrfToken: req.session.csrfToken,
      session: {
        createdAt: new Date(req.session.createdAt).toISOString(),
        lastSeenAt: new Date(req.session.lastSeenAt).toISOString(),
      },
    });
  } catch (e) {
    console.error('[auth] me failed:', e.message);
    res.status(500).json({ error: 'Could not load your account.' });
  }
});

/**
 * GET /api/auth/stats — how many accounts can sign in, and why some cannot.
 *
 * Requires a session. An earlier version served this to the sign-in page
 * unauthenticated, which told anyone who loaded it how many accounts exist
 * and how many addresses are duplicated. That is free reconnaissance, so it
 * now sits behind the guard.
 */
router.get('/stats', requireAuth, async (req, res) => {
  try {
    res.json({ ...(await repo.getSignInStats()), activeSessions: sessions.count() });
  } catch (e) {
    console.error('[auth] stats failed:', e.message);
    res.status(500).json({ error: 'Could not load sign-in statistics.' });
  }
});

module.exports = router;
