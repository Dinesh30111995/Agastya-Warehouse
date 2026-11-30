const { pool, DB_NAME } = require('../db');
const auditLog = require('./auditLog');

/**
 * Audit coverage across BOTH systems this schema uses.
 *
 *   1. Snapshot tables  `*_AUDIT`, one per audited table, full row copies,
 *                       no action column — the action is derived here.
 *   2. Activity log     one central table, explicit action, JSON field diff.
 *                       Detected and queried in auditLog.js.
 *
 * The two are reported together, merged on the table they audit, because that
 * is the only key they share. A table can be covered by one, both or neither,
 * and the per-row `coverage` array says which.
 */

// A table is an audit table if it carries these two columns. This is the only
// test used to decide what counts as an audit table: it is a property of the
// table itself, so nothing is included or excluded based on its name.
const AUDIT_KEY = 'AUDIT_ID';
const AUDIT_TS = 'AUDIT_ON';
// Needed to order snapshots of the same record when deriving action names.
const ROW_ID = 'ID';

const AUDIT_SUFFIX = '_AUDIT';

/** Reads tables, the columns we need, and audit -> base foreign keys. */
async function readSchema() {
  const [tables] = await pool.query(
    `SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ?
      ORDER BY TABLE_NAME`,
    [DB_NAME]
  );

  const [cols] = await pool.query(
    `SELECT TABLE_NAME, COLUMN_NAME
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ?
        AND COLUMN_NAME IN (?, ?, ?, 'IS_DELETED')`,
    [DB_NAME, AUDIT_KEY, AUDIT_TS, ROW_ID]
  );

  const columnsByTable = new Map();
  for (const { TABLE_NAME, COLUMN_NAME } of cols) {
    if (!columnsByTable.has(TABLE_NAME)) columnsByTable.set(TABLE_NAME, new Set());
    columnsByTable.get(TABLE_NAME).add(COLUMN_NAME.toUpperCase());
  }

  const [fks] = await pool.query(
    `SELECT TABLE_NAME, REFERENCED_TABLE_NAME
       FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = ?
        AND REFERENCED_TABLE_NAME IS NOT NULL
        AND COLUMN_NAME = ?`,
    [DB_NAME, ROW_ID]
  );

  const fkBase = new Map();
  for (const { TABLE_NAME, REFERENCED_TABLE_NAME } of fks) {
    fkBase.set(TABLE_NAME, REFERENCED_TABLE_NAME);
  }

  return { tables, columnsByTable, fkBase };
}

/** True when the table itself carries the audit columns. */
function isAuditTable(columns) {
  return !!columns && columns.has(AUDIT_KEY) && columns.has(AUDIT_TS);
}

/** Action names can only be derived if snapshots can be grouped per record. */
function canDeriveActions(columns) {
  return isAuditTable(columns) && columns.has(ROW_ID);
}

/**
 * Finds which table an audit table stores history for. This is presentation
 * only: an audit table is listed and counted whether or not this succeeds.
 */
function linkToBase(auditTable, tableIndex, auditNames, fkBase) {
  const lookup = (name) => {
    const found = name ? tableIndex.get(name.toUpperCase()) : null;
    return found && !auditNames.has(found) ? found : null;
  };

  const fk = lookup(fkBase.get(auditTable));
  if (fk) return { base: fk, evidence: 'foreign key' };

  // Strip _AUDIT and anything after it: MST_USER_AUDIT and
  // RPT_PORTAL_OVERVIEW_AUDIT_SNAP1 both reduce to their base name.
  const cut = auditTable.toUpperCase().lastIndexOf(AUDIT_SUFFIX);
  if (cut === -1) return { base: null, evidence: null };
  const stem = auditTable.slice(0, cut);

  const exact = lookup(stem);
  if (exact) return { base: exact, evidence: 'name' };

  const variants = [`${stem}S`, `${stem}ES`];
  if (/Y$/i.test(stem)) variants.push(stem.replace(/Y$/i, 'IES'));
  if (/S$/i.test(stem)) variants.push(stem.slice(0, -1));
  const matched = [...new Set(variants.map(lookup).filter(Boolean))];
  if (matched.length === 1) return { base: matched[0], evidence: 'name variant' };

  return { base: null, evidence: null };
}

