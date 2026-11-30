const { pool } = require('../db');

/**
 * Paginated, sortable user listing from MST_USER.
 *
 * Read-only, like the rest of this application.
 *
 * ADDRESS and CONTACT_NUMBER are deliberately NOT selected. Both hold real
 * personal data (3,430 and 3,585 rows respectively) and the client has not yet
 * confirmed who may see it, so it never leaves the database. The UI shows a
 * clearly labelled placeholder until that decision is made.
 */

/**
 * Sortable columns, mapped to SQL expressions.
 *
 * A whitelist is the only safe way to accept a sort column: ORDER BY cannot be
 * parameterised, so an unchecked value would be string-interpolated into SQL.
 */
const SORTABLE = {
  id: 'u.ID',
  name: 'u.NAME',
  email: 'u.EMAIL',
  role: 'ro.NAME',
  region: 'r.NAME',
  area: 'a.NAME',
  status: 'COALESCE(u.IS_DELETED, 0)',
  createdOn: 'u.CREATED_ON',
  createdBy: 'c.NAME',
};

const DEFAULT_SORT = 'id';
const DEFAULT_DIR = 'asc';
const DEFAULT_PAGE_SIZE = 10;
const ALLOWED_PAGE_SIZES = [10, 25, 50, 100];

/** Coerces and bounds the request, so bad input cannot reach SQL. */
function normaliseQuery(params = {}) {
  const sort = Object.prototype.hasOwnProperty.call(SORTABLE, params.sort)
    ? params.sort : DEFAULT_SORT;
  const dir = String(params.dir).toLowerCase() === 'desc' ? 'DESC' : 'ASC';

  const requestedSize = Number(params.pageSize);
  const pageSize = ALLOWED_PAGE_SIZES.includes(requestedSize)
    ? requestedSize : DEFAULT_PAGE_SIZE;

  const page = Math.max(1, Math.floor(Number(params.page)) || 1);

  const status = ['active', 'inactive'].includes(params.status) ? params.status : 'all';
  const search = String(params.q || '').trim().slice(0, 100);

  const roleId = Number.isInteger(Number(params.roleId)) && params.roleId !== ''
    && params.roleId !== undefined && params.roleId !== null
    ? Number(params.roleId) : null;

  return { sort, dir, page, pageSize, status, search, roleId };
}

function buildFilters({ status, search, roleId }) {
  const clauses = [];
  const values = [];

  if (status === 'active') clauses.push('COALESCE(u.IS_DELETED, 0) = 0');
  if (status === 'inactive') clauses.push('COALESCE(u.IS_DELETED, 0) = 1');

  if (roleId !== null) {
    clauses.push('u.ROLE_ID = ?');
    values.push(roleId);
  }

  if (search) {
    // Escape LIKE wildcards so a literal % or _ is not treated as a pattern.
    const term = `%${search.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    clauses.push('(u.NAME LIKE ? OR u.EMAIL LIKE ? OR CAST(u.ID AS CHAR) = ?)');
    values.push(term, term, search);
  }

  return {
    where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    values,
  };
}

const JOINS = `
  FROM MST_USER u
  LEFT JOIN MST_ROLE   ro ON ro.ID = u.ROLE_ID
  LEFT JOIN MST_REGION r  ON r.ID  = u.REGION_ID
  LEFT JOIN MST_AREA   a  ON a.ID  = u.AREA_ID
  LEFT JOIN MST_USER   c  ON c.ID  = u.CREATED_BY`;

async function listUsers(params = {}) {
  const query = normaliseQuery(params);
  const { where, values } = buildFilters(query);

  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total ${JOINS} ${where}`,
    values
  );

  const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
  const page = Math.min(query.page, totalPages);
  const offset = (page - 1) * query.pageSize;

  // sort/dir come from the whitelist above; page size and offset are bounded
  // integers, so neither can carry arbitrary input into the statement.
  const orderBy = `${SORTABLE[query.sort]} ${query.dir}`;

  const [rows] = await pool.query(
    `SELECT
       u.ID            AS id,
       u.NAME          AS name,
       u.EMAIL         AS email,
       u.CODE          AS code,
       u.ROLE_ID       AS roleId,
       ro.NAME         AS role,
       ro.CODE         AS roleCode,
       u.REGION_ID     AS regionId,
       r.NAME          AS region,
       u.AREA_ID       AS areaId,
       a.NAME          AS area,
       COALESCE(u.IS_DELETED, 0) AS isDeleted,
       u.CREATED_ON    AS createdOn,
       u.CREATED_BY    AS createdById,
       c.NAME          AS createdBy
     ${JOINS} ${where}
     ORDER BY ${orderBy}, u.ID ${query.dir}
     LIMIT ${query.pageSize} OFFSET ${offset}`,
    values
  );

  return {
    rows: rows.map((row) => ({
      ...row,
      active: Number(row.isDeleted) === 0,
      // Flagged so the UI can explain why personal details are not shown.
      personalDetails: null,
    })),
    page,
    pageSize: query.pageSize,
    total: Number(total),
    totalPages,
    sort: query.sort,
    dir: query.dir.toLowerCase(),
    filters: { status: query.status, search: query.search, roleId: query.roleId },
    sortable: Object.keys(SORTABLE),
    pageSizes: ALLOWED_PAGE_SIZES,
  };
}

