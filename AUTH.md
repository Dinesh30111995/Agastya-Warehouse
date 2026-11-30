# Authentication

Email + password sign-in against the existing `MST_USER` table.

> **The database is read-only to this application.** No schema change, no new
> table, no migration, no `INSERT`/`UPDATE`/`DELETE`. Authentication is a
> `SELECT` against `MST_USER` joined to `MST_ROLE`. Sessions live in the
> application process.

---

## How a sign-in works

```
POST /api/auth/login  { email, password }
  │
  ├─ 1. throttle check          per email (8 tries) and per IP (60 tries)
  ├─ 2. SELECT from MST_USER    active rows matching LOWER(TRIM(EMAIL))
  ├─ 3. verify password         constant-time compare of SHA-256 digests
  ├─ 4. pick the row            lowest ID whose password matches
  └─ 5. create a session        new opaque 256-bit id -> HttpOnly cookie
```

A row can sign in when it has an email, has a password, and
`COALESCE(IS_DELETED, 0) = 0`. `IFLG` is **not** used: it is `0` or `NULL` for
every row, so it carries no signal.

**1,434 of 3,674** accounts meet that bar.

---

## What protects it

| Concern | Measure |
|---|---|
| Password theft via XSS | Cookie is `HttpOnly`; JavaScript cannot read it |
| CSRF | `SameSite=Strict` **plus** an `X-CSRF-Token` header on every non-GET |
| Session fixation | A fresh session id is generated on each successful login |
| Session hijacking | Opaque 256-bit random id; no data or signature in the cookie |
| Brute force | Lockout after 8 failures per email, 60 per IP, 15-minute window |
| Account enumeration | One generic message, and comparable CPU spent when no row matches |
| Timing attacks | `crypto.timingSafeEqual` on digests, never `===` |
| Stale access | 60-minute idle timeout, 12-hour absolute cap, user re-read on `/me` |
| Clickjacking | `X-Frame-Options: DENY` |
| Cached pages after sign-out | `Cache-Control: no-store` on HTML |
| Open redirect | `?next=` accepts same-origin paths only |

Password comparison never uses `===`. A plain comparison returns early on the
first differing byte, which leaks information about the stored value.

```js
// src/auth/credentials.js
function constantTimeEquals(a, b) {
  const ha = crypto.createHash('sha256').update(String(a), 'utf8').digest();
  const hb = crypto.createHash('sha256').update(String(b), 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);   // digests are equal length
}
```

---

## Two data problems that affect sign-in

### 1. Passwords are plaintext

`MST_USER.PASS` holds plaintext. **3,438 of 3,623** accounts share one value,
and there are only **104 distinct passwords** across the whole table.

This application cannot fix that without writing to the database. What it does
instead:

- compares in constant time, so the comparison itself leaks nothing
- never logs, returns or renders a password
- throttles hard, because short shared passwords are otherwise trivial to guess
- recognises the stored format, so the day those values become hashes, nothing
  else needs to change:

```js
const FORMATS = [
  { name: 'scrypt',    test: (s) => s.startsWith('scrypt$'), verify: verifyScrypt },
  { name: 'plaintext', test: () => true,                     verify: constantTimeEquals },
];
```

`src/auth/passwords.js` already implements scrypt hashing
(N=32768, r=8, p=1) and is unit tested. It is unused against the live table
only because writing hashes back would mean changing the data.

**Recommended when phase 3 allows a migration:** hash in place and let the
format detector handle the transition with no downtime.

### 2. Email is not unique

**66 email addresses map to more than one active account.**

| Email | Active rows | Distinct passwords |
|---|---:|---:|
| `anilhajeri@agastya.org` | 40 | 1 |
| `vijay93.agastya@gmail.com` | 23 | 1 |
| `bilal@agastya.org` | 11 | 1 |
| `mayur.gajjar@agastya.org` | 9 | **2** |

So "sign in as this email" is genuinely ambiguous. The rule applied is
**the lowest ID whose password matches**, which is deterministic — the same
credentials always land on the same account.

It is surfaced, not hidden: the response carries `ambiguousEmail` and
`matchedRowCount`, and the navbar shows an amber `ID <n>` badge.

