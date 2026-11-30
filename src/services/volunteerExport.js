const ExcelJS = require('exceljs');
const { pool } = require('../db');

/**
 * One-row-per-volunteer export.
 *
 * A volunteer is not naturally one row. The data fans out:
 *
 *   34,410 volunteers -> 35,679 assignments -> 95,577 weekly reports
 *
 * 1,308 volunteers hold more than one assignment (one holds nine), and each
 * assignment collects a weekly report. A plain join would repeat a volunteer
 * once per report. So each level is aggregated back up to the volunteer before
 * anything is written, which is what makes "one row each" possible.
 *
 * Written as a stream: rows arrive from MySQL one at a time and are appended
 * to the worksheet, so neither the result set nor the workbook is ever held
 * fully in memory.
 */

/**
 * Weekly reports with impossible values, excluded from the metric columns.
 * Same rule as the dashboard, so the two always agree. The count of excluded
 * rows is itself exported, so nothing disappears silently.
 */
const PLAUSIBLE = `COALESCE(p.BOYS,0)+COALESCE(p.GIRLS,0) <= 1000
  AND COALESCE(p.MENS,0)   <= 1000
  AND COALESCE(p.WOMENS,0) <= 1000
  AND COALESCE(p.SESSION_HOURS,0)  <= 168
  AND COALESCE(p.NO_OF_SESSIONS,0) <= 168`;

const INT = '#,##0';
const DATE = 'yyyy-mm-dd';

/**
 * Column definitions, in sheet order.
 * `pii: true` columns are only included on explicit request.
 */
const COLUMNS = [
  { key: 'ID',                header: 'Volunteer ID',      width: 12, numFmt: INT },
  { key: 'IV_ID',             header: 'IV ID',             width: 16 },
  { key: 'NAME',              header: 'Name',              width: 26 },
  { key: 'GENDER',            header: 'Gender',            width: 10 },
  { key: 'AGE',               header: 'Age',               width: 7,  numFmt: INT },
  { key: 'OCCUPATION',        header: 'Occupation',        width: 14 },
  { key: 'CURRENT_EDUCATION', header: 'Current education', width: 22 },
  { key: 'GRADUATION',        header: 'Most recent graduation', width: 22 },
  { key: 'ORGANIZATION',      header: 'Organisation',      width: 30 },
  { key: 'LANGUAGES',         header: 'Languages',         width: 22 },

  { key: 'EMAIL',             header: 'Email',             width: 30, pii: true },
  { key: 'MOBILE',            header: 'Mobile',            width: 16, pii: true },

  { key: 'ASSIGNMENTS',       header: 'Assignments',       width: 12, numFmt: INT },
  { key: 'STATUSES',          header: 'Assignment statuses', width: 34 },
  { key: 'FIRST_START',       header: 'First start date',  width: 15, numFmt: DATE },
  { key: 'LAST_END',          header: 'Last end date',     width: 15, numFmt: DATE },
  { key: 'SCHOOLS',           header: 'Schools',           width: 10, numFmt: INT },
  { key: 'SUBJECTS',          header: 'Subjects',          width: 26 },

  { key: 'REPORTS',           header: 'Reports sent',      width: 13, numFmt: INT },
  { key: 'ANSWERED',          header: 'Reports answered',  width: 16, numFmt: INT },
  { key: 'RESPONSE_RATE',     header: 'Response rate',     width: 13, numFmt: '0.0%' },
  { key: 'VERIFIED',          header: 'Reports verified',  width: 16, numFmt: INT },
  { key: 'EXCLUDED',          header: 'Reports excluded (implausible)', width: 28, numFmt: INT },

  { key: 'BOYS',              header: 'Boys',              width: 10, numFmt: INT },
  { key: 'GIRLS',             header: 'Girls',             width: 10, numFmt: INT },
  { key: 'STUDENTS',          header: 'Students total',    width: 14, numFmt: INT },
  { key: 'ADULTS',            header: 'Adults',            width: 10, numFmt: INT },
  { key: 'SESSIONS',          header: 'Sessions',          width: 11, numFmt: INT },
  { key: 'HOURS',             header: 'Session hours',     width: 13, numFmt: INT },
  { key: 'EXPOSURE',          header: 'Exposure',          width: 13, numFmt: INT },

  { key: 'FIRST_WEEK',        header: 'First report week', width: 16, numFmt: DATE },
  { key: 'LAST_WEEK',         header: 'Last report week',  width: 16, numFmt: DATE },
];

