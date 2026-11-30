const { pool } = require('../db');

/**
 * Volunteer Management System aggregates.
 *
 * Model graph (from Agastya_v2/vms):
 *   Volunteer (MST_VOLUNTEER)
 *     -> VolunteerAssignment (TXN_VOLUNTEER_ASSIGNMENT)   VOLUNTEER_ID, OPPORTUNITY_ID, STATUS_ID
 *          -> VolunteerPeriodicData (TXN_VOLUNTEER_PERIODIC_DATA)  weekly report
 *
 * Periodic data has no VOLUNTEER_ID: it reaches a volunteer only through the
 * assignment. None of these tables carry IS_DELETED, so no soft-delete filter
 * applies (filtering on it would silently return nothing).
 */

/**
 * Weekly reports containing impossible values, which otherwise dominate every
 * total. Bounds are physical or taken from the observed distribution:
 *   - a week contains 168 hours, so SESSION_HOURS and NO_OF_SESSIONS cannot exceed it
 *   - the largest genuine report has 370 students; 1000 leaves generous headroom
 * The excluded rows are reported rather than dropped quietly.
 */
/**
 * @param {string} t Table alias prefix. Required when the query also joins
 *   TXN_VOLUNTEER_ASSIGNMENT, which has its own NO_OF_SESSIONS column and
 *   would otherwise make the reference ambiguous.
 */
const plausible = (t = '') => `
  COALESCE(${t}BOYS, 0) + COALESCE(${t}GIRLS, 0) <= 1000
  AND COALESCE(${t}MENS, 0) <= 1000
  AND COALESCE(${t}WOMENS, 0) <= 1000
  AND COALESCE(${t}SESSION_HOURS, 0) <= 168
  AND COALESCE(${t}NO_OF_SESSIONS, 0) <= 168`;

const PLAUSIBLE = plausible();

const PLAUSIBILITY_RULE =
  'students (BOYS+GIRLS) <= 1000, MENS <= 1000, WOMENS <= 1000, '
  + 'SESSION_HOURS <= 168 and NO_OF_SESSIONS <= 168 (a week has 168 hours)';

/** MySQL returns SUM/COUNT of integers as strings; make them numbers. */
const n = (v) => (v === null || v === undefined ? null : Number(v));

function numeric(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = typeof v === 'string' && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : v;
  }
  return out;
}