> **Worth knowing:** signing in with `anilhajeri@agastya.org` lands on **ID 3333,
> "Shantha Bhagavathi", role OVV** — not on Anil's account. Whoever owns that
> address is not who you become. This is a data problem, and it needs an owner
> before anything in the app depends on identity.

There is also **no index on `MST_USER.EMAIL`**, so each sign-in scans 3,674
rows. Harmless at this size, and adding an index would require a schema change.

---

## Code layout

```
server.js                   entry point: listen + graceful shutdown
src/
├── config.js               env loading, all tunables in one place
├── db.js                   read-only connection pool
├── app.js                  middleware order and route mounting
├── auth/
│   ├── routes.js           POST /login, POST /logout, GET /me, GET /context
│   ├── service.js          sign-in orchestration and the ambiguity rule
│   ├── userRepository.js   read-only MST_USER + MST_ROLE queries
│   ├── credentials.js      format detection + constant-time comparison
│   ├── passwords.js        scrypt hashing (ready for a future migration)
│   ├── sessions.js         in-process session store with expiry
│   ├── rateLimit.js        per-email and per-IP lockout
│   └── middleware.js       cookies, guards, CSRF, security headers
├── routes/api.js           the data API, entirely behind requireAuth
└── services/
    ├── audit.js            audit coverage aggregation
    └── vms.js              volunteer aggregation
public/
├── login.html              sign-in form
└── nav.js                  navbar + signed-in user badge + sign out
```

Middleware order in `src/app.js` is deliberate:

```
securityHeaders → attachSession → public login assets → /api/auth
                → requireAuth → protected API and pages
```

---

## Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/auth/login` | public | sign in, sets the cookie |
| GET | `/api/auth/context` | public | counts only, for the sign-in page |
| POST | `/api/auth/logout` | session + CSRF | destroys the session |
| GET | `/api/auth/me` | session | current user + CSRF token |
| GET | `/api/*` | session | all data endpoints |
| GET | pages | session | redirect to `/login.html?next=…` when absent |

### Calling a state-changing endpoint

```js
await fetch('/api/auth/logout', {
  method: 'POST',
  headers: { 'X-CSRF-Token': window.csrfToken },
});
```

`public/nav.js` fetches `/api/auth/me` on every page load and exposes
`window.currentUser` and `window.csrfToken`, plus a `window.whenSignedIn`
promise to await.

---

## Configuration

All optional; defaults shown.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `AUTH_IDLE_MINUTES` | `60` | sign out after inactivity |
| `AUTH_ABSOLUTE_MINUTES` | `720` | hard session cap |
| `AUTH_MAX_ATTEMPTS_EMAIL` | `8` | failures before locking one account |
| `AUTH_MAX_ATTEMPTS_IP` | `60` | failures before locking one address |
| `AUTH_LOCKOUT_MINUTES` | `15` | lockout duration |
| `AUTH_SECURE_COOKIES` | `false` | **set to `true` under HTTPS** |

```bash
PORT=4567 node server.js
```

---

## Before this faces real users

Phase-2 choices that need revisiting, in priority order:

1. **Serve over HTTPS and set `AUTH_SECURE_COOKIES=true`.** Until then the
   session cookie can travel in clear text, which undoes most of the above.
2. **Hash the stored passwords.** The format detector is already in place.
3. **Resolve the 66 duplicate emails**, or authentication cannot reliably
   establish identity.
4. **Move sessions out of process memory.** A restart signs everyone out, and
   two instances behind a load balancer would not share sessions. Redis, or a
   signed stateless token with a short lifetime.
5. **Add authorization.** Every signed-in user currently sees everything.
   `MST_ROLE` is already joined and available on `req.user.roleCode`
   (`ADMIN`, `REGIONHEAD`, `AREALEAD`, `INSTRUCTOR`, `RVC`, …), so the data is
   there to enforce with.
6. **Log sign-in events.** Writing them to the client's DB is out of scope for
   now; a file or external sink would do.
7. **`.env` holds the DB password in plaintext** and is gitignored. Move it to
   a secret manager for anything beyond local use.
