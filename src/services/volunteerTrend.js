const { pool } = require('../db');

/**
 * Volunteer activity over time, for the trend chart.
 *
 * Two properties of the data drive the design:
 *
 * 1. Reporting is weekly. TXN_VOLUNTEER_PERIODIC_DATA holds one row per
 *    assignment per week, so the finest useful bucket is a week, not a day.
 *    148 distinct week endings exist between 2022-05-08 and 2025-03-23.
 *
 * 2. The data is historical. The newest week is well in the past, so windows
 *    measured from "today" would all come back empty. Every range is therefore
 *    anchored to the latest week present in the data, and the anchor is
 *    returned so the UI can say what the window is relative to.
 */

/** Same exclusion as the dashboard and the export, so all three agree. */
const PLAUSIBLE = `
  COALESCE(BOYS, 0) + COALESCE(GIRLS, 0) <= 1000
  AND COALESCE(MENS, 0) <= 1000
  AND COALESCE(WOMENS, 0) <= 1000
  AND COALESCE(SESSION_HOURS, 0) <= 168
  AND COALESCE(NO_OF_SESSIONS, 0) <= 168`;

/**
 * Selectable windows. `months: null` means everything.
 * Weekly buckets stay readable up to a year; beyond that they are monthly.
 */
const RANGES = [
  { key: '4w',  label: '4 weeks',   months: null, weeks: 4,  granularity: 'week' },
  { key: '3m',  label: '3 months',  months: 3,    granularity: 'week' },
  { key: '6m',  label: '6 months',  months: 6,    granularity: 'week' },
  { key: '12m', label: '12 months', months: 12,   granularity: 'week' },
  { key: '2y',  label: '2 years',   months: 24,   granularity: 'month' },
  { key: 'all', label: 'All time',  months: null, granularity: 'month' },
];

/** Metrics the chart can plot. All are returned per bucket. */
const METRICS = [
  { key: 'reports',  label: 'Reports sent' },
  { key: 'answered', label: 'Reports answered' },
  { key: 'students', label: 'Students reached' },
  { key: 'sessions', label: 'Sessions' },
  { key: 'hours',    label: 'Session hours' },
  { key: 'exposure', label: 'Exposure' },
];

const DEFAULT_RANGE = '12m';
const DEFAULT_METRIC = 'students';

const findRange = (key) => RANGES.find((r) => r.key === key) || RANGES.find((r) => r.key === DEFAULT_RANGE);

/** SQL fragment limiting rows to a range, measured back from the anchor week. */
function windowClause(range) {
  if (range.key === 'all') return '';
  if (range.weeks) {
    return `AND WEEK_END_DATE > DATE_SUB(?, INTERVAL ${range.weeks * 7 - 1} DAY)`;
  }
  return `AND WEEK_END_DATE > DATE_SUB(?, INTERVAL ${range.months} MONTH)`;
}

const windowParams = (range, anchor) => (range.key === 'all' ? [] : [anchor]);

/** Measures that make up a bucket, shared by the series and the range totals. */
const MEASURES = `
  COUNT(*) AS reports,
  SUM(RESPONSE_STATUS = 1) AS answered,
  SUM(CASE WHEN RESPONSE_STATUS = 1 THEN COALESCE(BOYS, 0) + COALESCE(GIRLS, 0) ELSE 0 END) AS students,
  SUM(CASE WHEN RESPONSE_STATUS = 1 THEN COALESCE(NO_OF_SESSIONS, 0) ELSE 0 END) AS sessions,
  SUM(CASE WHEN RESPONSE_STATUS = 1 THEN COALESCE(SESSION_HOURS, 0) ELSE 0 END) AS hours,
  ROUND(SUM(CASE WHEN RESPONSE_STATUS = 1 THEN COALESCE(EXPOSURE, 0) ELSE 0 END)) AS exposure,
  COUNT(DISTINCT VOLUNTEER_ASSIGNMENT_ID) AS assignments`;

const numeric = (row) => {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = v === null ? null : (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v);
  }
  return out;
};

async function getAnchor() {
  const [[row]] = await pool.query(
    `SELECT DATE_FORMAT(MAX(WEEK_END_DATE), '%Y-%m-%d') AS anchor,
            DATE_FORMAT(MIN(WEEK_END_DATE), '%Y-%m-%d') AS earliest
       FROM TXN_VOLUNTEER_PERIODIC_DATA`
  );
  return row;
}

/** Totals per window, for the range selector row. */
async function getRangeTotals(anchor) {
  const results = await Promise.all(RANGES.map(async (range) => {
    const [[row]] = await pool.query(
      `SELECT ${MEASURES}
         FROM TXN_VOLUNTEER_PERIODIC_DATA
        WHERE ${PLAUSIBLE} ${windowClause(range)}`,
      windowParams(range, anchor)
    );
    return { key: range.key, label: range.label, granularity: range.granularity, ...numeric(row) };
  }));
  return results;
}

async function getTrend(params = {}) {
  const range = findRange(params.range);
  const metric = METRICS.some((m) => m.key === params.metric) ? params.metric : DEFAULT_METRIC;

  const { anchor, earliest } = await getAnchor();
  if (!anchor) {
    return { anchor: null, points: [], ranges: [], metrics: METRICS, metric, range: range.key };
  }

  // Weekly buckets use the week ending date itself; monthly buckets group it.
  const bucket = range.granularity === 'week'
    ? "DATE_FORMAT(WEEK_END_DATE, '%Y-%m-%d')"
    : "DATE_FORMAT(WEEK_END_DATE, '%Y-%m-01')";

  const [rows] = await pool.query(
    `SELECT ${bucket} AS bucket, ${MEASURES}
       FROM TXN_VOLUNTEER_PERIODIC_DATA
      WHERE ${PLAUSIBLE} ${windowClause(range)}
      GROUP BY bucket
      ORDER BY bucket`,
    windowParams(range, anchor)
  );

  const points = rows.map((r) => {
    const n = numeric(r);
    return { date: n.bucket, ...n, bucket: undefined };
  });

  const values = points.map((p) => Number(p[metric] || 0));
  const total = values.reduce((a, b) => a + b, 0);
  const peakIndex = values.length ? values.indexOf(Math.max(...values)) : -1;

  const [rangeTotals] = await Promise.all([getRangeTotals(anchor)]);

  return {
    anchor,
    earliest,
    range: range.key,
    granularity: range.granularity,
    metric,
    metrics: METRICS,
    ranges: rangeTotals,
    points,
    summary: {
      total,
      buckets: points.length,
      average: points.length ? total / points.length : 0,
      peak: peakIndex >= 0 ? values[peakIndex] : 0,
      peakDate: peakIndex >= 0 ? points[peakIndex].date : null,
    },
  };
}

module.exports = { getTrend, RANGES, METRICS };
