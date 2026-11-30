#!/usr/bin/env node
/**
 * Preflight check for a database this application has not seen before.
 *
 * Answers, before you start the server and wonder why a page is empty:
 *   - can we connect at all, and to what
 *   - are the tables each page needs actually there
 *   - which audit tables are detected, in both formats
 *   - can anyone sign in, and specifically can the allow-listed account
 *   - does anything differ from what the guide documents
 *
 * READ ONLY. Runs SELECT and information_schema queries, nothing else.
 *
 *     APP_ENV=staging node scripts/preflight.js
 *     ENV_FILE=.env.staging node scripts/preflight.js
 *
 * Exit code 0 = usable, 1 = something blocking. Safe to run repeatedly.
 */

const config = require('../src/config');
const { pool } = require('../src/db');

/* ---------------------------------------------------------------- */
/* Output helpers                                                   */
/* ---------------------------------------------------------------- */

const C = process.stdout.isTTY
  ? { r: '\x1b[31m', g: '\x1b[32m', y: '\x1b[33m', d: '\x1b[2m', b: '\x1b[1m', x: '\x1b[0m' }
  : { r: '', g: '', y: '', d: '', b: '', x: '' };

let blocking = 0;
let warnings = 0;

const head = (t) => console.log(`\n${C.b}${t}${C.x}\n${'-'.repeat(t.length)}`);
const ok = (label, value = '') => console.log(`  ${C.g}OK${C.x}    ${label}${value ? `  ${C.d}${value}${C.x}` : ''}`);
const warn = (label, why = '') => { warnings++; console.log(`  ${C.y}WARN${C.x}  ${label}${why ? `\n        ${C.d}${why}${C.x}` : ''}`); };
const fail = (label, why = '') => { blocking++; console.log(`  ${C.r}FAIL${C.x}  ${label}${why ? `\n        ${C.d}${why}${C.x}` : ''}`); };
const note = (t) => console.log(`        ${C.d}${t}${C.x}`);

const n = (v) => Number(v || 0).toLocaleString('en-US');

/** Runs a query, returning null instead of throwing so one gap cannot stop the run. */
async function tryQuery(sql, values = []) {
  try {
    const [rows] = await pool.query(sql, values);
    return rows;
  } catch (e) {
    return { __error: e.message };
  }
}
const failed = (r) => !r || r.__error;

/* ---------------------------------------------------------------- */

