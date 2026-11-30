const path = require('path');
const express = require('express');

const config = require('./config');
const authRoutes = require('./auth/routes');
const apiRoutes = require('./routes/api');
const sessions = require('./auth/sessions');
const {
  attachSession, requireAuth, requireCsrf, securityHeaders,
} = require('./auth/middleware');

/**
 * Builds the Express application.
 *
 * Request order matters:
 *   security headers -> session attach -> public assets -> auth API
 *   -> guard -> protected API and pages
 */
function createApp() {
  const app = express();

  // Correct client IPs behind a proxy, which the login throttle depends on.
  app.set('trust proxy', true);
  app.disable('x-powered-by');

  app.use(securityHeaders);
  app.use(attachSession);

  const publicDir = path.join(config.root, 'public');

  // Assets the sign-in page itself needs, before any guard.
  app.get('/login.html', (req, res, next) => {
    // Already signed in? Skip the form.
    if (req.session) return res.redirect(302, '/');
    res.sendFile(path.join(publicDir, 'login.html'), next);
  });
  // Product name and tagline only. Kept public so the sign-in page and the
  // navbar can share one definition; contains nothing account specific.
  app.get('/brand.js', (req, res, next) => {
    res.sendFile(path.join(publicDir, 'brand.js'), next);
  });

  // Sign in, sign out, and "who am I".
  app.use('/api/auth', authRoutes);

  // Everything past this point requires a session.
  app.use('/api', requireAuth, requireCsrf, apiRoutes);
  app.use(requireAuth, express.static(publicDir, { index: 'index.html' }));

  // Unmatched API paths should be JSON, not the static handler's 404 page.
  app.use('/api', (req, res) => res.status(404).json({ error: 'Unknown endpoint.' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error('[app] unhandled error:', err.message);
    if (res.headersSent) return;
    res.status(500).json({ error: 'Something went wrong.' });
  });

  sessions.startSweeper();
  return app;
}

module.exports = { createApp };
