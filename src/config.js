const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

/**
 * Minimal .env loader. Values already in the environment win, so
 * `PORT=4567 node server.js` and `node --env-file=.env` both behave.
 *
 * Which file is read:
 *   ENV_FILE=.env.staging  node server.js   -> that file
 *   APP_ENV=staging        node server.js   -> .env.staging
 *   (neither)                               -> .env
 *
 * This keeps one credential set per environment in its own file, rather than
 * editing a single .env back and forth and risking pointing at the wrong
 * database.
 */
function envFileName() {
  if (process.env.ENV_FILE) return process.env.ENV_FILE;
  if (process.env.APP_ENV) return `.env.${process.env.APP_ENV}`;
  return '.env';
}

function loadEnv() {
  const name = envFileName();
  const file = path.isAbsolute(name) ? name : path.join(ROOT, name);

  if (!fs.existsSync(file)) {
    // Only complain when a specific file was asked for and is missing.
    if (process.env.ENV_FILE || process.env.APP_ENV) {
      throw new Error(`Environment file not found: ${file}`);
    }
    return { file: null };
  }

  // Keys the file wanted to set but could not, because the environment
  // already had them. Reported so a stale `export DB_HOST=...` in a shell
  // cannot silently redirect this process at the wrong database.
  const overridden = [];

  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    if (process.env[key] === undefined) {
      process.env[key] = trimmed.slice(eq + 1).trim();
    } else if (process.env[key] !== trimmed.slice(eq + 1).trim()) {
      overridden.push(key);
    }
  }
  return { file, overridden };
}

const loaded = loadEnv();

const minutes = (m) => m * 60 * 1000;

/**
 * TLS for the connection. Managed and remote databases usually require it,
 * while a local MySQL usually has none.
 *
 *   DB_SSL=true                      encrypt, verify the server certificate
 *   DB_SSL=true DB_SSL_INSECURE=true encrypt, skip verification
 *   DB_SSL_CA=/path/to/ca.pem        encrypt, verify against this CA
 */
function sslOptions() {
  const wanted = process.env.DB_SSL === 'true' || !!process.env.DB_SSL_CA;
  if (!wanted) return undefined;

  const ssl = { minVersion: 'TLSv1.2' };
  if (process.env.DB_SSL_CA) ssl.ca = fs.readFileSync(process.env.DB_SSL_CA, 'utf8');
  // Off by default: an unverified connection is still encrypted, but it cannot
  // prove which server it reached.
  ssl.rejectUnauthorized = process.env.DB_SSL_INSECURE !== 'true';
  return ssl;
}

module.exports = {
  root: ROOT,
  port: Number(process.env.PORT) || 3000,

  // Which environment file supplied these values, for the startup banner.
  envFile: loaded.file,
  envName: process.env.APP_ENV || 'default',
  // Keys where the shell environment beat the file. Usually empty; when it
  // is not, the process may be talking to a different database than the
  // file describes.
  envOverrides: loaded.overridden || [],

  db: {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: sslOptions(),
    connectTimeout: Number(process.env.DB_CONNECT_TIMEOUT_MS) || 10000,
  },

  auth: {
    cookieName: 'sid',
    // Set AUTH_SECURE_COOKIES=true once served over HTTPS.
    secureCookies: process.env.AUTH_SECURE_COOKIES === 'true',

    /**
     * Sign-in allow list, for the proof of concept.
     *
     * While this is a POC only one account may sign in, even though 1,434
     * rows in MST_USER otherwise qualify. Comma separated, compared on
     * lower-cased and trimmed email.
     *
     * Set AUTH_ALLOWED_EMAILS to a different list to change who may sign in,
     * or to an empty string to lift the restriction entirely and let any
     * valid MST_USER account in.
     */
    allowedEmails: (process.env.AUTH_ALLOWED_EMAILS === undefined
      ? 'warehouse.admin@agastya.org'
      : process.env.AUTH_ALLOWED_EMAILS)
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),

    idleTimeout: minutes(Number(process.env.AUTH_IDLE_MINUTES) || 60),
    absoluteTimeout: minutes(Number(process.env.AUTH_ABSOLUTE_MINUTES) || 60 * 12),

    // Failed-login throttling, with a separate budget per identifier.
    //
    // The per-IP allowance is deliberately much larger: a whole office can
    // share one NAT address, so a tight IP limit would lock out colleagues
    // who typed nothing wrong. The per-email limit is what stops an attacker
    // guessing one account, and the IP limit only catches broad spraying.
    maxAttempts: {
      email: Number(process.env.AUTH_MAX_ATTEMPTS_EMAIL) || 8,
      ip: Number(process.env.AUTH_MAX_ATTEMPTS_IP) || 60,
    },
    lockoutWindow: minutes(Number(process.env.AUTH_LOCKOUT_MINUTES) || 15),
  },
};