async function getVolunteerDashboard() {
  const started = Date.now();

  const [
    [[headcount]],
    [[reportTotals]],
    [[quality]],
    excludedRows,
    gender,
    occupation,
    assignmentStatus,
    byYear,
    byMonth,
    bySubject,
  ] = await Promise.all([
    // Volunteers: registered, assigned, and actually reporting.
    pool.query(`
      SELECT
        (SELECT COUNT(*) FROM MST_VOLUNTEER) AS volunteers,
        (SELECT COUNT(DISTINCT VOLUNTEER_ID) FROM TXN_VOLUNTEER_ASSIGNMENT) AS volunteersAssigned,
        -- Plausibility applied here too, so this agrees with the export's
        -- "has reported" scope and with every metric below.
        (SELECT COUNT(DISTINCT a.VOLUNTEER_ID)
           FROM TXN_VOLUNTEER_PERIODIC_DATA p
           JOIN TXN_VOLUNTEER_ASSIGNMENT a ON a.ID = p.VOLUNTEER_ASSIGNMENT_ID
          WHERE p.RESPONSE_STATUS = 1 AND ${plausible('p.')}) AS volunteersReporting,
        (SELECT COUNT(*) FROM TXN_VOLUNTEER_ASSIGNMENT) AS assignments,
        (SELECT COUNT(*) FROM TXN_OPPORTUNITY) AS opportunities,
        (SELECT COUNT(*) FROM TXN_VOLUNTEER_MENTOR) AS mentors`),

    // Weekly reports. Sums cover responded + plausible rows only.
    pool.query(`
      SELECT
        COUNT(*) AS reports,
        SUM(RESPONSE_STATUS = 1) AS responded,
        SUM(VERIFICATION_STATUS = 1) AS verified,
        SUM(CASE WHEN RESPONSE_STATUS = 1 THEN COALESCE(BOYS,0) + COALESCE(GIRLS,0) ELSE 0 END) AS students,
        SUM(CASE WHEN RESPONSE_STATUS = 1 THEN COALESCE(BOYS,0) ELSE 0 END) AS boys,
        SUM(CASE WHEN RESPONSE_STATUS = 1 THEN COALESCE(GIRLS,0) ELSE 0 END) AS girls,
        SUM(CASE WHEN RESPONSE_STATUS = 1 THEN COALESCE(MENS,0) + COALESCE(WOMENS,0) ELSE 0 END) AS adults,
        ROUND(SUM(CASE WHEN RESPONSE_STATUS = 1 THEN COALESCE(EXPOSURE,0) ELSE 0 END)) AS exposure,
        SUM(CASE WHEN RESPONSE_STATUS = 1 THEN COALESCE(SESSION_HOURS,0) ELSE 0 END) AS sessionHours,
        SUM(CASE WHEN RESPONSE_STATUS = 1 THEN COALESCE(NO_OF_SESSIONS,0) ELSE 0 END) AS sessions,
        MIN(WEEK_END_DATE) AS firstWeek,
        MAX(WEEK_END_DATE) AS lastWeek
      FROM TXN_VOLUNTEER_PERIODIC_DATA
      WHERE ${PLAUSIBLE}`),

    // How much data the plausibility rule sets aside.
    pool.query(`
      SELECT COUNT(*) AS totalReports, SUM(NOT (${PLAUSIBLE})) AS excluded
        FROM TXN_VOLUNTEER_PERIODIC_DATA`),

    // The excluded rows themselves, so the exclusion is auditable.
    pool.query(`
      SELECT ID, VOLUNTEER_ASSIGNMENT_ID AS assignmentId, WEEK_END_DATE AS weekEnding,
             BOYS, GIRLS, MENS, WOMENS, SESSION_HOURS AS sessionHours,
             NO_OF_SESSIONS AS sessions, ROUND(EXPOSURE) AS exposure
        FROM TXN_VOLUNTEER_PERIODIC_DATA
       WHERE NOT (${PLAUSIBLE})
       ORDER BY GREATEST(COALESCE(BOYS,0), COALESCE(SESSION_HOURS,0), COALESCE(NO_OF_SESSIONS,0)) DESC`),

    pool.query(`
      SELECT CASE GENDER WHEN 'F' THEN 'Female' WHEN 'M' THEN 'Male'
                         WHEN NULL THEN 'Not recorded' ELSE COALESCE(GENDER,'Not recorded') END AS label,
             COUNT(*) AS volunteers
        FROM MST_VOLUNTEER GROUP BY label ORDER BY volunteers DESC`),

    pool.query(`
      SELECT COALESCE(o.NAME, 'Not recorded') AS label, COUNT(*) AS volunteers
        FROM MST_VOLUNTEER v
        LEFT JOIN MST_VOLUNTEER_OCCUPATION_TYPES o ON o.ID = v.OCCUPATION_ID
       GROUP BY label ORDER BY volunteers DESC`),

    // Ordered by the workflow order the model defines, not by volume.
    pool.query(`
      SELECT st.NAME AS label, st.ORDER_NO AS orderNo, COUNT(a.ID) AS assignments
        FROM MST_VOLUNTEER_ASSIGNMENT_STATUS st
        LEFT JOIN TXN_VOLUNTEER_ASSIGNMENT a ON a.STATUS_ID = st.ID
       GROUP BY st.ID, st.NAME, st.ORDER_NO ORDER BY st.ORDER_NO`),

    pool.query(`
      SELECT w.YEAR AS label, COUNT(*) AS reports, SUM(p.RESPONSE_STATUS = 1) AS responded,
             SUM(CASE WHEN p.RESPONSE_STATUS = 1 THEN COALESCE(p.BOYS,0)+COALESCE(p.GIRLS,0) ELSE 0 END) AS students,
             ROUND(SUM(CASE WHEN p.RESPONSE_STATUS = 1 THEN COALESCE(p.EXPOSURE,0) ELSE 0 END)) AS exposure
        FROM TXN_VOLUNTEER_PERIODIC_DATA p
        JOIN MST_WEEK w ON w.ID = p.WEEK_ID
       WHERE ${PLAUSIBLE}
       GROUP BY w.YEAR ORDER BY w.YEAR`),

    pool.query(`
      SELECT DATE_FORMAT(WEEK_END_DATE, '%Y-%m') AS label, COUNT(*) AS reports,
             SUM(RESPONSE_STATUS = 1) AS responded,
             SUM(CASE WHEN RESPONSE_STATUS = 1 THEN COALESCE(BOYS,0)+COALESCE(GIRLS,0) ELSE 0 END) AS students
        FROM TXN_VOLUNTEER_PERIODIC_DATA
       WHERE ${PLAUSIBLE}
       GROUP BY label ORDER BY label`),

    pool.query(`
      SELECT COALESCE(s.NAME, 'Not recorded') AS label, COUNT(*) AS reports,
             SUM(COALESCE(p.BOYS,0)+COALESCE(p.GIRLS,0)) AS students,
             ROUND(SUM(COALESCE(p.EXPOSURE,0))) AS exposure
        FROM TXN_VOLUNTEER_PERIODIC_DATA p
        LEFT JOIN MST_SUBJECT s ON s.ID = p.SUBJECT_ID
       WHERE p.RESPONSE_STATUS = 1 AND ${PLAUSIBLE}
       GROUP BY label ORDER BY reports DESC`),
  ]);

  const totals = numeric(reportTotals);
  const counts = numeric(headcount);

  const responded = n(totals.responded) || 0;
  const reports = n(totals.reports) || 0;

  return {
    generatedAt: new Date().toISOString(),
    tookMs: Date.now() - started,
    source: {
      volunteers: 'MST_VOLUNTEER',
      assignments: 'TXN_VOLUNTEER_ASSIGNMENT',
      periodic: 'TXN_VOLUNTEER_PERIODIC_DATA',
      exposureFormula: '(BOYS + GIRLS) x (SESSION_HOURS / 2), stored on the row',
    },
    headline: {
      ...counts,
      reports,
      responded,
      pending: reports - responded,
      responseRate: reports ? responded / reports : null,
      verified: n(totals.verified),
      students: n(totals.students),
      boys: n(totals.boys),
      girls: n(totals.girls),
      adults: n(totals.adults),
      exposure: n(totals.exposure),
      sessionHours: n(totals.sessionHours),
      sessions: n(totals.sessions),
      firstWeek: totals.firstWeek,
      lastWeek: totals.lastWeek,
    },
    dataQuality: {
      rule: PLAUSIBILITY_RULE,
      totalReports: n(numeric(quality).totalReports),
      excluded: n(numeric(quality).excluded),
      rows: excludedRows[0].map(numeric),
    },
    breakdowns: {
      gender: gender[0].map(numeric),
      occupation: occupation[0].map(numeric),
      assignmentStatus: assignmentStatus[0].map(numeric),
      byYear: byYear[0].map(numeric),
      byMonth: byMonth[0].map(numeric),
      bySubject: bySubject[0].map(numeric),
    },
  };
}