/**
 * Row filters. These are WHERE clauses, not HAVING: the aggregation happens
 * inside the derived tables, so at this level `rep.answered` is an ordinary
 * column and HAVING cannot reference it without a GROUP BY.
 */
const SCOPES = {
  all: '',
  reporting: 'WHERE COALESCE(rep.answered, 0) > 0',
  'never-reported': 'WHERE COALESCE(rep.answered, 0) = 0',
};

/** Normalises request options so nothing unchecked reaches SQL. */
function normaliseOptions(params = {}) {
  return {
    includeContact: params.contact === 'include',
    scope: Object.prototype.hasOwnProperty.call(SCOPES, params.scope) ? params.scope : 'all',
  };
}

function buildSql(options) {
  return `
    SELECT
      v.ID,
      v.IV_ID,
      v.NAME,
      CASE v.GENDER WHEN 'F' THEN 'Female' WHEN 'M' THEN 'Male'
                    WHEN 'O' THEN 'Other'  ELSE NULLIF(v.GENDER, '') END AS GENDER,
      CASE WHEN v.DOB IS NOT NULL AND v.DOB > '1900-01-01'
           THEN TIMESTAMPDIFF(YEAR, v.DOB, CURDATE()) END AS AGE,
      occ.NAME                 AS OCCUPATION,
      NULLIF(v.CURRENT_EDUCATION, '')      AS CURRENT_EDUCATION,
      NULLIF(v.MOST_RECENT_GRADUATION, '') AS GRADUATION,
      NULLIF(v.ORGANIZATION, '')           AS ORGANIZATION,
      NULLIF(TRIM(CONCAT_WS(', ', NULLIF(v.LANGUAGE_1, ''), NULLIF(v.LANGUAGE_2, ''),
                                  NULLIF(v.LANGUAGE_3, ''))), '') AS LANGUAGES,
      ${options.includeContact
        ? "NULLIF(TRIM(v.EMAIL), '') AS EMAIL, NULLIF(TRIM(v.MOBILE), '') AS MOBILE,"
        : ''}
      COALESCE(asg.assignments, 0) AS ASSIGNMENTS,
      asg.statuses                 AS STATUSES,
      asg.first_start              AS FIRST_START,
      asg.last_end                 AS LAST_END,
      COALESCE(asg.schools, 0)     AS SCHOOLS,
      asg.subjects                 AS SUBJECTS,

      COALESCE(rep.reports, 0)  AS REPORTS,
      COALESCE(rep.answered, 0) AS ANSWERED,
      CASE WHEN COALESCE(rep.reports, 0) > 0
           THEN rep.answered / rep.reports END AS RESPONSE_RATE,
      COALESCE(rep.verified, 0) AS VERIFIED,
      COALESCE(rep.excluded, 0) AS EXCLUDED,

      COALESCE(rep.boys, 0)     AS BOYS,
      COALESCE(rep.girls, 0)    AS GIRLS,
      COALESCE(rep.boys, 0) + COALESCE(rep.girls, 0) AS STUDENTS,
      COALESCE(rep.adults, 0)   AS ADULTS,
      COALESCE(rep.sessions, 0) AS SESSIONS,
      COALESCE(rep.hours, 0)    AS HOURS,
      COALESCE(rep.exposure, 0) AS EXPOSURE,
      rep.first_week            AS FIRST_WEEK,
      rep.last_week             AS LAST_WEEK
    FROM MST_VOLUNTEER v
    LEFT JOIN MST_VOLUNTEER_OCCUPATION_TYPES occ ON occ.ID = v.OCCUPATION_ID

    -- One row per volunteer: assignments collapsed.
    LEFT JOIN (
      SELECT a.VOLUNTEER_ID AS vid,
             COUNT(*) AS assignments,
             GROUP_CONCAT(DISTINCT st.NAME ORDER BY st.ORDER_NO SEPARATOR ', ') AS statuses,
             MIN(a.START_DATE) AS first_start,
             MAX(a.END_DATE)   AS last_end,
             COUNT(DISTINCT a.SCHOOL_ID) AS schools,
             GROUP_CONCAT(DISTINCT sub.NAME ORDER BY sub.NAME SEPARATOR ', ') AS subjects
        FROM TXN_VOLUNTEER_ASSIGNMENT a
        LEFT JOIN MST_VOLUNTEER_ASSIGNMENT_STATUS st ON st.ID  = a.STATUS_ID
        LEFT JOIN MST_SUBJECT                     sub ON sub.ID = a.SUBJECT_ID
       GROUP BY a.VOLUNTEER_ID
    ) asg ON asg.vid = v.ID

    -- One row per volunteer: weekly reports collapsed, reached through the
    -- assignment because periodic data holds no VOLUNTEER_ID.
    LEFT JOIN (
      SELECT a.VOLUNTEER_ID AS vid,
             COUNT(*) AS reports,
             SUM(p.RESPONSE_STATUS = 1 AND ${PLAUSIBLE}) AS answered,
             SUM(p.VERIFICATION_STATUS = 1 AND ${PLAUSIBLE}) AS verified,
             SUM(NOT (${PLAUSIBLE})) AS excluded,
             SUM(CASE WHEN p.RESPONSE_STATUS = 1 AND ${PLAUSIBLE}
                      THEN COALESCE(p.BOYS, 0) ELSE 0 END) AS boys,
             SUM(CASE WHEN p.RESPONSE_STATUS = 1 AND ${PLAUSIBLE}
                      THEN COALESCE(p.GIRLS, 0) ELSE 0 END) AS girls,
             SUM(CASE WHEN p.RESPONSE_STATUS = 1 AND ${PLAUSIBLE}
                      THEN COALESCE(p.MENS, 0) + COALESCE(p.WOMENS, 0) ELSE 0 END) AS adults,
             SUM(CASE WHEN p.RESPONSE_STATUS = 1 AND ${PLAUSIBLE}
                      THEN COALESCE(p.NO_OF_SESSIONS, 0) ELSE 0 END) AS sessions,
             SUM(CASE WHEN p.RESPONSE_STATUS = 1 AND ${PLAUSIBLE}
                      THEN COALESCE(p.SESSION_HOURS, 0) ELSE 0 END) AS hours,
             -- Not rounded per volunteer: rounding each row would drift from
             -- the dashboard total once 34,000 rows are summed.
             SUM(CASE WHEN p.RESPONSE_STATUS = 1 AND ${PLAUSIBLE}
                      THEN COALESCE(p.EXPOSURE, 0) ELSE 0 END) AS exposure,
             MIN(p.WEEK_END_DATE) AS first_week,
             MAX(p.WEEK_END_DATE) AS last_week
        FROM TXN_VOLUNTEER_PERIODIC_DATA p
        JOIN TXN_VOLUNTEER_ASSIGNMENT a ON a.ID = p.VOLUNTEER_ASSIGNMENT_ID
       GROUP BY a.VOLUNTEER_ID
    ) rep ON rep.vid = v.ID
    ${SCOPES[options.scope]}
    ORDER BY v.ID`;
}