/** Exact row count and audit window for each audit table, in small batches. */
async function countAuditTables(auditTables) {
  const counts = new Map();
  const BATCH = 4;
  for (let i = 0; i < auditTables.length; i += BATCH) {
    const results = await Promise.all(
      auditTables.slice(i, i + BATCH).map(async (t) => {
        try {
          const [[row]] = await pool.query(
            `SELECT COUNT(*) AS n, MIN(\`${AUDIT_TS}\`) AS first_on, MAX(\`${AUDIT_TS}\`) AS last_on
               FROM \`${t}\``
          );
          return [t, row];
        } catch (e) {
          return [t, { n: null, first_on: null, last_on: null, error: e.message }];
        }
      })
    );
    for (const [k, v] of results) counts.set(k, v);
  }
  return counts;
}

/** Every table in the schema, its audit table, and its history count. */
async function getOverview() {
  const { tables, columnsByTable, fkBase } = await readSchema();

  const tableIndex = new Map(tables.map((t) => [t.TABLE_NAME.toUpperCase(), t.TABLE_NAME]));
  const auditNames = new Set(
    tables.filter((t) => isAuditTable(columnsByTable.get(t.TABLE_NAME))).map((t) => t.TABLE_NAME)
  );

  // Both systems are read in parallel: they share no tables and neither
  // depends on the other's result.
  const [counts, logCoverage] = await Promise.all([
    countAuditTables([...auditNames]),
    auditLog.getCoverage(tableIndex),
  ]);

  // Activity-log types grouped by the table they resolve to, so a table row
  // can pick up its log coverage in one lookup.
  const logByBase = new Map();
  for (const type of logCoverage.types) {
    if (!type.auditsTable) continue;
    if (!logByBase.has(type.auditsTable)) logByBase.set(type.auditsTable, []);
    logByBase.get(type.auditsTable).push(type);
  }
  const logTableNames = new Set(logCoverage.logTables);

  // Link audit tables to the table they audit, then invert for base lookups.
  const links = new Map();
  const auditByBase = new Map();
  for (const auditTable of auditNames) {
    const link = linkToBase(auditTable, tableIndex, auditNames, fkBase);
    links.set(auditTable, link);
    // If two audit tables claim one base table, keep the one with more history.
    if (link.base) {
      const held = auditByBase.get(link.base);
      const mine = Number(counts.get(auditTable)?.n ?? 0);
      if (!held || mine > Number(counts.get(held)?.n ?? 0)) auditByBase.set(link.base, auditTable);
    }
  }

  const rows = tables.map((t) => {
    const name = t.TABLE_NAME;
    const columns = columnsByTable.get(name);
    const audit = auditNames.has(name);

    // An audit table reports its own history; a plain table reports its audit table's.
    const source = audit ? name : auditByBase.get(name) || null;
    const stats = source ? counts.get(source) : null;
    const link = audit ? links.get(name) : null;

    // Other audit tables that also map to this base table (e.g. snapshot copies).
    const alsoAudited = audit
      ? []
      : [...auditNames].filter((a) => links.get(a)?.base === name && a !== source);

    // Activity-log coverage for this table, from the second system.
    const logTypes = logByBase.get(name) || [];
    const logEntries = logTypes.reduce((s, r) => s + (r.entries || 0), 0);
    const logLastOn = logTypes.reduce(
      (latest, r) => (r.lastOn && (!latest || r.lastOn > latest) ? r.lastOn : latest), null
    );

    const auditCount = stats ? (stats.n === null ? null : Number(stats.n)) : 0;
    const lastAuditOn = stats?.last_on ?? null;

    /**
     * One entry per system that records history for this table. This is the
     * merged view: the UI reads `coverage` and does not need to know which
     * system a row came from.
     */
    const coverage = [];
    if (source) {
      coverage.push({
        style: 'snapshot',
        source,
        records: auditCount,
        firstOn: stats?.first_on ?? null,
        lastOn: lastAuditOn,
        // Snapshot actions need a full scan, so they load on demand.
        actionsReadable: canDeriveActions(columnsByTable.get(source)),
        actions: null,
        evidence: audit ? link.evidence : 'audit columns',
      });
    }
    for (const type of logTypes) {
      coverage.push({
        style: 'log',
        source: type.logTable,
        auditableType: type.auditableType,
        records: type.entries,
        distinctRecords: type.records,
        actors: type.actors,
        firstOn: type.firstOn,
        lastOn: type.lastOn,
        // Actions are a column here, so they ship with the overview.
        actionsReadable: true,
        actions: type.actions,
        evidence: type.linkEvidence,
      });
    }

    return {
      table: name,
      type: t.TABLE_TYPE === 'VIEW' ? 'VIEW' : 'TABLE',
      approxRows: t.TABLE_ROWS === null ? null : Number(t.TABLE_ROWS),

      isAuditTable: audit,
      // True for the activity log table itself, so the UI can label it rather
      // than showing it as a table that happens to have no audit history.
      isActivityLog: logTableNames.has(name),

      // For an audit table: the table it stores history for, if identifiable.
      auditsTable: audit ? link.base : null,
      linkEvidence: audit ? link.evidence : null,

      // For a plain table: where its history lives.
      auditTable: source,
      otherAuditTables: alsoAudited,

      auditCount,
      firstAuditOn: stats?.first_on ?? null,
      lastAuditOn,
      actionsReadable: source ? canDeriveActions(columnsByTable.get(source)) : false,
      error: stats?.error ?? null,

      // The merged view.
      coverage,
      logTypes,
      logEntries,
      // Combined across both systems, for sorting and for the "last activity"
      // column. String comparison is safe: both are 'YYYY-MM-DD HH:MM:SS'.
      historyRecords: (auditCount || 0) + logEntries,
      lastHistoryOn: [lastAuditOn, logLastOn].filter(Boolean).sort().pop() || null,
    };
  });

  const auditRows = rows.filter((r) => r.isAuditTable);
  // Tables covered by the activity log, excluding the log table itself.
  const loggedRows = rows.filter((r) => !r.isActivityLog && r.logEntries > 0);
  const snapshotCovered = rows.filter((r) => !r.isAuditTable && r.auditCount > 0);

  const auditRecords = auditRows.reduce((s, r) => s + (r.auditCount || 0), 0);

  return {
    database: DB_NAME,
    detectedBy: `tables carrying ${AUDIT_KEY} and ${AUDIT_TS} columns`,

    /** What each system is and how it was found, for the page to explain. */
    systems: {
      snapshot: {
        label: 'Snapshot audit tables',
        detectedBy: `tables carrying ${AUDIT_KEY} and ${AUDIT_TS}`,
        tables: auditRows.length,
        records: auditRecords,
        coveredTables: snapshotCovered.length,
        actionsDerived: true,
      },
      log: {
        label: 'Activity log',
        detectedBy: `tables carrying ${auditLog.REQUIRED.join(', ')}`,
        tables: logCoverage.totals.logTables,
        tableNames: logCoverage.logTables,
        records: logCoverage.totals.entries,
        types: logCoverage.totals.types,
        coveredTables: loggedRows.length,
        actionsDerived: false,
      },
    },

    totals: {
      allTables: rows.length,
      tables: rows.filter((r) => r.type === 'TABLE' && !r.isAuditTable).length,
      views: rows.filter((r) => r.type === 'VIEW').length,

      auditTables: auditRows.length,
      auditTablesWithHistory: auditRows.filter((r) => r.auditCount > 0).length,
      auditTablesEmpty: auditRows.filter((r) => r.auditCount === 0).length,
      auditRecords,
      auditedTables: snapshotCovered.length,
      unlinkedAuditTables: auditRows.filter((r) => !r.auditsTable).length,

      // Activity log.
      logTables: logCoverage.totals.logTables,
      logEntries: logCoverage.totals.entries,
      logTypes: logCoverage.totals.types,
      loggedTables: loggedRows.length,
      unresolvedLogTypes: logCoverage.totals.unresolved,

      // Combined across both systems.
      historyRecords: auditRecords + logCoverage.totals.entries,
      coveredTables: rows.filter(
        (r) => !r.isAuditTable && !r.isActivityLog && (r.auditCount > 0 || r.logEntries > 0)
      ).length,
      coveredByBoth: rows.filter(
        (r) => !r.isAuditTable && r.auditCount > 0 && r.logEntries > 0
      ).length,
    },

    /**
     * Types in the activity log that could not be matched to a table. Listed
     * here rather than invented as table rows, because an AUDITABLE_TYPE is a
     * display label and may legitimately describe something that is not one
     * table. Surfaced so coverage is never silently dropped.
     */
    unresolvedLogTypes: logCoverage.types
      .filter((r) => !r.auditsTable)
      .map((r) => ({
        logTable: r.logTable,
        auditableType: r.auditableType,
        entries: r.entries,
        records: r.records,
        firstOn: r.firstOn,
        lastOn: r.lastOn,
        actions: r.actions,
      })),

    rows,
  };
}

