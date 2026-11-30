# Agastya Warehouse — Developer Guide

Everything needed to pick this project up cold: what it is, how to run it, where
every file lives, how the pieces fit, and what is wrong with it.

Companion documents, both accurate and worth reading:

| Document | Covers |
|---|---|
| `VMS-KT.md` | the volunteer data model, business rules and data quality |
| `AUTH.md` | the authentication design and its trade-offs |
| `DEVELOPER-GUIDE.md` | this file: orientation, structure, operations, defects |

> Every figure quoted in this guide was verified against a live `agastya_db`
> on 2025-11-28. Row counts are actual counts.

---

## Contents

1. [What this application is](#1-what-this-application-is)
2. [Quick start](#2-quick-start)
3. [Node version — read this first](#3-node-version--read-this-first)
4. [Technology stack](#4-technology-stack)
5. [Complete file map](#5-complete-file-map)
6. [How a request flows](#6-how-a-request-flows)
7. [Authentication](#7-authentication)
8. [The data model](#8-the-data-model)
9. [The plausibility rule](#9-the-plausibility-rule)
10. [The services layer](#10-the-services-layer)
11. [API reference](#11-api-reference)
12. [The frontend](#12-the-frontend)
13. [Configuration reference](#13-configuration-reference)
14. [Security posture](#14-security-posture)
15. [Problems worth your attention](#15-problems-worth-your-attention)
16. [How to verify the app yourself](#16-how-to-verify-the-app-yourself)
17. [Glossary](#17-glossary)
18. [The `sql/` folder](#18-the-sql-folder)
19. [Conventions to keep](#19-conventions-to-keep)

---

## 1. What this application is

A **read-only operational reporting dashboard** over `agastya_db`, the database
behind Agastya International Foundation — an Indian education NGO that sends
volunteers into schools to teach science.

The application answers questions such as: how many volunteers do we have, are
they filing their weekly reports, how many students did they reach, which
tables in our database carry audit history.

### The one rule that shapes everything

> **The database is read-only to this application.** No `INSERT`, no `UPDATE`,
> no `DELETE`, no DDL, no migration, no new table. Every feature, including
> authentication, is built from `SELECT` statements alone.

This single constraint explains most of the design decisions that otherwise
look odd: why sessions live in process memory, why passwords are compared
rather than rehashed, why there is no audit log of sign-ins, and why duplicate
email addresses are surfaced in the UI instead of being cleaned up.

### Scale

| Thing | Count |
|---|---:|
| Tables and views in the schema | 268 |
| Users (`MST_USER`) | 3,674 |
| Volunteers (`MST_VOLUNTEER`) | 34,410 |
| Assignments | 35,679 |
| Weekly reports | 95,577 |
| Lines of application code | 7,395 (+264 SQL) |
| Runtime dependencies | 3 |

---

## 2. Quick start

```bash
# 1. Use the right Node version (see §3 — this matters)
nvm use                      # reads .nvmrc -> 24.11.1

# 2. Install
npm install

# 3. Configure
cp .env.example .env
$EDITOR .env                 # fill in DB_USER and DB_PASSWORD

# 4. Run
npm start                    # or: PORT=4567 node server.js
```

Then open <http://localhost:3000>. You will be redirected to `/login.html`.

Expected startup output:

```
listening on http://localhost:3000
database    agastya_db at 127.0.0.1:3306 (read-only)
sign-in     against MST_USER email + password
```

### Signing in

Credentials are real rows in `MST_USER`. There is no seeding and no default
admin created by this app. To find an account that can sign in:

```sql
SELECT u.ID, u.EMAIL, r.CODE
  FROM MST_USER u LEFT JOIN MST_ROLE r ON r.ID = u.ROLE_ID
 WHERE COALESCE(u.IS_DELETED,0) = 0
   AND u.EMAIL IS NOT NULL AND TRIM(u.EMAIL) <> ''
   AND u.PASS  IS NOT NULL AND u.PASS  <> ''
 ORDER BY u.ID LIMIT 5;
```

**1,434 of 3,674** accounts meet that bar. Passwords are stored in plaintext
in `MST_USER.PASS`, so the same query reveals them — which is itself one of
the problems in §15.

### Prerequisites

- Node (see §3) and npm
- A MySQL instance holding `agastya_db`, reachable from this machine
- No build step, no bundler, no transpiler, no Docker file

---

## 3. Node version — read this first

| | |
|---|---|
| **Developed and intended** | **24.11.1** (now pinned in `.nvmrc`) |
| Hard floor | 18.18.0 — Express 5 declares `"node": ">= 18"` |
| Verified working | 18.20.8 and 24.11.1 |
| Will fail | Node 16 and Node 14 |

Until now the project declared **no** version at all: no `.nvmrc`, no
`.node-version`, no `engines` field. Whatever `node` happened to be first on
`PATH` was used. On a machine with several Node installs that is a coin toss —
this one has 18.20.8 from Homebrew first on `PATH`, plus 16.17.0 in
`/usr/local/bin` and 14.x and 24.11.1 under nvm.

Two files now pin it:

- `.nvmrc` → `24.11.1`, so `nvm use` selects the intended version
- `package.json` → `"engines": { "node": ">=18.18.0" }`, so npm warns on older

If you use fnm, asdf or Volta instead of nvm, `.nvmrc` is read by fnm and asdf
as well; Volta users should run `volta pin node@24.11.1`.

Check what you are actually on before debugging anything:

```bash
node -v && which node
```

---

## 4. Technology stack

| Layer | Choice | Version | Notes |
|---|---|---|---|
| Runtime | Node.js | 24.11.1 | CommonJS, not ESM |
| HTTP | Express | 5.3.0 | requires Node >= 18 |
| Database driver | mysql2 | 3.24.6 | promise API, pooled |
| Spreadsheets | exceljs | 4.4.0 | streaming writer |
| CSS | Bootstrap 5.3.3 | — | **from CDN**, not installed |
| Charts | hand-written SVG | — | `public/chart.js`, not Chart.js |
| Frontend JS | vanilla | — | no framework, no build |
| Tests | **none** | — | see §15 |

Three runtime dependencies total. There is no dev dependency, no linter config
(despite one `eslint-disable` comment in `src/app.js`), and no CI.

`public/chart.js` is a local file that happens to share a name with the
well-known charting library. It is **not** Chart.js — it is ~290 lines of
bespoke SVG area-chart code. Do not look for Chart.js documentation.

---

## 5. Complete file map

```
AgastyaWarehouse/
├── .env                      DB credentials — REAL SECRETS, see §15
├── .env.example              template to copy
├── .gitignore                retained for whoever re-inits git
├── .nvmrc                    24.11.1
├── package.json              3 deps, engines, "start" script
├── package-lock.json
├── server.js                 17 lines — entry point
├── AUTH.md                   auth design doc
├── VMS-KT.md                 volunteer module knowledge transfer
├── DEVELOPER-GUIDE.md        this file
├── node_modules/             222 packages, 59 MB (3 direct + transitive)
├── src/                      all server code — 3,628 lines
├── public/                   all browser code — 3,750 lines
└── sql/                      DDL — the ONLY writes anywhere near this repo
    ├── mst_audits.sql            drop + recreate MST_AUDITS, with samples
    └── audit_table_template.sql  template for per-table audit tables
```

### `src/` — server

| File | Lines | Responsibility |
|---|---:|---|
| `config.js` | 110 | `.env` loading, every tunable, TLS option building |
| `db.js` | 27 | the one mysql2 pool; `dateStrings: true` |
| `app.js` | 64 | Express assembly and **middleware order** |
| `auth/routes.js` | 89 | `POST /login`, `POST /logout`, `GET /me`, `GET /stats` |
| `auth/service.js` | 99 | sign-in orchestration, the duplicate-email rule |
| `auth/userRepository.js` | 95 | read-only `MST_USER` + `MST_ROLE` queries |
| `auth/credentials.js` | 48 | stored-format detection, constant-time compare |
| `auth/passwords.js` | 102 | scrypt hashing — **ready but unused**, see §15 |
| `auth/sessions.js` | 107 | in-memory session store, expiry, sweeper |
| `auth/rateLimit.js` | 84 | per-email and per-IP failure lockout |
| `auth/middleware.js` | 102 | cookies, `requireAuth`, `requireCsrf`, headers |
| `routes/api.js` | 112 | the data API router, all behind `requireAuth` |
| `services/audit.js` | 445 | audit coverage across both systems; snapshot action derivation |
| `services/auditLog.js` | 564 | structured-format audit tables: detection, coverage |
| `services/auditRecords.js` | 566 | normalises both audit formats to one common shape |
| `services/users.js` | 180 | paginated `MST_USER` listing |
| `services/vms.js` | 300 | volunteer dashboard aggregates, organisations |
| `services/volunteerExport.js` | 342 | streaming one-row-per-volunteer `.xlsx` |
| `services/volunteerTrend.js` | 159 | time series for the activity chart |

### `public/` — browser

| File | Lines | Responsibility |
|---|---:|---|
| `index.html` | 407 | **Users** page — the site root |
| `volunteers.html` | 639 | **Volunteer Dashboard** — the richest page |
| `audits.html` | 1033 | **Audit Coverage** page, both audit systems |
| `cohort.html` | 108 | **Cohort** — placeholder, see §12 |
| `batch-distribution.html` | 110 | **Batch Distribution** — placeholder |
| `login.html` | 412 | sign-in form; the only public page |
| `nav.js` | 327 | navbar, user badge, sign-out, `window.currentUser` |
| `chart.js` | 287 | SVG area chart component (`createAreaChart`) |
| `preview.js` | 125 | renders the two placeholder pages |
| `tablecsv.js` | 96 | client-side HTML table → CSV download |
| `brand.js` | 9 | product name and tagline; public by necessity |
| `app.css` | 197 | all custom styling, on top of Bootstrap |

### Where to start reading

1. `server.js` — 17 lines, shows the whole entry path
2. `src/app.js` — the middleware order is the architecture
3. `src/services/vms.js` — the clearest example of the query style
4. `public/volunteers.html` — the fullest example of the page style

---

## 6. How a request flows

`src/app.js` is 64 lines and the order of its `app.use` calls *is* the security
model. Reading it top to bottom:

```
1  securityHeaders        nosniff, DENY framing, Referrer-Policy, COOP,
                          Cache-Control: no-store on HTML
2  attachSession          parse the `sid` cookie -> req.session, req.user
                          (always runs; never rejects)
3  GET /login.html        public. Redirects to / if ALREADY signed in
4  GET /brand.js          public. Product name only, nothing account specific
5  /api/auth/*            public router — login lives here, so it must be
                          mounted BEFORE the guard
6  /api  requireAuth      -> requireCsrf -> apiRoutes
7  requireAuth + static   every page and asset, index.html as directory index
8  /api 404 handler       JSON "Unknown endpoint" rather than an HTML 404
9  error handler          logs, returns generic 500, never leaks a stack
```

Two consequences people get wrong:

- **`/app.css` requires a session.** The static mount sits behind
  `requireAuth`, so stylesheets and scripts 401 when signed out. This is why
  `login.html` styles itself from the Bootstrap CDN alone and never references
  `/app.css`.
- **`/api/auth` must stay above the guard.** Move it below `requireAuth` and
  nobody can ever log in.

### What `requireAuth` does

```js
if (req.session) return next();                       // signed in, carry on
if (GET && Accept includes text/html)
    return res.redirect(302, '/login.html?next=' + encodeURIComponent(url));
return res.status(401).json({ error: 'Authentication required.' });
```

So a browser navigating gets bounced to the sign-in form with a `next=`
parameter, while `fetch()` gets a clean 401 it can handle. Verified: a page
request returns `302 → /login.html?next=%2F`, an API request returns `401`.

### What `requireCsrf` does

Allows `GET`, `HEAD`, `OPTIONS` through untouched. For anything else it
requires an `X-CSRF-Token` header matching the session's token, compared with
`crypto.timingSafeEqual`. Verified: no token → 403, wrong token → 403, correct
token → 200.

---

## 7. Authentication

Full rationale is in `AUTH.md`. The operational summary:

### Sign-in sequence

```
POST /api/auth/login { email, password }
  1. throttle check        8 failures per email, 60 per IP, 15-min window
  2. SELECT candidates     active rows WHERE LOWER(TRIM(EMAIL)) = ?
  3. verify each one       constant-time compare of SHA-256 digests
  4. pick the winner       lowest ID whose password matches
  5. create a session      fresh 256-bit opaque id -> HttpOnly cookie
```

An account can sign in when it has an email, has a password, and
`COALESCE(IS_DELETED, 0) = 0`. `IFLG` is deliberately **not** used: it is `0`
or `NULL` for every row in the table, so it carries no information.

### The cookie

`sid=<256-bit base64url>`, with `Path=/`, `HttpOnly`, `SameSite=Strict`, and
`Secure` only when `AUTH_SECURE_COOKIES=true`. No `Max-Age` — it is a browser
session cookie and the server decides the real lifetime: 60 minutes idle,
12 hours absolute.

The cookie holds an opaque random id and nothing else. There is no signed
payload, so there is no secret to leak and nothing for a client to tamper with.

### Sessions

`src/auth/sessions.js` keeps a `Map` in process memory. A `setInterval` sweeper
runs every 5 minutes to evict expired entries, and is `.unref()`d so it never
holds the process open. `destroyAllForUser()` exists for a future
password-change flow.

Restarting the server signs everyone out. Two instances behind a load balancer
would not share sessions. Both are known limits, not oversights — see §15.

### Duplicate emails

**66 email addresses map to more than one active account.** The worst,
`anilhajeri@agastya.org`, has 40 active rows.

The rule is *lowest ID whose password matches*, so the same credentials always
land on the same account. It is surfaced rather than hidden: the login response
carries `ambiguousEmail` and `matchedRowCount`, and `nav.js` renders an amber
`ID <n>` badge.

> Verified live: signing in as `anilhajeri@agastya.org` lands you on
> **ID 3333, "Shantha Bhagavathi", role OVV** — not on Anil's account.
> Do not build anything that depends on identity until this is resolved.

### Roles are read but never enforced

`req.user` carries `roleCode` (`ADMIN`, `REGIONHEAD`, `AREALEAD`, `INSTRUCTOR`,
`RVC`, `OVV`, …) from the joined `MST_ROLE`. **Nothing checks it.** Every
signed-in user can reach every endpoint, including the PII export. See §15.

---

## 8. The data model

`VMS-KT.md` is the authority. The essentials:

### Table naming convention

| Prefix | Means |
|---|---|
| `MST_` | master / lookup data |
| `TXN_` | transactional data |
| `RPT_` | reporting / denormalised |
| `CONF_` | configuration and mappings |

### The volunteer spine

```
TXN_OPPORTUNITY                147     "Teach physics in Bangalore, Jun-Dec"
   │
MST_VOLUNTEER               34,410     the person
   │
   └── TXN_VOLUNTEER_ASSIGNMENT     35,679   this person doing that opportunity
          │
          └── TXN_VOLUNTEER_PERIODIC_DATA   95,577   one week of that assignment
```

### The trap everyone falls into

> `TXN_VOLUNTEER_PERIODIC_DATA` has **no `VOLUNTEER_ID`**. A weekly report
> reaches a volunteer only via `VOLUNTEER_ASSIGNMENT_ID`. Always two hops.

```sql
SELECT v.NAME, p.WEEK_END_DATE, p.BOYS, p.GIRLS
  FROM TXN_VOLUNTEER_PERIODIC_DATA p
  JOIN TXN_VOLUNTEER_ASSIGNMENT a ON a.ID = p.VOLUNTEER_ASSIGNMENT_ID
  JOIN MST_VOLUNTEER v           ON v.ID = a.VOLUNTEER_ID;
```

This is why `volunteerExport.js` aggregates assignments and reports in two
separate derived tables before joining — a naive join repeats a volunteer once
per weekly report.

### Other gotchas, all verified

| Gotcha | Consequence |
|---|---|
| No `IS_DELETED` on any VMS table | adding `.filter(IS_DELETED=0)` returns **zero rows** |
| No `CREATED_ON` on `MST_VOLUNTEER` | you cannot chart signups over time; use assignment `START_DATE` |
| Two different `CLASS` fields | `Assignment.CLASS` is an FK; `PeriodicData.CLASS` is free text (`'8th'`, `'Multiple'`). Never join the text one |
| `ORGANIZATION` is free text | 3,137 raw values collapse to 2,914 real organisations |
| No index on `MST_USER.EMAIL` | every sign-in scans 3,674 rows. Harmless at this size |
| Column names are UPPERCASE | the Django models map via `db_column`; attribute ≠ column |

### Assignment status carries workflow order

Sort `MST_VOLUNTEER_ASSIGNMENT_STATUS` by `ORDER_NO`, never alphabetically or
by volume. `DISCONTINUED` is `-1` because it is an exit, not a stage.

```
-1 DISCONTINUED  4,273  |  0 CONFIRMED  2,675  |  1 IN-TRAINING  3,416
 2 TRAINED       2,440  |  3 ASSIGNED   1,539  |  4 COMPLETED   14,661
 5 CLOSED        6,675
```

Only the **1,539 `ASSIGNED`** rows receive the weekly report email.

---

## 9. The plausibility rule

The most important domain logic in the codebase, and the thing most likely to
confuse you when numbers do not match a stakeholder's spreadsheet.

**14 of 95,577 weekly reports contain impossible values, and they dominate
every raw total.** Verified live:

| Metric | Raw sum | Excluding those 14 rows |
|---|---:|---:|
| Students reached | 2,149,191,908 | **1,584,399** |
| Exposure | 1,611,531,228,470 | **7,009,022** |
| Session hours | 2,147,887,494 | **398,346** |

Row 87977 has `BOYS = 2147483647` — exactly 32-bit `INT_MAX`. Row 58148 has
`SESSION_HOURS = 2147483647`. Several rows have the *year* typed into
`NO_OF_SESSIONS` (`2024`, `202425`).

The filter:

```sql
COALESCE(BOYS,0) + COALESCE(GIRLS,0) <= 1000   -- real observed max is 370
AND COALESCE(MENS,0)          <= 1000
AND COALESCE(WOMENS,0)        <= 1000
AND COALESCE(SESSION_HOURS,0) <= 168           -- a week contains 168 hours
AND COALESCE(NO_OF_SESSIONS,0) <= 168
```

The bounds are defensible, not arbitrary: the largest genuine report has 370
students and the next value up is 2.1 billion — a gap of six orders of
magnitude.

### Where it lives — and why that is a hazard

The same rule is written out **three times**:

| File | Form |
|---|---|
| `src/services/vms.js` | `plausible(alias)` function + `PLAUSIBLE` constant |
| `src/services/volunteerTrend.js` | `PLAUSIBLE` constant, unaliased |
| `src/services/volunteerExport.js` | `PLAUSIBLE` constant, `p.`-aliased |

They currently agree, so the dashboard, the chart and the export all reconcile.
**If you change one, change all three** or the pages will silently disagree.
Consolidating these into one module is the single best refactor available.

`vms.js` takes an alias parameter because queries that also join
`TXN_VOLUNTEER_ASSIGNMENT` hit an ambiguous `NO_OF_SESSIONS` — the column
exists on both tables.

### Nothing is hidden

The excluded rows are returned to the UI under `dataQuality.rows` and rendered
on the volunteer page, and the export has a `Reports excluded (implausible)`
column plus an `About` sheet explaining the rule. Exclusion is auditable.

> **Root cause:** there is no server-side validation on these integer fields in
> the upstream Django app (`Agastya_v2/vms`). This will keep happening until
> bounds are added to its form handler. Fixing it here is impossible — this
> application cannot write.

---

## 10. The services layer

Routes do no SQL. They call a service, which owns the queries. Every service
imports the shared pool from `src/db.js`.

### `services/users.js` — the Users page

Paginated, sortable, filterable `MST_USER` listing. Three exports:
`listUsers`, `listRoles`, `getSummary`.

`ORDER BY` cannot be parameterised, so sortable columns are a **whitelist**
mapping request keys to SQL expressions (`SORTABLE`). Page size is restricted
to `[10, 25, 50, 100]`. `LIKE` wildcards in search terms are escaped so a
literal `%` is not treated as a pattern.

> **PII restraint:** `ADDRESS` and `CONTACT_NUMBER` are deliberately **not
> selected** — 3,430 and 3,585 populated rows of real personal data. The client
> has not decided who may see them, so they never leave the database. The UI
> shows a labelled placeholder (`personalDetails: null`).

#### CSV export

`streamCsv()` lives in `users.js` rather than its own module on purpose: it
reuses `normaliseQuery()` and `buildFilters()`, so the file can never disagree
with the table about what the filters mean. Same whitelisted sort, same bound
parameters.

Deliberately **not paginated**. The table shows 10 rows of 3,674; a CSV of
those 10 would be useless. `/api/users.csv` honours `q`, `status`, `roleId`,
`sort` and `dir` but ignores `page` and `pageSize`, so the file is the whole
filtered set. The button label carries the count (`Download CSV (3,674)`) so
the size is not a surprise.

Streamed row by row, so the response starts before the query finishes and
nothing is buffered. Three details that matter:

- **A UTF-8 BOM is written first**, or Excel renders accented names as
  mojibake.
- **Header cells are always quoted**, which fixes a real bug. A file whose
  first bytes are `ID` is sniffed as a **SYLK** document by Excel and WPS,
  which then refuse to open it entirely: *"detected that ... is a SYLK file,
  but cannot load it"*. The BOM does not help, because the sniffer skips it.
  Quoting makes the first byte a `"`, which no sniffer mistakes, and the
  column is still called `ID`. `public/tablecsv.js` does the same for the
  client-side table exports, where `qualityTable` on the volunteer page had
  the identical problem.
- **Formula injection is blocked.** A value starting `=`, `+`, `@` or `-` is
  prefixed with an apostrophe, because a spreadsheet would otherwise execute
  `=HYPERLINK(...)` on open. Plain negative numbers are left numeric.
- **`ADDRESS` and `CONTACT_NUMBER` are still excluded**, exactly as in
  `listUsers`. The export cannot leak what the API already refuses to select.

Every export is logged server-side with the row count, the filters and the
requesting user, since this is a bulk extract of names and email addresses.

### `services/vms.js` — the volunteer dashboard

`getVolunteerDashboard()` fires **ten queries in parallel** via
`Promise.all` and assembles headline counts, a data-quality block, and six
breakdowns (gender, occupation, assignment status, by year, by month, by
subject). Measured at ~140 ms.

`listOrganisations()` groups `MST_VOLUNTEER.ORGANIZATION` on `TRIM()`, merging
223 whitespace-only duplicates, and reports a `variants` count per row so the
underlying mess stays visible.

> A subtle fix worth preserving: the displayed name uses
> `MIN(TRIM(ORGANIZATION) COLLATE utf8mb4_bin)`. The column's own collation is
> case-insensitive, so `"AIF"` and `"Aif"` compare equal and `MIN()` could
> return either — making the label flicker between page loads. Comparing bytes
> picks the same representative every time.

### `services/volunteerTrend.js` — the activity chart

Six windows (`4w`, `3m`, `6m`, `12m`, `2y`, `all`) × six metrics (reports,
answered, students, sessions, hours, exposure).

> **The key insight:** the data is historical. The newest week is
> **2025-03-23**, well in the past, so any window measured from `NOW()` would
> come back empty. Every range is anchored to `MAX(WEEK_END_DATE)` instead, and
> the anchor is returned so the UI can state what the window is relative to.

Buckets are weekly up to a year and monthly beyond, because 148 weekly points
stop being readable.

### `services/volunteerExport.js` — the Excel export

One row per volunteer, 33 columns, streamed. Verified: 5.9 MB, two sheets,
3.5 s.

Three things to understand:

1. **Aggregate-then-join.** Assignments and weekly reports are each collapsed
   to one row per volunteer in derived tables *before* joining to
   `MST_VOLUNTEER`. 1,308 volunteers hold more than one assignment (one holds
   nine); a plain join would duplicate them.
2. **Streaming.** `ExcelJS.stream.xlsx.WorkbookWriter` writes into the response
   while `mysql2`'s row stream feeds it, so neither the result set nor the
   workbook is ever fully in memory. Consequence: headers must be correct
   *before* the first row, and a mid-stream failure can only be logged and the
   socket destroyed — a truncated file beats a corrupt one.
3. **Two deliberate details.** Number formats are declared *with* the column,
   because on a streaming writer assigning `getColumn(n).numFmt` afterwards is
   lost when rows commit. And dates are built at `Date.UTC(y, m-1, d)`, because
   a Date from local components can be written out a day earlier.

`?contact=include` adds email and mobile. Scope is `all`, `reporting`, or
`never-reported`. Every export is logged server-side with the requesting user,
and an `About` sheet records provenance inside the file.

### `services/audit.js` + `services/auditLog.js` — audit coverage

> **This schema has two different audit systems.** The Audit page reports both,
> merged on the table they audit, because that is the only key they share.

| | Snapshot (`*_AUDIT`) | Structured (new format) |
|---|---|---|
| Tables | 30, one per audited table | 1 so far (`MST_AUDITS`), more planned |
| Records | 2,929,501 | 3 |
| Stores | whole-row snapshot | changed fields only, as JSON |
| Action | **derived** by comparing snapshots | explicit `ACTION` column |
| Who | **derived** from `MODIFIED_BY` | `USER_ID`, name, email |
| From where | not recorded | `IP_ADDRESS` |
| Field labels / FK captions | none | `label`, `old_display`, `new_display` |

> **The new format is a column format, not one central table.** `MST_AUDITS` is
> a sample. The plan is one audit table per audited table, each carrying these
> same columns — so detection keys off the columns and picks new ones up with
> no code change.

Both are discovered **structurally**, never by name:

- a *snapshot* table carries `AUDIT_ID` and `AUDIT_ON`
- a *structured* table carries `AUDITABLE_TYPE`, `AUDITABLE_ID`, `ACTION`
  and `CHANGES`

`auditLog.js` also resolves its actor columns from the data (`USER_ID` or
`ACTOR_ID`, and so on), because that naming has already changed once.

#### Linking a structured table to what it audits

Two signals, because a per-table layout and a central table need different
ones:

1. **The audit table's own name** — `TXN_VEHICLE_LOG_AUDITS` →
   `TXN_VEHICLE_LOG`, stripping `_AUDITS`/`_AUDIT`/`_HISTORY`/`_LOG`/`_CHANGES`.
   This is the reliable signal for per-table tables.
2. **`AUDITABLE_TYPE`** — a display label (`"Vehicle Log"`), normalised and
   matched against the schema's prefixes. This is the only signal a central
   table has.

`resolveTarget()` tries both. When they agree the evidence reads "confirmed by
table name"; when they disagree the table name wins and the conflict is
reported rather than silently resolved, because attributing history to the
wrong table is worse than admitting the link is unclear.

#### Merging the two

`getOverview()` reads both systems in parallel and gives every table row a
`coverage` array with one entry per system that records its history. A table
can be covered by one, both or neither. The pre-existing fields (`auditTable`,
`auditCount`, `lastAuditOn`, `actionsReadable`) are unchanged, so nothing that
read the old shape breaks; `historyRecords` and `lastHistoryOn` are the
combined figures.

`AUDITABLE_TYPE` holds a *display label* (`"Vehicle Log"`), not a table name,
so it cannot be used as an identifier. It is normalised and matched against the
schema's prefixes — `Vehicle Log` → `VEHICLE_LOG` → `TXN_VEHICLE_LOG` — and the
rule that matched is reported in `linkEvidence` so the guess never looks
authoritative. Types that match nothing are returned in `unresolvedLogTypes`
and shown as a red banner rather than being silently dropped.

#### The `CHANGES` contract

```json
"<COLUMN>": { "old": <scalar|null>, "new": <scalar|null>, "label": "Driver",
              "old_display": "<caption>", "new_display": "<caption>" }
```

`label` is always present. The `_display` pair appears only where the raw value
is meaningless alone — foreign keys and coded flags — and is a **snapshot, not
a join**. That is the right call: if vehicle 340 is renamed tomorrow, the log
still shows what the record said at the time. `describeChanges()` flattens this
into an array the UI renders without knowing the shape.

#### One common shape for both formats — `auditRecords.js`

The Audit page lists the actual records from either format in a **single
table**, so `auditRecords.js` normalises both to:

```js
{ system, source, table, recordId, recordLabel, action, when,
  user: { id, name, email }, ipAddress,
  fields: [ { column, label, oldValue, newValue, oldDisplay, newDisplay, coded } ] }
```

The structured format supplies all of that directly. The snapshot format
supplies almost none of it, so three things are reconstructed:

- **The field diff.** Each snapshot is compared with the previous snapshot of
  the same record and only the differences are reported. Values are compared as
  strings, because the driver can return one stored value as a number here and
  a string there (`DECIMAL`, `BIGINT`), which would otherwise show as a change
  to an identical value.
- **The action.** `CREATE` when there is no predecessor, `DELETE`/`RESTORE` on
  an `IS_DELETED` transition, `UPDATE` otherwise — the same four verbs.
- **The actor.** Snapshot tables carry `MODIFIED_BY` (or `CREATED_BY`), which
  is resolved against `MST_USER` in one batched query. Without this the old
  format would show `user 413` beside a real name and look broken.

Labels come from `humanise()`: `VEHICLE_NAME` → "Vehicle name", so snapshot
fields read like the structured format's recorded labels.

#### Never drop client data

> **Rule for this codebase: nothing the client recorded may be discarded,
> collapsed away or silently skipped.** If a value is missing, malformed or
> unreadable, show it as empty / "odd shape" / "unreadable" and pass the stored
> value through. A data warehouse that quietly hides rows misrepresents the
> source, and the reader has no way to know.

Four places originally broke that rule and were fixed:

| Was | Now |
|---|---|
| `CHANGES` that would not parse returned `{}` — the **entire payload vanished** | returns one field flagged `unreadable` carrying the stored text verbatim |
| Valid JSON that was a scalar or array was treated as empty | same, flagged `malformed`, value preserved |
| On a `CREATE`, snapshot columns that were null or `''` were skipped | every column is reported; empty at creation is a fact about the record |
| A snapshot table with no `ID` column produced `fields: []` — the whole row hidden | `rowAsFields()` returns the stored row, flagged `fullRow`, since no diff is possible |

Unchanged columns are also kept rather than filtered out. Each field carries
`changed: true | false | null` (`null` meaning nothing to compare against), the
row carries `changedCount` and `unchangedCount`, and the page collapses the
unchanged ones behind a toggle — they stay in the DOM, never removed.

This immediately surfaced something that was previously invisible: many
`MST_USER_AUDIT` rows are **no-op snapshots**, 18 columns with 0 changes,
written by a bulk operation that altered nothing. The earlier code reported
those as "no field changes" and looked broken.

`describeChanges()` also passes through any key beyond the five the format
defines, in `extra`, so a future addition reaches the client instead of being
dropped.

#### The field contract — both formats return this exactly

Every field object from either format carries the same keys. Verified: the only
difference is `extra` and `malformed`, concepts that exist only in the
structured format, and the UI guards for them.

```js
{
  column:     'IS_DELETED',     // the database column
  label:      'Deleted',        // recorded label, or humanise(column)
  oldValue:   1,                // THE AUDITED FACT
  newValue:   0,                // THE AUDITED FACT
  oldDisplay: 'Yes',            // caption stored at write time; may be stale
  newDisplay: 'No',             // caption stored at write time; may be stale
  coded:      true,             // a caption was recorded for this field
  changed:    true,             // true | false | null (nothing to compare)
  malformed:  false,            // structured only: entry wasn't { old, new }
  extra:      null,             // structured only: keys beyond the five
}
```

> **`oldValue` / `newValue` lead; the `_display` captions are subordinate.**
> Captions are written once and never re-resolved, so they can disagree with
> the referenced row today — and in the current sample data **every one of them
> does** (§15.12). The UI renders the value prominently with the caption as a
> small italic line beneath, never the other way round.

`changed` is **computed, not assumed**, by comparing `oldValue` against
`newValue` as text, because JSON and the driver can each return one stored
value as a number here and a string there. The structured format is supposed to
record only changed fields, but that is a convention a writer can break, so a
logged no-op is filed honestly under "Unchanged".

Rows carry `changedCount`, `unchangedCount`, `fullRow` and `hasPredecessor` for
both formats.

#### Two honest limits, surfaced in the UI rather than hidden

- **IP address is never available** for snapshot rows. It is `null`, and the
  page says the format does not record it.
- **The action filter on a snapshot source is a post-filter.** The action is
  not stored, so it can only be applied after a page has been read and diffed,
  which means a page can return fewer rows than the page size. The response
  sets `actionFilterIsPostFilter` and the page explains it.

#### Paging a snapshot source cheaply

Ordering is by `AUDIT_ID`, not `AUDIT_ON`. `AUDIT_ID` is the primary key, so
paging is an index read; `AUDIT_ON` is not indexed, and `ID` is not indexed
either. Predecessors for exactly the rows on one page are then fetched in a
single statement that pins each `(ID, AUDIT_ID)` pair and finds the highest
`AUDIT_ID` below it. Measured at **270 ms on the 2.1 M row `MST_USER_AUDIT`**,
and flat at page 5,000.

A snapshot source must be chosen explicitly — there is no "all snapshot
tables" feed. Thirty tables holding 2.9 M rows between them, each with
different columns, have nothing to union on and should not be scanned behind a
default. The structured tables *are* unioned, because they share a column
format by definition and are small.

#### Snapshot action derivation

Each audit table is linked back to the table it audits, by foreign key first,
then by name (`MST_USER_AUDIT` → `MST_USER`), then by plural/`-ies` variants.
The evidence used is reported in `linkEvidence` so the guess is visible.

`getActions()` derives action names that are not stored anywhere, using a
window function over consecutive snapshots of the same record:

```
CREATE   first snapshot for a record
DELETE   IS_DELETED flips 0 -> 1
RESTORE  IS_DELETED flips 1 -> 0
UPDATE   anything else
```

Because that scans an entire audit table, it is a separate endpoint, carries a
`MAX_EXECUTION_TIME(120000)` hint, and caches results for 5 minutes.

`assertAuditTable()` validates any user-supplied table name against
`information_schema` before it is ever interpolated as an identifier.

---

## 11. API reference

Every endpoint under `/api` except `/api/auth/login` requires a session.
Non-`GET` requests additionally require `X-CSRF-Token`.

### Auth — `src/auth/routes.js`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/auth/login` | public | sign in; sets the `sid` cookie |
| POST | `/api/auth/logout` | session + CSRF | destroys the session |
| GET | `/api/auth/me` | session | current user, CSRF token, session times |
| GET | `/api/auth/stats` | session | signable-account counts |

`/me` re-reads the user from the database on every call, so a deleted or
disabled account loses access promptly rather than at session expiry.

### Data — `src/routes/api.js`

| Method | Path | Purpose | Measured |
|---|---|---|---|
| GET | `/api/users` | paginated listing | 19 ms |
| GET | `/api/users/facets` | roles + summary cards | 16 ms |
| GET | `/api/users.csv` | **all filtered users as CSV**, streamed | 30 ms / 495 KB |
| GET | `/api/volunteer-dashboard` | all aggregates | 140 ms |
| GET | `/api/volunteer-trend` | time series | 320 ms |
| GET | `/api/volunteer-organisations` | paginated organisations | 110 ms |
| GET | `/api/volunteer-export/preview` | row count, no file | 328 ms |
| GET | `/api/volunteer-export.xlsx` | the workbook | 3.5 s / 5.9 MB |
| GET | `/api/audit-overview` | all 269 tables, both audit systems | 730 ms |
| GET | `/api/audit-actions?table=` | derived snapshot actions | varies, cached |
| GET | `/api/audit-log` | one structured table's entries | 12 ms |
| GET | `/api/audit-sources` | every audit source, both formats | 30 ms |
| GET | `/api/audit-records` | **both formats, one common shape** | 12 ms / 270 ms |

Query parameters: `/api/users` takes `page`, `pageSize`, `sort`, `dir`, `q`,
`status`, `roleId`. `/api/volunteer-trend` takes `range`, `metric`.
The exports take `scope` and `contact`. `/api/audit-log` takes `table`, `type`,
`action`, `q`, `page`, `pageSize` — `table` is validated against structurally
detected log tables and returns 404 otherwise, so it can never reach SQL as an
unchecked identifier.

### Calling a state-changing endpoint

```js
await fetch('/api/auth/logout', {
  method: 'POST',
  headers: { 'X-CSRF-Token': window.csrfToken },
});
```

`public/nav.js` fetches `/api/auth/me` on every page load and exposes
`window.currentUser`, `window.csrfToken`, and a `window.whenSignedIn` promise.

### Error contract

Handlers are wrapped so a rejected promise becomes a 500 rather than crashing
the process. Unmatched `/api` paths return JSON, not the static handler's HTML.
`422` means a request was understood but cannot be satisfied (an audit table
with no `ID` column). `429` carries `Retry-After` in seconds.

> **Note:** `/api/users` and `/api/audit-*` propagate `e.message` to the
> client. `/api/auth/*` does not. See §15.

---

## 12. The frontend

No framework, no build. Each page is a self-contained HTML file with an inline
`<script>`, sharing a handful of plain-JS helpers.

| Page | Route | Endpoints used | State |
|---|---|---|---|
| Users | `/` | `/api/users`, `/api/users/facets` | **live** |
| Volunteer | `/volunteers.html` | dashboard, trend, organisations, export | **live** |
| Audit | `/audits.html` | `/api/audit-overview`, `/api/audit-actions`, `/api/audit-log` | **live** |
| Cohort | `/cohort.html` | none | **placeholder** |
| Batch Distribution | `/batch-distribution.html` | none | **placeholder** |
| Sign in | `/login.html` | `/api/auth/login` | live, public |

### The two placeholder pages

`cohort.html` and `batch-distribution.html` are **layout previews with
hard-coded numbers**. They are honest about it: `preview.js` renders a banner
reading *"Layout preview. Every figure on this page is placeholder content.
This page is not connected to the database yet"*, lists the intended source
tables, and disables the range buttons. The series is seeded pseudo-random so
the shape is stable between loads.

Nothing is wrong with them — they are simply unbuilt. But they occupy two of
the five nav entries, so anyone demoing this should know. Cohort names
`TXN_COHORT_HEADER`, `TXN_COHORT_PARTICIPANT`,
`TXN_COHORT_ACTIVITY_EXECUTION` and `MST_COHORT_STATUS` as its intended
sources.

### Shared helpers

- **`nav.js`** — builds the navbar, marks the active link, fetches `/me`,
  renders the user badge (including the amber duplicate-email `ID <n>` warning)
  and wires sign-out. Redirects to `/login.html` on a 401.
- **`chart.js`** — `createAreaChart(element)` returning an object with
  `.update({ points, valueKey, granularity, format, label })`. Hand-written SVG.
- **`tablecsv.js`** — `downloadTableAsCsv(table, filename)`. Exports what is on
  screen, no server round trip. A cell can carry `data-csv="1234"` to export a
  raw value, and `data-csv-skip` on a row omits it.
- **`preview.js`** — drives the two placeholder pages from a config object.
- **`brand.js`** — product name and tagline. Served publicly because the
  sign-in page needs it, so it must never contain anything non-public.

### The "what changed" dialog

`audits.html` lists audit records one line tall: a count, a preview of which
field names moved, and a **View changes** button. The full field-level diff
opens in a dialog showing the record's context (format, source, audited table,
record id, timestamp, actor, IP) then **Changed (n)** and **Unchanged (n)**
sections with every field, untruncated.

It is **hand-written, not a Bootstrap modal** — about 40 lines of CSS and JS
near the bottom of the page. This page already pulls Bootstrap CSS from a CDN
with no integrity hash (§15.6), and a dialog was not worth a second unpinned
script. It also works offline. Closes on the ✕, the footer button, a backdrop
click or `Escape`; focus moves to the close button on open and returns to the
triggering button on close; background scroll is locked while open.

The page holds the current page's rows in `pageRecords` so the dialog renders
from memory without refetching. `pageRecords` is replaced on every
`loadRecords()`, so the `data-changes="<index>"` on each button is only valid
for the page on screen — re-render before using an index.

### XSS handling

Pages build HTML with template strings and `innerHTML`, so escaping is manual —
and it is applied. Every page defines a local escape helper and routes
DB-derived values through it:

| File | Helper |
|---|---|
| `index.html`, `volunteers.html`, `audits.html` | `esc()` |
| `nav.js` | `escapeHtml()` |
| `preview.js` | `escapeText()` |

All five are the same five-character replacement over `& < > " '`. Verified
that free-text values most at risk — volunteer-entered `ORGANIZATION` names,
user names, emails, table names — are escaped at every render site.

Having the same function copied five times is a maintenance risk: a sixth page
could easily forget it. Worth extracting.

CSV export has its own protection: `tablecsv.js` prefixes any field starting
`=`, `+`, `@` or `-` with an apostrophe, the standard mitigation for CSV
formula injection, while leaving plain negative numbers numeric. It also emits
a UTF-8 BOM so Excel renders accented names correctly.

---

## 13. Configuration reference

`src/config.js` is the only place that reads `process.env`. Values already in
the environment win over the file, so `PORT=4567 node server.js` works.

### Which env file is read

```
ENV_FILE=.env.staging node server.js   -> that exact file
APP_ENV=staging       node server.js   -> .env.staging
(neither)                              -> .env
```

This keeps one credential set per environment in its own file rather than
editing a single `.env` back and forth and risking pointing at the wrong
database. If `ENV_FILE` or `APP_ENV` names a file that does not exist, startup
throws; a missing default `.env` is tolerated silently.

### Variables

| Variable | Default | Meaning |
|---|---|---|
| `DB_HOST` | — | **required** |
| `DB_PORT` | `3306` | |
| `DB_NAME` | — | **required** |
| `DB_USER` | — | **required** |
| `DB_PASSWORD` | — | **required** |
| `DB_SSL` | unset | `true` to encrypt and verify |
| `DB_SSL_CA` | unset | path to a CA PEM; implies `DB_SSL` |
| `DB_SSL_INSECURE` | `false` | `true` encrypts but skips verification |
| `DB_CONNECT_TIMEOUT_MS` | `10000` | |
| `PORT` | `3000` | |
| `AUTH_SECURE_COOKIES` | `false` | **set `true` under HTTPS** |
| `AUTH_IDLE_MINUTES` | `60` | sign out after inactivity |
| `AUTH_ABSOLUTE_MINUTES` | `720` | hard session cap |
| `AUTH_MAX_ATTEMPTS_EMAIL` | `8` | failures before locking one account |
| `AUTH_MAX_ATTEMPTS_IP` | `60` | failures before locking one address |
| `AUTH_LOCKOUT_MINUTES` | `15` | lockout duration |

The per-IP allowance is much larger than the per-email one on purpose: a whole
office can share one NAT address, so a tight IP limit would lock out
colleagues who typed nothing wrong. The per-email limit is what actually stops
targeted guessing.

### The connection pool

`connectionLimit: 8`, and `dateStrings: true`.

> That second option fixes a real bug. A MySQL `DATE` carries no timezone.
> Converted to a JS `Date` it becomes local midnight, and `toISOString()` then
> shifts it back by the UTC offset — `2025-03-23` was rendering as
> `2025-03-22` for anyone east of UTC. Keeping the driver's text avoids the
> round trip entirely. **Do not remove it.**

---

## 14. Security posture

What is genuinely in place, all verified by request:

| Concern | Measure | Verified |
|---|---|---|
| SQL injection | parameterised throughout; whitelists for `ORDER BY`, bounded ints for `LIMIT`/`OFFSET`, `information_schema` validation for table names | code read |
| XSS | manual escaping at every render site | code read |
| CSRF | `SameSite=Strict` **and** `X-CSRF-Token` | 403 on missing/wrong |
| Cookie theft via XSS | `HttpOnly` | header inspected |
| Session fixation | fresh id on every login | code read |
| Session hijacking | opaque 256-bit id, no payload | code read |
| Brute force | 8/email, 60/IP, 15 min | locked at attempt 9 |
| Account enumeration | one generic message | **timing leak, see §15** |
| Clickjacking | `X-Frame-Options: DENY` | header present |
| MIME sniffing | `X-Content-Type-Options: nosniff` | header present |
| Stale cached pages | `Cache-Control: no-store` on HTML | header present |
| Referrer leakage | `Referrer-Policy: same-origin` | header present |
| Cross-window attacks | `Cross-Origin-Opener-Policy: same-origin` | header present |
| Stack traces to users | generic 500, details logged | code read |
| Fingerprinting | `x-powered-by` disabled | header absent |
| CSV formula injection | `'` prefix on `= + @ -` | code read |
| PII over-exposure | address/phone never selected; contact opt-in; exports logged | code read |

Password comparison never uses `===`, which would return early on the first
differing byte and leak information about the stored value. Both candidates are
hashed to SHA-256 and compared with `crypto.timingSafeEqual`.

---

## 15. Problems worth your attention

Ordered by what I would fix first. Items 1–6 and 12 were found by reading and
testing this codebase; items 7–11 are already acknowledged in `AUTH.md` and
repeated here so one list covers everything.

### 1. `.env` contains live database credentials and will be in your zip

`.env` holds `DB_USER=root` and a plaintext `DB_PASSWORD`. `.gitignore` used to
keep it out of git, but **`.gitignore` does nothing for a zip file**, and git
has now been removed from this project entirely.

Before sending the archive:

```bash
zip -r AgastyaWarehouse.zip . -x '.env' -x 'node_modules/*'
```

Send the password through a separate channel, or let your colleague fill in
`.env.example`. Excluding `node_modules` drops 59 MB from the archive and
costs nothing — it is fully reproducible with `npm install` from the committed
`package-lock.json`.

### 2. The timing-attack defence is backwards, and it is measurable

`AUTH.md` claims "comparable CPU spent when no row matches". The opposite is
true. Measured on this machine, five runs each:

| Login attempt | Response time |
|---|---|
| Existing email, wrong password | **~8 ms** |
| Unknown email | **~80 ms** |

A clean 10× difference, which is a reliable account-enumeration oracle — the
exact thing the generic error message exists to prevent.

The cause is in `src/auth/service.js`. When a row exists, verification is a
SHA-256 compare of plaintext (microseconds). When no row exists,
`spendVerificationTime()` runs **full scrypt at N=32768** (~70 ms). The decoy
is roughly 10,000× more expensive than the path it is meant to mask.

Fix: make the decoy match the real path — a SHA-256 constant-time compare
against a dummy string — for as long as `MST_USER.PASS` stays plaintext. When
the passwords are eventually hashed (item 8), the current scrypt decoy becomes
correct and should be restored.

### 3. `res.sendFile(file, next)` fires the error handler on every success

In `src/app.js`:

```js
app.get('/login.html', (req, res, next) => {
  if (req.session) return res.redirect(302, '/');
  res.sendFile(path.join(publicDir, 'login.html'), next);   // <-- bug
});
app.get('/brand.js', (req, res, next) => {
  res.sendFile(path.join(publicDir, 'brand.js'), next);     // <-- same
});
```

`res.sendFile(path, callback)` invokes the callback when the transfer
**completes**, not only when it fails. On success `next()` is therefore called,
the request falls through to later middleware, and Express throws. Every single
load of the sign-in page logs:

```
[app] unhandled error: Cannot set headers after they are sent to the client
```

Reproduced on both Node 18.20.8 and 24.11.1, so this is Express API misuse, not
a version issue. The user still receives the correct page, so the only
symptom is log noise — but it masks real errors and inflates logs on the
most-hit public route.

Fix:

```js
res.sendFile(file, (err) => { if (err) next(err); });
```

### 4. No tests at all, and `AUTH.md` claims otherwise

There is no test file, no test directory, no test script and no test framework
anywhere in the project. `AUTH.md` states that `src/auth/passwords.js`
"already implements scrypt hashing (N=32768, r=8, p=1) **and is unit tested**".
That is not true today.

The highest-value things to cover first: the plausibility rule (because three
copies must agree), `credentials.js`, `rateLimit.js`, and the sort/page-size
whitelists.

### 5. `AUTH.md` documents an endpoint that no longer exists

Its endpoint table lists `GET /api/auth/context` as **public**, "counts only,
for the sign-in page". No such route exists. It became `/api/auth/stats` and
was correctly moved *behind* `requireAuth` — the code comment explains why
(serving account counts to anonymous callers is free reconnaissance). The
document was not updated. Correct the table so nobody builds against a
phantom public endpoint.

### 6. Bootstrap loads from CDN with no integrity check, and there is no CSP

All six pages pull `bootstrap@5.3.3` CSS, and two pull its JS bundle, from
`cdn.jsdelivr.net` with **no `integrity=` attribute** and no
`Content-Security-Policy` header anywhere in the app. A compromise or DNS
hijack of that CDN executes arbitrary script on an authenticated page.

Fix: add SRI hashes, or vendor Bootstrap into `public/` and drop the external
dependency — which also makes the app work offline. Then add a CSP; the app has
no third-party scripts beyond this one, so a tight policy is realistic.

### 7. Every signed-in user can see everything

There is no authorization layer. `requireAuth` checks only that *a* session
exists. Any of the 1,434 signable accounts — whatever their role — can read the
full user list and download the volunteer export including email and mobile.

`req.user.roleCode` is already populated from `MST_ROLE`, so the data needed to
enforce rules is sitting there unused. This is the largest functional gap.

### 8. Passwords are plaintext, and 3,438 accounts share one value

`MST_USER.PASS` holds plaintext. Verified: **104 distinct passwords** across
3,674 rows, and **3,438 accounts share a single value**. Learn one string and
you have thousands of accounts.

This application cannot fix it without writing to the database. What it does
instead is compare in constant time, never log or return a password, throttle
hard, and detect the stored format so hashed and plaintext rows can coexist:

```js
const FORMATS = [
  { name: 'scrypt',    test: (s) => s.startsWith('scrypt$'), verify: verifyScrypt },
  { name: 'plaintext', test: () => true,                     verify: constantTimeEquals },
];
```

`src/auth/passwords.js` already implements scrypt hashing and is ready. When a
migration is permitted, hash in place and the format detector handles the
transition with no downtime.

### 9. 66 email addresses map to multiple accounts

So "sign in as this email" is genuinely ambiguous, and authentication cannot
reliably establish *identity*. `anilhajeri@agastya.org` has 40 active rows;
`mayur.gajjar@agastya.org` has 9 rows with **2 different passwords**.

The lowest-matching-ID rule is deterministic and the ambiguity is surfaced in
the UI, which is the right interim handling. But this needs a data owner before
anything depends on who a user is — including item 7.

### 10. Sessions die with the process

The store is a `Map` in memory. A restart or deploy signs everyone out, and two
instances behind a load balancer would not share sessions. Redis, or a signed
stateless token with a short lifetime, when this needs to scale.

### 11. Serve over HTTPS and set `AUTH_SECURE_COOKIES=true`

The default is `false`, so the session cookie has no `Secure` attribute and can
travel in clear text. That undoes most of §14. This is the first thing to
change before real users.

### 12. The structured audit sample data is fabricated

`MST_AUDITS` holds 4 hand-written rows, one per verb. They are displayed in
full — the Audit page's job is to show what is recorded, not to judge it — but
do not treat them as a fixture. Every denormalised caption disagrees with the
database it references:

| Reference | `MST_AUDITS` says | The actual row |
|---|---|---|
| `VEHICLE_ID` 340 | TN-58-AB-1234 | "Force Traveller 3050", `AP032G2182` |
| `PROGRAM_ID` 232 | Science on Wheels | `uwh-qualcomm-msl-2` |
| `DRIVER_ID` 962 | Murugan S | Bokkena venkatesh |
| `INSTRUCTOR_ID` 510 | Ramesh Kumar | Shiva Prasad Sreeramoju |
| `USER_ID` 101 | Priya Sharma | RASHIKBHAI (no email) |

The trail also does not reconcile with the record it describes. Replaying the
create / update / delete entries yields
`VEHICLE_USED_FLAG=0, OPEN_READING=45210, IS_DELETED=1`; the live
`TXN_VEHICLE_LOG` row 3 is the unmodified original
(`VEHICLE_USED_FLAG=1, OPEN_READING=NULL, IS_DELETED=0`).

Consequences: you cannot use this data to test a replay or a restore, and the
captions on the Audit page contradict every other page in the app. Generate a
few entries from the real lookups before relying on it.

> **Both schema gaps noted here previously are now closed**, by
> `sql/mst_audits.sql` (§18). `ACTION` is
> `ENUM('create','update','delete','restore')` so a typo is rejected at write
> time, and `CHANGES` carries a `CHECK (JSON_TYPE(CHANGES) = 'OBJECT')`.
> Verified live on 2025-11-28. Apply the same two constraints to every
> per-table audit table you add — the template does.

### 13. Smaller items

- **Internal error messages reach the client.** `src/routes/api.js` returns
  `e.message` on 500 for the data endpoints, which can disclose schema or SQL
  detail. `src/auth/routes.js` correctly returns generic text; make the data
  API match.
- **No sign-in audit log.** Successful and failed logins are not recorded
  anywhere. Writing to the client's database is out of scope, but a file or
  external sink would do.
- **The plausibility rule is duplicated three times** (§9). Extract it.
- **The HTML-escape helper is duplicated five times** (§12). Extract it.
- **No `README`.** `DEVELOPER-GUIDE.md` now covers it, but a short `README.md`
  pointing at the three docs would help.
- **No linter config**, despite an `eslint-disable` comment in `src/app.js`.
- **No index on `MST_USER.EMAIL`**, so every sign-in scans 3,674 rows. Harmless
  at this size and it would need a schema change, so it is noted, not urgent.

### Not a problem, but know about it

Two of the five nav entries — **Cohort** and **Batch Distribution** — are
placeholder pages with invented numbers (§12). They are clearly labelled as
such on screen. Anyone demoing this should not present them as data.

---

## 16. How to verify the app yourself

Nothing here writes to the database. Reproduce the §14 and §15 results:

```bash
PORT=4599 node server.js &

# --- guards ---------------------------------------------------------------
curl -s -o /dev/null -w '%{http_code}\n' localhost:4599/api/users          # 401
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' \
     -H 'Accept: text/html' localhost:4599/                                # 302 -> /login.html?next=%2F
curl -s -o /dev/null -w '%{http_code}\n' localhost:4599/app.css            # 401 (behind the guard)
curl -s -o /dev/null -w '%{http_code}\n' \
     -H 'Accept: text/html' localhost:4599/login.html                      # 200

# --- headers --------------------------------------------------------------
curl -sD - -o /dev/null -H 'Accept: text/html' localhost:4599/login.html \
  | grep -iE 'x-frame|nosniff|referrer|cache-control|cross-origin'

# --- sign in (substitute a real row from MST_USER) ------------------------
curl -s -c /tmp/c.txt -X POST localhost:4599/api/auth/login \
     -H 'Content-Type: application/json' \
     -d '{"email":"YOU@example.com","password":"YOURS"}'

# --- CSRF -----------------------------------------------------------------
curl -s -b /tmp/c.txt -X POST localhost:4599/api/auth/logout               # 403
TOK=$(curl -s -b /tmp/c.txt localhost:4599/api/auth/me \
      | python3 -c 'import sys,json;print(json.load(sys.stdin)["csrfToken"])')
curl -s -b /tmp/c.txt -X POST localhost:4599/api/auth/logout \
     -H "X-CSRF-Token: $TOK"                                               # {"ok":true}

# --- the timing leak in §15.2 --------------------------------------------
for i in 1 2 3; do curl -s -o /dev/null -w '%{time_total}\n' \
  -X POST localhost:4599/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"real@example.com","password":"wrong"}'; done     # ~0.008
for i in 1 2 3; do curl -s -o /dev/null -w '%{time_total}\n' \
  -X POST localhost:4599/api/auth/login -H 'Content-Type: application/json' \
  -d "{\"email\":\"ghost$i@nowhere.invalid\",\"password\":\"wrong\"}"; done # ~0.080

# --- the sendFile bug in §15.3 -------------------------------------------
curl -s -o /dev/null localhost:4599/login.html
# then check the server log for:
#   [app] unhandled error: Cannot set headers after they are sent to the client
```

Careful with the throttle: 8 failed attempts on one email locks it for 15
minutes, and a correct password is refused while locked. The lockout is in
memory, so restarting the server clears it.

### Reconciling the numbers

```sql
-- should return 14
SELECT COUNT(*) FROM TXN_VOLUNTEER_PERIODIC_DATA
 WHERE NOT (COALESCE(BOYS,0)+COALESCE(GIRLS,0) <= 1000
   AND COALESCE(MENS,0) <= 1000 AND COALESCE(WOMENS,0) <= 1000
   AND COALESCE(SESSION_HOURS,0) <= 168 AND COALESCE(NO_OF_SESSIONS,0) <= 168);
```

---

## 17. Glossary

| Term | Meaning |
|---|---|
| **VMS** | Volunteer Management System, the upstream Django app (`Agastya_v2/vms`) this reports on |
| **Opportunity** | a posting a volunteer can take ("teach physics in Bangalore") |
| **Assignment** | one volunteer doing one opportunity |
| **Periodic data** | one week of one assignment — the weekly report |
| **Exposure** | `(BOYS + GIRLS) × (SESSION_HOURS / 2)`, stored on the row. Prefer summing the stored column over recomputing |
| **RVC** | Regional Volunteer Coordinator |
| **OVV** | a role code in `MST_ROLE` |
| **IV_ID** | a volunteer's external identifier, unique-constrained |
| **Plausible** | passing the §9 bounds check |
| **Anchor** | `MAX(WEEK_END_DATE)`, the reference point all chart ranges measure back from |
| **Ambiguous email** | an address matching more than one active `MST_USER` row |

### Upstream code layout, for cross-referencing

The Django application this reports on is a separate repository:

```
vms/
├── models.py                  State, Week, re-exports
├── existing_models.py         legacy shared tables (School, Class, Subject)
├── volunteer/
│   ├── models.py              the real VMS models
│   ├── services.py            query layer — business logic lives here
│   └── api/volunteer_form/view_volunteer_form.py   form submit + exposure
├── opportunity/models.py      Opportunity, Type, Category
└── management/commands/weekly_feedback.py   the weekly mailer
```

Its architecture is `views → services → models`; views never query directly. If
you need to know why a column holds what it holds, `weekly_feedback.py` is the
single best file to read.

> One upstream comment is wrong and has misled people:
> `vms/volunteer/models.py:222` documents exposure as `(10 B + 10 G) × (H/2)`.
> There is **no `10` multiplier** in the actual code. Verified: the stored
> `EXPOSURE` column matches the no-multiplier formula on all 46,341 valid rows.
> Trust the code.

---

## 18. The `sql/` folder

The only DDL anywhere near this repository. **Nothing here runs
automatically**, and the application itself never executes it — these are
scripts for a human to run against the database with a writing account.

| File | What it does |
|---|---|
| `sql/mst_audits.sql` | drops and recreates `MST_AUDITS`, then inserts 4 sample rows (one per verb) |
| `sql/audit_table_template.sql` | template for a per-table audit table; replace `<BASE>` |

### What `mst_audits.sql` changed, and why

Applied and verified live on 2025-11-28:

```sql
ACTION  ENUM('create','update','delete','restore') NOT NULL
CONSTRAINT CHK_AUDIT_CHANGES_OBJECT CHECK (JSON_TYPE(`CHANGES`) = 'OBJECT')
KEY IDX_AUDIT_ACTION (`ACTION`, `CREATED_ON`)
```

1. **`ACTION` was free `varchar(30)`.** The column collation is
   `utf8mb4_0900_ai_ci`, so casing already merged — `create` / `Create` /
   `CREATE` grouped together on their own. The real hazards were a **stray
   space**, which produced two buckets rendering identically on screen and
   counting separately, and **typos or tense** (`creat`, `created`), which the
   app's `UPPER(TRIM())` normalisation cannot repair. The ENUM rejects all of
   them at write time.
2. **`restore` was missing.** `IS_DELETED` 1 → 0 is a real transition:
   `MST_VEHICLE_AUDIT` contains **367** of them. The snapshot format already
   derives `RESTORE`, so without the verb the newer format would be losing
   information the older one kept, and un-deletes would need a JSON scan
   (`JSON_EXTRACT(CHANGES,'$.IS_DELETED.old') = 1`) instead of an indexed
   `WHERE ACTION = 'restore'`.
3. **`CHANGES` could hold an array, a bare string or JSON null.** The CHECK
   blocks exactly the shapes `describeChanges()` has to report as
   `unreadable`.

### If Django writes these rows

The upstream application is Django (`Agastya_v2/vms`), and Django's ORM models
this pattern as `CharField(choices=…)` rather than a MySQL `ENUM`. If the
writes come from Django, this is the friendlier equivalent with identical
enforcement:

```sql
`ACTION` varchar(20) NOT NULL,
CONSTRAINT `CHK_AUDIT_ACTION`
  CHECK (`ACTION` IN ('create','update','delete','restore')),
```

`ENUM` is in the file because `SHOW CREATE TABLE` then documents the allowed
values to the next reader.

### Adding a per-table audit table

Use the template and keep two things exactly:

- **The four columns** `AUDITABLE_TYPE`, `AUDITABLE_ID`, `ACTION`, `CHANGES`.
  Detection is by this column set. Rename or drop one and the table becomes
  invisible to the application.
- **The `_AUDITS` suffix.** `TXN_VEHICLE_LOG_AUDITS` resolves back to
  `TXN_VEHICLE_LOG`, which is stronger evidence than `AUDITABLE_TYPE`.

No application change is needed. The table appears on `/audits.html` by itself,
joins the "All new-format tables" feed, and gets its own source-filter entry.

---

## 19. Conventions to keep

Rules this codebase follows deliberately. Breaking one will not fail a test —
there are no tests (§15.4) — so they are written down instead.

### 1. The database is read-only to the application

No `INSERT`, `UPDATE`, `DELETE` or DDL in `src/`. Authentication, reporting and
exports are all `SELECT`. The `sql/` folder is for humans. This single
constraint explains most of what otherwise looks odd: in-process sessions,
plaintext password comparison, duplicate emails surfaced rather than cleaned.

### 2. Never drop client data

Covered in full in §10. If a value is missing, malformed or unreadable, show it
as empty / "odd shape" / "unreadable" and pass the stored value through. Four
places originally broke this and were fixed; the rule exists because a
warehouse that quietly hides rows misrepresents its source and the reader
cannot tell.

### 3. Detect by structure, never by name

A snapshot audit table is one carrying `AUDIT_ID` + `AUDIT_ON`. A structured
one carries the four columns above. An actor column is whichever of
`USER_ID` / `ACTOR_ID` the table actually has. Nothing is included or excluded
because of what it is called, which is why the per-table rollout needs no code
change and why a column rename did not break anything.

### 4. Say whether a number was recorded or derived

The snapshot format's action, actor and field diff are **reconstructed**; the
structured format's are **recorded**. The UI labels which, everywhere. Same
principle behind the plausibility rule reporting its excluded rows (§9) and
`linkEvidence` reporting how a table link was guessed.

### 5. Whitelist anything that cannot be parameterised

`ORDER BY` columns, page sizes and table names are all validated against a
fixed list or against `information_schema` before interpolation. Everything
else is a bound parameter. New sort key or filter? Add it to the whitelist, do
not interpolate the request value.

### 6. Escape every DB value rendered into HTML

Pages build markup with template strings, so escaping is manual. Each page has
a local `esc()`; `nav.js` has `escapeHtml()`; `preview.js` has `escapeText()`.
All identical. Route every value through one — free-text fields such as
volunteer `ORGANIZATION` are the live risk. (Five copies of one function is
itself a smell, noted in §15.13.)

### 7. Keep the plausibility rule in step

It is written out three times (§9) and the dashboard, the trend chart and the
export agree only because the copies match. Change one, change all three.

### 8. Prefer a comment explaining *why*

The existing comments record non-obvious reasoning — why `dateStrings: true`,
why `COLLATE utf8mb4_bin` inside `MIN()`, why the trend anchors to
`MAX(WEEK_END_DATE)`, why per-IP throttling is looser than per-email. Each marks
a bug already fixed or a trap already hit. Removing one invites its return.

### 9. Verify against the live database before claiming a number

Every figure in this guide was checked with SQL, which is how the fabricated
captions (§15.12), the no-op `MST_USER_AUDIT` rows (§10) and the login timing
leak (§15.2) were found. Dashboards agreeing with each other is not evidence.

### 10. Ask before anything destructive

`sql/mst_audits.sql` begins with `DROP TABLE`. Deleting, deploying or
overwriting client data needs a human decision, not an inference.