const activeColumns = (options) =>
  COLUMNS.filter((c) => !c.pii || options.includeContact);

/**
 * Prepares a value for the worksheet.
 *
 * The driver returns DECIMAL and SUM()/BIGINT results as strings. Written
 * straight through, Excel stores them as text: the number format is ignored,
 * the column will not total, and sorting is alphabetical. So anything destined
 * for a numeric column is converted here.
 */
/**
 * Turns a stored date string into the Date that Excel will render as that
 * same calendar day.
 *
 * The driver hands us plain text such as "2025-03-23". Building a Date from
 * local components would be written out via UTC and could land a day earlier,
 * so the parts are placed directly at UTC midnight.
 */
function excelDate(raw) {
  const match = String(raw).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const [, y, m, d] = match;
  return new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
}

function cellValue(raw, column) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (column.numFmt === DATE) return excelDate(raw);
  if (!column.numFmt) return raw;
  const n = Number(raw);
  return Number.isFinite(n) ? n : raw;
}

function suggestedFilename(options) {
  const stamp = new Date().toISOString().slice(0, 10);
  const parts = ['volunteers', stamp];
  if (options.scope !== 'all') parts.push(options.scope);
  if (options.includeContact) parts.push('with-contact');
  return `${parts.join('-')}.xlsx`;
}