async function main() {
  const DB = config.db.database;

  head('1. Configuration');
  console.log(`  env file   ${config.envFile || '(none - using process environment)'}`);
  console.log(`  APP_ENV    ${config.envName}`);
  console.log(`  target     ${config.db.user || '?'}@${config.db.host || '?'}:${config.db.port}/${DB || '?'}`);
  console.log(`  TLS        ${config.db.ssl
    ? `on${config.db.ssl.rejectUnauthorized === false ? ' (NOT verifying the certificate)' : ' (verifying)'}`
    : 'off'}`);
  console.log(`  HTTP port  ${config.port}`);

  // A stale `export DB_HOST=...` in the shell silently beats the file, which
  // means this process can be pointed at a different database than the one
  // the file describes. Caught here because it is invisible otherwise.
  if (config.envOverrides.length) {
    fail(`Your shell environment is overriding ${config.envOverrides.join(', ')}`,
      `${config.envFile} sets ${config.envOverrides.length === 1 ? 'this' : 'these'}, but the\n`
      + '        environment already had different values and the environment wins.\n'
      + '        The target shown above may NOT be the database you intended.\n'
      + '        Clear them and run again:\n'
      + `          unset ${config.envOverrides.map((k) => k).join(' ')}\n`
      + '        A common cause is having run:  set -a; . ./.env; set +a');
  }

  // config key -> the variable name the user actually has to set.
  const ENV_NAME = { host: 'DB_HOST', database: 'DB_NAME', user: 'DB_USER' };
  const missing = Object.keys(ENV_NAME).filter((k) => !config.db[k]);
  if (missing.length) {
    fail(`Not set: ${missing.map((k) => ENV_NAME[k]).join(', ')}`,
      'Staging credentials often arrive as a username and password only. You also\n'
      + '        need the host and the database name - ask for:\n'
      + '          - hostname or IP, and port if not 3306\n'
      + '          - the database (schema) name\n'
      + '          - whether TLS is required, and a CA file if so\n'
      + '          - whether your IP must be allow-listed');
  }
  if (blocking) return;

  if (!config.db.ssl && config.db.host !== '127.0.0.1' && config.db.host !== 'localhost') {
    warn('Connecting to a remote host without TLS',
      'Credentials and every row travel in clear text. Set DB_SSL=true.');
  }
  if (config.db.ssl && config.db.ssl.rejectUnauthorized === false) {
    warn('DB_SSL_INSECURE=true', 'Encrypted, but cannot prove which server it reached.');
  }

  /* -------------------------------------------------------------- */
  head('2. Connection');
  const version = await tryQuery('SELECT VERSION() AS v, DATABASE() AS db, NOW() AS t');
  if (failed(version)) {
    fail('Cannot connect', version && version.__error);
    note('Check host, port, credentials, TLS, and whether your IP is allow-listed.');
    return;
  }
  ok('Connected', `MySQL ${version[0].v}`);
  ok('Database', version[0].db);
  ok('Server time', String(version[0].t));

  const ver = String(version[0].v);
  const major = Number(ver.split('.')[0]);
  const minor = Number(ver.split('.')[1] || 0);
  if (major < 8) {
    fail(`MySQL ${ver} is too old`,
      'Window functions are required by the audit action derivation (8.0+).');
  } else if (major === 8 && minor === 0) {
    ok('Window functions + JSON available');
  }

  /* -------------------------------------------------------------- */
  head('3. Write protection');
  const grants = await tryQuery('SHOW GRANTS FOR CURRENT_USER()');
  if (failed(grants)) {
    warn('Could not read grants', 'Not fatal; the application only issues SELECT regardless.');
  } else {
    const all = grants.map((r) => Object.values(r)[0]).join(' | ');
    const readOnly = !/\bALL PRIVILEGES\b/i.test(all)
      && !/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/i.test(all);
    if (readOnly) {
      ok('Account looks read-only', 'the safest way to run this');
    } else {
      warn('Account can write to this database',
        'The application never writes, but a read-only grant would enforce that:\n'
        + `        GRANT SELECT ON \`${DB}\`.* TO '<user>'@'%';`);
    }
  }

  /* -------------------------------------------------------------- */
  head('4. Tables each page needs');
  const tables = await tryQuery(
    `SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?`, [DB]
  );
  if (failed(tables)) { fail('Cannot read information_schema', tables.__error); return; }

  const present = new Set(tables.map((t) => t.TABLE_NAME.toUpperCase()));
  ok('Tables and views visible', n(tables.length));

  const NEEDED = {
    'Sign-in': ['MST_USER', 'MST_ROLE'],
    'Users page': ['MST_USER', 'MST_ROLE', 'MST_REGION', 'MST_AREA'],
    'Volunteer pages': ['MST_VOLUNTEER', 'TXN_VOLUNTEER_ASSIGNMENT',
      'TXN_VOLUNTEER_PERIODIC_DATA', 'MST_VOLUNTEER_ASSIGNMENT_STATUS',
      'MST_VOLUNTEER_OCCUPATION_TYPES', 'MST_SUBJECT', 'MST_WEEK',
      'TXN_OPPORTUNITY', 'TXN_VOLUNTEER_MENTOR'],
  };
  for (const [feature, list] of Object.entries(NEEDED)) {
    const missing = list.filter((t) => !present.has(t));
    if (!missing.length) ok(feature, `${list.length} tables present`);
    else if (feature === 'Sign-in') fail(`${feature}: missing ${missing.join(', ')}`,
      'Nobody can sign in without these.');
    else warn(`${feature}: missing ${missing.join(', ')}`,
      'That page will be empty or error. Everything else still works.');
  }

  /* -------------------------------------------------------------- */
  head('5. Audit coverage');
  const snap = await tryQuery(
    `SELECT TABLE_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND COLUMN_NAME IN ('AUDIT_ID','AUDIT_ON')
      GROUP BY TABLE_NAME HAVING COUNT(DISTINCT COLUMN_NAME) = 2`, [DB]
  );
  if (failed(snap)) warn('Could not detect snapshot audit tables', snap.__error);
  else if (snap.length) ok('Snapshot audit tables', `${n(snap.length)} (detected by AUDIT_ID + AUDIT_ON)`);
  else warn('No snapshot audit tables found', 'The Audit page will show no snapshot coverage.');

  const structured = await tryQuery(
    `SELECT TABLE_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ?
        AND COLUMN_NAME IN ('AUDITABLE_TYPE','AUDITABLE_ID','ACTION','CHANGES')
      GROUP BY TABLE_NAME HAVING COUNT(DISTINCT COLUMN_NAME) = 4`, [DB]
  );
  if (failed(structured)) warn('Could not detect structured audit tables', structured.__error);
  else if (structured.length) {
    ok('Structured audit tables', structured.map((r) => r.TABLE_NAME).join(', '));
    for (const { TABLE_NAME } of structured) {
      const t = await tryQuery(
        `SELECT COLUMN_TYPE FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = 'ACTION'`, [DB, TABLE_NAME]
      );
      if (!failed(t) && t.length && !/^enum/i.test(t[0].COLUMN_TYPE)) {
        warn(`${TABLE_NAME}.ACTION is ${t[0].COLUMN_TYPE}, not an ENUM`,
          "A typo such as 'creat' becomes a silent extra action. See sql/mst_audits.sql.");
      }
    }
  } else {
    note('No structured audit tables. Expected if staging predates that format;');
    note('the Audit page will show snapshot coverage only. Not a problem.');
  }

  /* -------------------------------------------------------------- */
  head('6. Sign-in');
  const passCol = await tryQuery(
    `SELECT COLUMN_TYPE, CHARACTER_MAXIMUM_LENGTH AS len FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'MST_USER' AND COLUMN_NAME = 'PASS'`, [DB]
  );
  if (!failed(passCol) && passCol.length) {
    const len = Number(passCol[0].len || 0);
    if (len >= 130) ok(`MST_USER.PASS is ${passCol[0].COLUMN_TYPE}`, 'wide enough for a scrypt hash');
    else warn(`MST_USER.PASS is ${passCol[0].COLUMN_TYPE}`,
      `A scrypt hash is 130 characters and will be truncated, so passwords must stay\n`
      + `        plaintext here. Widen it to store hashes:\n`
      + `        ALTER TABLE \`MST_USER\` MODIFY \`PASS\` varchar(255) NULL;`);
  }

  const ACTIVE = `COALESCE(u.IS_DELETED, 0) = 0
    AND u.EMAIL IS NOT NULL AND TRIM(u.EMAIL) <> ''
    AND u.PASS  IS NOT NULL AND u.PASS  <> ''`;

  const stats = await tryQuery(`
    SELECT (SELECT COUNT(*) FROM MST_USER) AS total,
           (SELECT COUNT(*) FROM MST_USER u WHERE ${ACTIVE}) AS signable,
           (SELECT COUNT(*) FROM (
              SELECT LOWER(TRIM(u.EMAIL)) e FROM MST_USER u WHERE ${ACTIVE}
               GROUP BY e HAVING COUNT(*) > 1) t) AS duplicates`);
  if (failed(stats)) fail('Cannot read MST_USER', stats.__error);
  else {
    ok('Accounts', `${n(stats[0].total)} rows, ${n(stats[0].signable)} able to sign in`);
    if (Number(stats[0].duplicates) > 0) {
      warn(`${n(stats[0].duplicates)} email addresses map to several active accounts`,
        'Sign-in resolves to the lowest ID whose password matches.');
    }
  }

  const allowed = config.auth.allowedEmails;
  if (!allowed.length) {
    warn('AUTH_ALLOWED_EMAILS is empty', 'Any of the accounts above can sign in.');
  } else {
    for (const email of allowed) {
      const row = await tryQuery(
        `SELECT u.ID, u.NAME, r.CODE AS role, LENGTH(u.PASS) AS pass_len
           FROM MST_USER u LEFT JOIN MST_ROLE r ON r.ID = u.ROLE_ID
          WHERE ${ACTIVE} AND LOWER(TRIM(u.EMAIL)) = ?
          ORDER BY u.ID LIMIT 1`, [email]
      );
      if (failed(row)) fail(`Could not check ${email}`, row.__error);
      else if (!row.length) {
        fail(`Allow-listed account ${email} cannot sign in here`,
          'It does not exist, has no password, or is soft deleted. Nobody will get in.\n'
          + '        Fix by one of:\n'
          + '          - run sql/create_warehouse_admin.sql against this database\n'
          + '          - set AUTH_ALLOWED_EMAILS to an account that exists here\n'
          + '          - set AUTH_ALLOWED_EMAILS= (empty) to allow any account');
      } else {
        ok(`Allow-listed account can sign in`,
          `${email} -> ID ${row[0].ID}, ${row[0].NAME}, role ${row[0].role || 'none'}`);
      }
    }
  }

  /* -------------------------------------------------------------- */
  head('7. Data volumes');
  for (const [label, table] of [
    ['Users', 'MST_USER'], ['Volunteers', 'MST_VOLUNTEER'],
    ['Assignments', 'TXN_VOLUNTEER_ASSIGNMENT'], ['Weekly reports', 'TXN_VOLUNTEER_PERIODIC_DATA'],
  ]) {
    if (!present.has(table)) { note(`${label.padEnd(16)} table absent`); continue; }
    const r = await tryQuery(`SELECT COUNT(*) AS c FROM \`${table}\``);
    if (failed(r)) note(`${label.padEnd(16)} unreadable: ${r.__error}`);
    else console.log(`  ${label.padEnd(16)} ${n(r[0].c).padStart(12)}  ${C.d}${table}${C.x}`);
  }

  if (present.has('TXN_VOLUNTEER_PERIODIC_DATA')) {
    const bad = await tryQuery(`
      SELECT COUNT(*) AS c FROM TXN_VOLUNTEER_PERIODIC_DATA
       WHERE NOT (COALESCE(BOYS,0)+COALESCE(GIRLS,0) <= 1000
              AND COALESCE(MENS,0) <= 1000 AND COALESCE(WOMENS,0) <= 1000
              AND COALESCE(SESSION_HOURS,0) <= 168
              AND COALESCE(NO_OF_SESSIONS,0) <= 168)`);
    if (!failed(bad)) {
      const c = Number(bad[0].c);
      if (c === 0) ok('No implausible weekly reports');
      else warn(`${n(c)} weekly reports hold impossible values`,
        'Excluded from every total and listed on the volunteer page. See guide §9.');
    }
    const span = await tryQuery(
      `SELECT MIN(WEEK_END_DATE) AS f, MAX(WEEK_END_DATE) AS l FROM TXN_VOLUNTEER_PERIODIC_DATA`);
    if (!failed(span) && span[0].f) {
      ok('Reporting period', `${span[0].f} to ${span[0].l}`);
      note('Chart ranges anchor to the latest week, not today, so old data still charts.');
    }
  }

  /* -------------------------------------------------------------- */
  head('Summary');
  if (blocking) {
    console.log(`  ${C.r}${blocking} blocking problem(s)${C.x} and ${warnings} warning(s).`);
    console.log('  Fix the FAIL lines above, then run this again.');
  } else if (warnings) {
    console.log(`  ${C.g}Usable.${C.x} ${warnings} warning(s) worth reading, nothing blocking.`);
    console.log(`  Start it with:  ${C.b}APP_ENV=${config.envName === 'default' ? 'staging' : config.envName} npm start${C.x}`);
  } else {
    console.log(`  ${C.g}All checks passed.${C.x}`);
    console.log(`  Start it with:  ${C.b}APP_ENV=${config.envName === 'default' ? 'staging' : config.envName} npm start${C.x}`);
  }
}

main()
  .catch((e) => { blocking++; console.error(`\n${C.r}Unexpected error:${C.x} ${e.message}`); })
  .finally(async () => {
    await pool.end().catch(() => {});
    process.exit(blocking ? 1 : 0);
  });
