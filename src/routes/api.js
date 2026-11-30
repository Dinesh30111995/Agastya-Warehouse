const express = require('express');
const audit = require('../services/audit');
const auditLog = require('../services/auditLog');
const auditRecords = require('../services/auditRecords');
const vms = require('../services/vms');
const users = require('../services/users');
const volunteerExport = require('../services/volunteerExport');
const volunteerTrend = require('../services/volunteerTrend');

/**
 * Application data API. Every route here sits behind requireAuth, which is
 * applied where this router is mounted.
 */
const router = express.Router();

/** Wraps a handler so a rejected promise becomes a 500 instead of a crash. */
const handle = (name, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (e) {
    console.error(`[api] ${name} failed:`, e.message);
    res.status(500).json({ error: e.message });
  }
};

/**
 * Paginated user listing.
 * Query: page, pageSize, sort, dir, q, status, roleId
 */
router.get('/users', handle('users', async (req, res) => {
  res.json(await users.listUsers(req.query));
}));

/**
 * The user listing as CSV, honouring the same filters and sort as the table
 * but without pagination.
 *
 * Streamed, so the response starts before the query finishes and no result
 * set is buffered. Because the body is written progressively, headers must be
 * correct before the first row and a mid-stream failure can only be logged.
 * Query: q, status, roleId, sort, dir
 */
router.get('/users.csv', async (req, res) => {
  const filename = users.csvFilename(users.normaliseQuery(req.query));

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');

  try {
    const result = await users.streamCsv(res, req.query);
    // Bulk export of personal data (names, emails) is worth a server trace.
    console.log(`[export] users.csv: ${result.rowCount} rows, `
      + `status=${result.query.status}, roleId=${result.query.roleId}, `
      + `q=${JSON.stringify(result.query.search)}, by user ${req.user && req.user.id}`);
    res.end();
  } catch (e) {
    console.error('[export] users.csv failed:', e.message);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Could not generate the export.' });
    } else {
      res.destroy(); // truncated file beats a corrupt one
    }
  }
});

/** Facets for the filter controls and the summary cards. */
router.get('/users/facets', handle('users/facets', async (req, res) => {
  const [roles, summary] = await Promise.all([users.listRoles(), users.getSummary()]);
  res.json({ roles, summary });
}));

// Every table in the schema with its audit table and history count.
router.get('/audit-overview', handle('audit-overview', async (req, res) => {
  res.json(await audit.getOverview());
}));

// Action names for one audit table, separate because deriving them scans the
// whole table and is slow on the large ones.
router.get('/audit-actions', handle('audit-actions', async (req, res) => {
  const requested = String(req.query.table || '');
  if (!requested) return res.status(400).json({ error: 'table query parameter is required' });
  try {
    const table = await audit.assertAuditTable(requested);
    res.json(await audit.getActions(table));
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
}));

/**
 * Entries from one structured audit table, newest first, with the field-level
 * diff already flattened for rendering.
 * Query: table, type, action, q, page, pageSize
 */
router.get('/audit-log', handle('audit-log', async (req, res) => {
  try {
    res.json(await auditLog.listEntries(req.query));
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
}));

/** Every place audit records can be read from, in both formats. */
router.get('/audit-sources', handle('audit-sources', async (req, res) => {
  res.json(await auditRecords.listSources());
}));

/**
 * Audit records in one common shape, whichever format recorded them, so the
 * snapshot tables and the structured tables can be listed in a single table.
 * Query: source, action, type, recordId, q, page, pageSize
 */
router.get('/audit-records', handle('audit-records', async (req, res) => {
  try {
    res.json(await auditRecords.listRecords(req.query));
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
}));

// Aggregated volunteer (VMS) figures.
router.get('/volunteer-dashboard', handle('volunteer-dashboard', async (req, res) => {
  res.json(await vms.getVolunteerDashboard());
}));

/**
 * Every organisation volunteers come from, paginated.
 * Query: page, pageSize, q, sort, dir
 */
router.get('/volunteer-organisations', handle('volunteer-organisations', async (req, res) => {
  res.json(await vms.listOrganisations(req.query));
}));

// Time series for the activity chart. Query: range, metric
router.get('/volunteer-trend', handle('volunteer-trend', async (req, res) => {
  res.json(await volunteerTrend.getTrend(req.query));
}));

// What a download would contain, without generating it.
router.get('/volunteer-export/preview', handle('volunteer-export/preview', async (req, res) => {
  res.json(await volunteerExport.previewCount(req.query));
}));

/**
 * One-row-per-volunteer spreadsheet.
 *
 * Streamed, so a 34,000 row workbook never sits in memory. Because the
 * response body is written progressively, headers must be correct before the
 * first row and a mid-stream failure can only be logged, not turned into an
 * error page.
 */
router.get('/volunteer-export.xlsx', async (req, res) => {
  const options = volunteerExport.normaliseOptions(req.query);
  const filename = volunteerExport.suggestedFilename(options);

  res.setHeader('Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');

  try {
    const result = await volunteerExport.streamWorkbook(res, req.query, { user: req.user });
    // Exports of personal data are worth a server-side trace.
    console.log(`[export] volunteers: ${result.rowCount} rows, ${result.columns} columns, `
      + `scope=${result.options.scope}, contact=${result.options.includeContact}, `
      + `by user ${req.user && req.user.id}`);
  } catch (e) {
    console.error('[export] volunteer export failed:', e.message);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Could not generate the export.' });
    } else {
      res.destroy(); // truncated file beats a corrupt one
    }
  }
});

module.exports = router;