/* ------------------------------------------------------------------ */
/* CSV export                                                          */
/* ------------------------------------------------------------------ */

/**
 * Columns written to the CSV, in order.
 *
 * Mirrors the on-screen table. ADDRESS and CONTACT_NUMBER are absent for the
 * same reason they are absent from listUsers: the client has not said who may
 * see them, so they never leave the database. The UI's "Personal" column is a
 * placeholder, so there is nothing to export for it.
 */
const CSV_COLUMNS = [
  ['id', 'ID'],
  ['name', 'Name'],
  ['email', 'Email'],
  ['code', 'Code'],
  ['role', 'Role'],
  ['roleCode', 'Role code'],
  ['region', 'Region'],
  ['area', 'Area'],
  ['status', 'Status'],
  ['createdOn', 'Created on'],
  ['createdBy', 'Created by'],
];

/**
 * Escapes one CSV field.
 *
 * Two separate concerns, same as public/tablecsv.js:
 *  - Structure: a field holding a comma, quote or newline must be quoted and
 *    its inner quotes doubled.
 *  - Safety: a spreadsheet treats a leading =, +, @ or - as a formula, so text
 *    starting with one is prefixed with an apostrophe. Without this a stored
 *    value such as =HYPERLINK(...) executes when the file is opened. Plain
 *    negative numbers are left alone so they stay numeric.
 */