/**
 * Paginated list of every organisation volunteers come from.
 *
 * ORGANIZATION is free text, so the same body is entered inconsistently.
 * Grouping on TRIM() merges 3,137 raw values down to 2,914 real
 * organisations: 223 of them differed only by surrounding whitespace, which
 * split one organisation's volunteers across two rows. The column collation
 * is already case-insensitive, so "Atmiya University" and "Atmiya university"
 * group together without extra work.
 *
 * Each row reports how many raw spellings it merged, so the underlying data
 * problem stays visible instead of being quietly smoothed over.
 */
const ORG_SORTS = {
  volunteers: 'volunteers',
  name: 'name',
};

const ORG_PAGE_SIZES = [10, 25, 50, 100];

async function listOrganisations(params = {}) {
  const sort = Object.prototype.hasOwnProperty.call(ORG_SORTS, params.sort)
    ? params.sort : 'volunteers';
  const dir = String(params.dir).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const requested = Number(params.pageSize);
  const pageSize = ORG_PAGE_SIZES.includes(requested) ? requested : 10;
  const search = String(params.q || '').trim().slice(0, 100);

  const where = ["ORGANIZATION IS NOT NULL", "TRIM(ORGANIZATION) <> ''"];
  const values = [];
  if (search) {
    where.push('TRIM(ORGANIZATION) LIKE ?');
    values.push(`%${search.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;

  // The displayed name needs a binary collation inside MIN(). The column's own
  // collation is case-insensitive, so "AIF" and "Aif" compare equal and MIN()
  // may return either, making the label change between page loads. Comparing
  // bytes picks the same representative every time.
  const grouped = `
    SELECT MIN(TRIM(ORGANIZATION) COLLATE utf8mb4_bin) AS name,
           COUNT(*) AS volunteers,
           COUNT(DISTINCT ORGANIZATION) AS variants
      FROM MST_VOLUNTEER
      ${whereSql}
     GROUP BY TRIM(ORGANIZATION)`;

  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total FROM (${grouped}) g`, values
  );

  const totalPages = Math.max(1, Math.ceil(Number(total) / pageSize));
  const page = Math.min(Math.max(1, Math.floor(Number(params.page)) || 1), totalPages);
  const offset = (page - 1) * pageSize;

  // sort/dir come from the whitelist; page size and offset are bounded integers.
  const [rows] = await pool.query(
    `SELECT * FROM (${grouped}) g
      ORDER BY ${ORG_SORTS[sort]} ${dir}, name ASC
      LIMIT ${pageSize} OFFSET ${offset}`,
    values
  );

  const [[summary]] = await pool.query(`
    SELECT COUNT(*) AS volunteersTotal,
           SUM(ORGANIZATION IS NULL OR TRIM(ORGANIZATION) = '') AS withoutOrganisation
      FROM MST_VOLUNTEER`);

  return {
    rows: rows.map((r) => ({
      name: r.name,
      volunteers: Number(r.volunteers),
      variants: Number(r.variants),
    })),
    page,
    pageSize,
    total: Number(total),
    totalPages,
    sort,
    dir: dir.toLowerCase(),
    search,
    pageSizes: ORG_PAGE_SIZES,
    summary: {
      organisations: Number(total),
      volunteersTotal: Number(summary.volunteersTotal),
      withoutOrganisation: Number(summary.withoutOrganisation),
    },
  };
}

module.exports = { getVolunteerDashboard, listOrganisations };
