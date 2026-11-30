# Testing against staging

Four steps. Nothing here writes to the database.

> **Do not send me the credentials.** Put them in `.env.staging` yourself.
> Every script reads that file the same way the application does.

---

## 1. Create the config file

```bash
cp .env.staging.example .env.staging
$EDITOR .env.staging
```

Fill in the five database values. Two things people get wrong:

**TLS.** Nearly every remote or managed database requires it. If you leave it
off you will usually see `ECONNRESET` or a handshake error:

```bash
DB_SSL=true                  # encrypt and verify the certificate
DB_SSL_CA=/path/to/ca.pem    # only if they gave you a CA bundle
```

**Who may sign in.** `warehouse.admin@agastya.org` almost certainly does not
exist in staging, and if nothing in `AUTH_ALLOWED_EMAILS` matches a real row
then **nobody can sign in at all**. Pick one:

```bash
AUTH_ALLOWED_EMAILS=someone.real@agastya.org   # an account staging already has
AUTH_ALLOWED_EMAILS=                           # empty: allow any valid account
```

Or create the account there by running `sql/create_warehouse_admin.sql`.

`.env.staging` is gitignored, and if the file is missing the application throws
rather than silently falling back to `.env`.

> **One way you still can hit the wrong database:** values already exported in
> your shell beat the file, because `config.js` lets the environment win on
> purpose (so `PORT=4567 npm start` works). If you have ever run
> `set -a; . ./.env; set +a`, your `DB_*` variables are still exported and
> `.env.staging` will be partly ignored. Preflight now fails loudly when it
> detects this and tells you what to `unset`. In a fresh terminal it cannot
> happen.

---

## 2. Preflight

```bash
APP_ENV=staging node scripts/preflight.js
```

Read-only. It connects, inventories the schema, and tells you whether the app
will work there before you start it. Expect something like:

```
2. Connection
  OK    Connected  MySQL 8.0.42
4. Tables each page needs
  OK    Sign-in  2 tables present
  OK    Volunteer pages  9 tables present
6. Sign-in
  OK    Accounts  3,675 rows, 1,435 able to sign in
  OK    Allow-listed account can sign in  ... -> ID 4030, role WAREHOUSEADMIN
Summary
  Usable. 4 warning(s) worth reading, nothing blocking.
```

Exit code is 0 when usable, 1 when something blocks. `FAIL` lines must be
fixed; `WARN` lines are worth reading but will not stop you.

It checks: connection and MySQL version, whether the account can write, the
15 tables the pages need, both audit formats, the `PASS` column width, how many
accounts can sign in, duplicate emails, whether your allow-listed address
actually exists, row counts, implausible weekly reports, and the reporting
date range.

---

## 3. Start it

```bash
APP_ENV=staging npm start
```

**Read the banner.** It names the database it reached — check that before
trusting anything on screen:

```
listening on http://localhost:4567
database    <staging-db> at <host>:3306 (read-only)
```

---

## 4. Smoke test

In a second terminal:

```bash
scripts/smoke.sh 4567 'someone.real@agastya.org' 'their-password'
```

Signs in and exercises everything: the signed-out guards, security headers,
CSRF rejection, all 12 endpoints, all 5 pages, both exports, and sign-out.
39 checks against this environment, all passing.

```
39 passed, 0 failed
```

Without a password it runs the 12 signed-out checks only, which is enough to
prove the server is up and the guards work:

```bash
scripts/smoke.sh 4567
```

Quote the password in single quotes — `$`, `!` and `#` are shell
metacharacters and will otherwise be mangled.

---

## If something fails

| Symptom | Cause |
|---|---|
| `Cannot connect` | wrong host/port, firewall, or your IP is not allow-listed |
| handshake / `ECONNRESET` | TLS required — set `DB_SSL=true` |
| `Environment file not found` | the `.env.staging` filename does not match `APP_ENV` |
| `Allow-listed account ... cannot sign in` | that address is absent, soft deleted, or has no password |
| sign-in returns **403** | the address is not in `AUTH_ALLOWED_EMAILS` |
| sign-in returns **429** | 8 failed attempts locked it; wait 15 min or restart (counters are in memory) |
| a page is empty | preflight's section 4 will say which table is missing |
| volunteer pages all zero | staging has no `TXN_VOLUNTEER_PERIODIC_DATA` rows |
| Audit page shows no new-format tables | staging has no table carrying the four structured columns — expected, not a fault |

---

## What differs between environments

Nothing is hardcoded to this database. Table and audit detection is
structural, so a staging schema with different audit tables is picked up with
no code change. Specifically:

- **Audit tables** are found by their columns (`AUDIT_ID` + `AUDIT_ON`, or the
  four structured ones), never by name.
- **Chart ranges anchor to `MAX(WEEK_END_DATE)`**, not to today, so even years
  old data charts correctly.
- **Missing tables degrade**, they do not crash: the page shows zeros or an
  empty state.
- **`MST_USER.PASS` width** decides whether hashed passwords are possible.
  Preflight reports it. If staging has `varchar(255)` you can use scrypt there
  even though you cannot here.

---

## Two cautions

**Staging only.** Even read-only, a 2.9 M row audit scan and a 34,000 row
workbook add real load, and `/api/audit-actions` carries a 120-second
execution hint. Do not aim this at production.

**Ask for a read-only grant** if you can. The application never issues
anything but `SELECT` — there is no `INSERT`, `UPDATE`, `DELETE` or DDL
anywhere in `src/` — but a read-only account makes that enforced rather than
merely true:

```sql
GRANT SELECT ON `<staging-db>`.* TO '<user>'@'%';
```

Preflight warns when the account it is using can write.

---

## Afterwards

Tell me what preflight and the smoke test printed — you can paste the output,
it contains no credentials — and I will work through anything that differs from
this environment.