function csvField(value) {
  let text = value === null || value === undefined ? '' : String(value);

  const risky = /^[=+@\t\r]/.test(text)
    || (/^-/.test(text) && !/^-?\d+(\.\d+)?$/.test(text));
  if (risky) text = `'${text}`;

  if (/[",\r\n]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** Always quoted, whatever the content. */
const quoted = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;

/**
 * Builds the header line.
 *
 * Every cell is quoted, which is valid CSV everywhere and fixes a real bug: a
 * file whose first bytes are `ID` is sniffed as a SYLK document by Excel and
 * WPS, which then refuse to open it ("detected that ... is a SYLK file, but
 * cannot load it"). A UTF-8 BOM does not help, because the sniffer skips it.
 * Starting the file with a quote character means no sniffer can mistake it,
 * and the column can still be called "ID".
 */
const csvHeaderRow = (headers) => headers.map(quoted).join(',');

/** Filename describing the filters that produced the file. */
function csvFilename(query) {
  const parts = ['users', new Date().toISOString().slice(0, 10)];
  if (query.status !== 'all') parts.push(query.status);
  if (query.roleId !== null) parts.push(`role-${query.roleId}`);
  if (query.search) parts.push('filtered');
  return `${parts.join('-')}.csv`;
}

/**
 * Streams every row matching the current filters as CSV.
 *
 * Deliberately NOT paginated: the table shows 10 rows, and a CSV of those 10
 * would be useless. The same filters and sort are honoured so the file matches
 * what the screen is describing, just complete.
 *
 * Streamed row by row, so the response starts immediately and the result set
 * is never held in memory. Headers must therefore be set by the caller before
 * the first row, and a mid-stream failure can only be logged.
 *
 * @returns {Promise<{rowCount: number, query: object}>}
 */
async function streamCsv(res, params = {}) {
  const query = normaliseQuery(params);
  const { where, values } = buildFilters(query);
  const orderBy = `${SORTABLE[query.sort]} ${query.dir}`;

  // Byte order mark, so Excel reads accented names as UTF-8 rather than
  // showing mojibake. CRLF line endings, which is what the CSV spec says and
  // what spreadsheet software expects.
  res.write('\uFEFF');
  res.write(`${csvHeaderRow(CSV_COLUMNS.map(([, header]) => header))}\r\n`);

  const connection = await pool.getConnection();
  let rowCount = 0;

  try {
    // sort/dir come from the whitelist; every filter value is a bound
    // parameter. No LIMIT, so this returns the whole filtered set.
    const sql = `
      SELECT
        u.ID         AS id,
        u.NAME       AS name,
        u.EMAIL      AS email,
        u.CODE       AS code,
        ro.NAME      AS role,
        ro.CODE      AS roleCode,
        r.NAME       AS region,
        a.NAME       AS area,
        CASE WHEN COALESCE(u.IS_DELETED, 0) = 0 THEN 'Active' ELSE 'Inactive' END AS status,
        u.CREATED_ON AS createdOn,
        c.NAME       AS createdBy
      ${JOINS} ${where}
      ORDER BY ${orderBy}, u.ID ${query.dir}`;

    const stream = connection.connection.query(sql, values).stream();

    await new Promise((resolve, reject) => {
      stream.on('data', (row) => {
        res.write(`${CSV_COLUMNS.map(([key]) => csvField(row[key])).join(',')}\r\n`);
        rowCount += 1;
      });
      stream.on('error', reject);
      stream.on('end', resolve);
    });

    return { rowCount, query };
  } finally {
    connection.release();
  }
}

/** Roles with user counts, for the filter dropdown. */
async function listRoles() {
  const [rows] = await pool.query(
    `SELECT ro.ID AS id, ro.NAME AS name, ro.CODE AS code, COUNT(u.ID) AS users
       FROM MST_ROLE ro
       LEFT JOIN MST_USER u ON u.ROLE_ID = ro.ID
      GROUP BY ro.ID, ro.NAME, ro.CODE
      HAVING users > 0
      ORDER BY ro.NAME`
  );
  return rows.map((r) => ({ ...r, users: Number(r.users) }));
}

/** Headline counts shown above the table. */
async function getSummary() {
  const [[row]] = await pool.query(
    `SELECT COUNT(*) AS total,
            SUM(COALESCE(IS_DELETED, 0) = 0) AS active,
            SUM(COALESCE(IS_DELETED, 0) = 1) AS inactive,
            SUM(EMAIL IS NOT NULL AND TRIM(EMAIL) <> '') AS withEmail
       FROM MST_USER`
  );
  return {
    total: Number(row.total),
    active: Number(row.active),
    inactive: Number(row.inactive),
    withEmail: Number(row.withEmail),
  };
}

module.exports = {
  listUsers, listRoles, getSummary, streamCsv, csvFilename, csvField,
  normaliseQuery, SORTABLE, ALLOWED_PAGE_SIZES, CSV_COLUMNS,
};