// Deriving actions scans the whole audit table, so cache the result.
const actionCache = new Map();
const ACTION_TTL_MS = 5 * 60 * 1000;

/**
 * Derives action names from consecutive snapshots of the same record.
 *
 * These tables store row snapshots with no action column and no triggers,
 * so the action is inferred:
 *   CREATE  - first snapshot that exists for a record
 *   DELETE  - IS_DELETED flips 0 -> 1
 *   RESTORE - IS_DELETED flips 1 -> 0
 *   UPDATE  - any other snapshot
 */
async function getActions(auditTable) {
  const cached = actionCache.get(auditTable);
  if (cached && Date.now() - cached.at < ACTION_TTL_MS) return cached.value;

  const { columnsByTable } = await readSchema();
  const columns = columnsByTable.get(auditTable);
  if (!canDeriveActions(columns)) {
    const err = new Error(
      `${auditTable} has no ${ROW_ID} column, so its snapshots cannot be grouped per record.`
    );
    err.status = 422;
    throw err;
  }

  const hasIsDeleted = columns.has('IS_DELETED');
  const classify = hasIsDeleted
    ? `CASE
         WHEN LAG(\`${AUDIT_KEY}\`) OVER w IS NULL THEN 'CREATE'
         WHEN COALESCE(IS_DELETED, 0) = 1 AND COALESCE(LAG(IS_DELETED) OVER w, 0) = 0 THEN 'DELETE'
         WHEN COALESCE(IS_DELETED, 0) = 0 AND COALESCE(LAG(IS_DELETED) OVER w, 0) = 1 THEN 'RESTORE'
         ELSE 'UPDATE'
       END`
    : `CASE WHEN LAG(\`${AUDIT_KEY}\`) OVER w IS NULL THEN 'CREATE' ELSE 'UPDATE' END`;

  const sql = `
    SELECT /*+ MAX_EXECUTION_TIME(120000) */
           action, COUNT(*) AS n, MIN(ts) AS first_on, MAX(ts) AS last_on
      FROM (
        SELECT \`${AUDIT_TS}\` AS ts, ${classify} AS action
          FROM \`${auditTable}\`
        WINDOW w AS (PARTITION BY \`${ROW_ID}\` ORDER BY \`${AUDIT_KEY}\`)
      ) t
     GROUP BY action
     ORDER BY n DESC`;

  const started = Date.now();
  const [rows] = await pool.query(sql);

  const value = {
    auditTable,
    derived: true,
    basis: hasIsDeleted
      ? 'snapshot sequence per record, with IS_DELETED transitions'
      : 'snapshot sequence per record (no IS_DELETED column, so no DELETE/RESTORE)',
    tookMs: Date.now() - started,
    actions: rows.map((r) => ({
      action: r.action,
      count: Number(r.n),
      firstOn: r.first_on,
      lastOn: r.last_on,
    })),
  };

  actionCache.set(auditTable, { at: Date.now(), value });
  return value;
}

/**
 * Accepts a table only if it exists and actually carries the audit columns.
 * Validated against the schema, so the name is never trusted as an identifier.
 */
async function assertAuditTable(name) {
  const [[row]] = await pool.query(
    `SELECT t.TABLE_NAME
       FROM information_schema.TABLES t
      WHERE t.TABLE_SCHEMA = ? AND t.TABLE_NAME = ? AND t.TABLE_TYPE = 'BASE TABLE'
        AND (SELECT COUNT(*) FROM information_schema.COLUMNS c
              WHERE c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME
                AND c.COLUMN_NAME IN (?, ?)) = 2`,
    [DB_NAME, name, AUDIT_KEY, AUDIT_TS]
  );
  if (!row) {
    const err = new Error(`${name} is not an audit table (needs ${AUDIT_KEY} and ${AUDIT_TS}).`);
    err.status = 404;
    throw err;
  }
  return row.TABLE_NAME;
}

module.exports = { getOverview, getActions, assertAuditTable };