/**
 * Streams the workbook into `res`.
 * Caller is responsible for setting response headers first.
 */
async function streamWorkbook(res, params = {}, context = {}) {
  const options = normaliseOptions(params);
  const columns = activeColumns(options);

  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: res,
    useStyles: true,
    useSharedStrings: false, // lower memory for a long single-pass write
  });
  workbook.creator = 'Agastya Warehouse';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Volunteers', {
    views: [{ state: 'frozen', ySplit: 1 }], // header stays visible while scrolling
  });
  // Number formats must be declared with the column. On a streaming writer,
  // assigning getColumn(n).numFmt afterwards is lost when rows are committed.
  sheet.columns = columns.map((c) => ({
    key: c.key,
    header: c.header,
    width: c.width,
    style: c.numFmt ? { numFmt: c.numFmt } : undefined,
  }));

  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F1729' } };
  header.alignment = { vertical: 'middle' };
  header.height = 22;
  header.commit();

  const connection = await pool.getConnection();
  let rowCount = 0;

  try {
    const stream = connection.connection.query(buildSql(options)).stream();

    await new Promise((resolve, reject) => {
      stream.on('data', (row) => {
        const values = {};
        for (const c of columns) {
          values[c.key] = cellValue(row[c.key], c);
        }
        sheet.addRow(values).commit();
        rowCount += 1;
      });
      stream.on('error', reject);
      stream.on('end', resolve);
    });

    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: columns.length },
    };
    sheet.commit();

    // A short provenance sheet, so a spreadsheet passed around still explains
    // where the numbers came from and what was left out.
    const notes = workbook.addWorksheet('About');
    notes.columns = [{ width: 26 }, { width: 86 }];
    const note = (label, text) => notes.addRow([label, text]).commit();
    note('Export', 'One row per volunteer');
    note('Generated', new Date().toISOString());
    note('Generated by', context.user ? `${context.user.name} (ID ${context.user.id})` : 'unknown');
    note('Source tables', 'MST_VOLUNTEER, TXN_VOLUNTEER_ASSIGNMENT, TXN_VOLUNTEER_PERIODIC_DATA');
    note('Volunteers', String(rowCount));
    note('Scope', options.scope);
    note('Contact details', options.includeContact
      ? 'Included (email and mobile) - personal data, handle accordingly'
      : 'Excluded - request explicitly if required');
    note('Exposure formula', '(BOYS + GIRLS) x (SESSION_HOURS / 2), summed from the stored column');
    note('Excluded reports', 'Weekly reports with impossible values are left out of the metric '
      + 'columns and counted in "Reports excluded (implausible)". Rule: students <= 1000, '
      + 'men <= 1000, women <= 1000, session hours <= 168, sessions <= 168.');
    note('Multiple assignments', '1,308 volunteers hold more than one assignment. Their statuses '
      + 'and subjects are listed comma separated, and all metrics are summed across assignments.');
    note('Database', 'Read only. This export performs SELECT queries only.');
    notes.getColumn(1).font = { bold: true };
    notes.getColumn(2).alignment = { wrapText: true, vertical: 'top' };
    notes.commit();

    await workbook.commit();
    return { rowCount, options, columns: columns.length };
  } finally {
    connection.release();
  }
}

/** Row count for the chosen scope, so the UI can show what will be downloaded. */
async function previewCount(params = {}) {
  const options = normaliseOptions(params);
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS n FROM (${buildSql(options)}) counted`
  );
  return {
    rows: Number(rows[0].n),
    columns: activeColumns(options).length,
    scope: options.scope,
    includeContact: options.includeContact,
    filename: suggestedFilename(options),
  };
}

module.exports = {
  streamWorkbook, previewCount, suggestedFilename, normaliseOptions,
  COLUMNS, SCOPES,
};
