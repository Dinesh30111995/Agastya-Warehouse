const { pool, DB_NAME } = require('../db');
const auditLog = require('./auditLog');

/**
 * One common shape for audit records, whichever system recorded them.
 *
 * This schema audits changes two different ways, and the UI has to list both
 * in a single table. They store completely different things:
 *
 *   SNAPSHOT    `*_AUDIT`, one table per audited table. Each row is a full
 *               copy of the record after the change. No action column, no
 *               actor, no field-level detail — all of that has to be worked
 *               out by comparing a row with the previous snapshot of the same
 *               record.
 *
 *   STRUCTURED  the newer format: AUDITABLE_TYPE / AUDITABLE_ID / ACTION /
 *               CHANGES(json) / USER_* / IP_ADDRESS. The action, the actor and
 *               a field-level diff are all recorded explicitly. The plan is
 *               one such table per audited table, so detection keys off the
 *               column format and never off the table name.
 *
 * Both are normalised here to:
 *
 *   { system, source, table, recordId, recordLabel, action, when,
 *     user: { id, name, email }, ipAddress, fields: [ { column, label,
 *     oldValue, newValue, oldDisplay, newDisplay, coded } ] }
 *
 * So the page renders one table and the reader compares like with like. Where
 * a system genuinely cannot supply something, it is null rather than invented,
 * and `available` on each source says what to expect.
 */

const SNAPSHOT_KEY = 'AUDIT_ID';
const SNAPSHOT_TS = 'AUDIT_ON';
const ROW_ID = 'ID';

/** Audit bookkeeping, not part of the record, so excluded from any diff. */
const SNAPSHOT_META = new Set([SNAPSHOT_KEY, SNAPSHOT_TS]);

/** Columns a snapshot table may carry naming who made the change. */
const ACTOR_COLUMNS = ['MODIFIED_BY', 'CREATED_BY'];

const PAGE_SIZES = [10, 25, 50, 100];
const DEFAULT_PAGE_SIZE = 25;

const n = (v) => (v === null || v === undefined ? null : Number(v));

/** VEHICLE_NAME -> "Vehicle name", so snapshot fields read like labelled ones. */
function humanise(column) {
  const words = String(column).replace(/_/g, ' ').toLowerCase().trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/* ------------------------------------------------------------------ */
/* Source discovery                                                    */
/* ------------------------------------------------------------------ */

/** Columns of every table, once, so both detectors can share the read. */
async function readColumns() {
  const [rows] = await pool.query(
    `SELECT TABLE_NAME, COLUMN_NAME, ORDINAL_POSITION
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ?
      ORDER BY TABLE_NAME, ORDINAL_POSITION`,
    [DB_NAME]
  );
  const byTable = new Map();
  for (const r of rows) {
    if (!byTable.has(r.TABLE_NAME)) byTable.set(r.TABLE_NAME, []);
    byTable.get(r.TABLE_NAME).push(r.COLUMN_NAME.toUpperCase());
  }
  return byTable;
}

async function tableIndex() {
  const [rows] = await pool.query(
    `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?`,
    [DB_NAME]
  );
  return new Map(rows.map((r) => [r.TABLE_NAME.toUpperCase(), r.TABLE_NAME]));
}

/**
 * Every place audit records can be read from, in both formats.
 *
 * Returned to the UI as the source filter, and used to validate the `source`
 * parameter before any table name reaches SQL as an identifier.
 */
async function listSources() {
  const [columnsByTable, index] = await Promise.all([readColumns(), tableIndex()]);

  const snapshot = [];
  for (const [table, columns] of columnsByTable) {
    const set = new Set(columns);
    if (!set.has(SNAPSHOT_KEY) || !set.has(SNAPSHOT_TS)) continue;

    // Without ID, snapshots cannot be grouped per record, so neither the
    // action nor a diff can be worked out. Listed, but flagged.
    const groupable = set.has(ROW_ID);
    const actor = ACTOR_COLUMNS.find((c) => set.has(c)) || null;

    // Strip the audit suffix to name the table being audited.
    const stem = table.toUpperCase().replace(/_AUDIT(_SNAP\d*)?$/, '');
    const audits = index.get(stem) || null;

    snapshot.push({
      system: 'snapshot',
      source: table,
      table: audits,
      dataColumns: columns.filter((c) => !SNAPSHOT_META.has(c)).length,
      available: {
        action: groupable,
        fieldDiff: groupable,
        user: !!actor,
        ipAddress: false,
        recordLabel: false,
      },
      actorColumn: actor,
      groupable,
    });
  }

  const logs = await auditLog.findLogTables();
  const structured = [...logs.values()].map((meta) => ({
    system: 'structured',
    source: meta.table,
    table: null, // resolved per AUDITABLE_TYPE, which can differ by row
    available: {
      action: true,
      fieldDiff: true,
      user: !!meta.userId,
      ipAddress: !!meta.ip,
      recordLabel: !!meta.label,
    },
  }));

  return {
    structured: structured.sort((a, b) => a.source.localeCompare(b.source)),
    snapshot: snapshot.sort((a, b) => a.source.localeCompare(b.source)),
    totals: { structured: structured.length, snapshot: snapshot.length },
  };
}

/* ------------------------------------------------------------------ */
/* Actor names                                                         */
/* ------------------------------------------------------------------ */

/**
 * Resolves user ids to names in one query.
 *
 * Snapshot tables record only a numeric MODIFIED_BY, so without this the old
 * format would show "user 413" next to a name from the new format and look
 * broken. MST_USER is small and already read elsewhere.
 */
async function resolveUsers(ids) {
  const wanted = [...new Set(ids.filter((v) => Number.isFinite(v)))];
  if (!wanted.length) return new Map();

  const [rows] = await pool.query(
    `SELECT ID, NAME, EMAIL FROM MST_USER WHERE ID IN (${wanted.map(() => '?').join(',')})`,
    wanted
  );
  return new Map(rows.map((r) => [
    Number(r.ID),
    { id: Number(r.ID), name: r.NAME || null, email: (r.EMAIL || '').trim() || null },
  ]));
}

/* ------------------------------------------------------------------ */
/* Snapshot format -> common shape                                     */
/* ------------------------------------------------------------------ */

/**
 * Compares a snapshot with its predecessor and returns only what changed.
 *
 * Values are compared as strings because the driver can return the same stored
 * value as a number here and a string there (DECIMAL, BIGINT), which would
 * otherwise show as a change to an identical value.
 */
function diffSnapshots(current, previous, columns) {
  const same = (a, b) => {
    if (a === null || a === undefined) return b === null || b === undefined;
    if (b === null || b === undefined) return false;
    return String(a) === String(b);
  };

  const fields = [];
  let unchanged = 0;

  for (const column of columns) {
    // AUDIT_ID and AUDIT_ON are not part of the record, but they are not lost:
    // they are returned as `auditKey` and `when` on the row itself.
    if (SNAPSHOT_META.has(column)) continue;

    const now = current[column];
    const before = previous ? previous[column] : null;

    // On a create there is no predecessor, so every column is reported,
    // including the empty ones. An empty column at creation is a fact about
    // the record, not something to omit.
    if (!previous) {
      fields.push({
        column, label: humanise(column), oldValue: null, newValue: now,
        oldDisplay: null, newDisplay: null, coded: false, changed: true,
      });
      continue;
    }

    if (same(now, before)) {
      unchanged += 1;
      // Kept, flagged as unchanged, so the full row stays inspectable and the
      // UI can show or collapse it without the data having been discarded.
      fields.push({
        column, label: humanise(column), oldValue: before, newValue: now,
        oldDisplay: null, newDisplay: null, coded: false, changed: false,
      });
      continue;
    }

    fields.push({
      column, label: humanise(column), oldValue: before, newValue: now,
      oldDisplay: null, newDisplay: null, coded: false, changed: true,
    });
  }

  // Changed fields first, so the diff reads naturally, then the rest in
  // column order.
  fields.sort((a, b) => (a.changed === b.changed ? 0 : (a.changed ? -1 : 1)));
  return { fields, unchanged };
}

/**
 * The stored row as recorded, for a snapshot table with no ID column.
 *
 * Such a table cannot be grouped per record, so no predecessor exists and no
 * diff can be computed. The row's own values are still the client's audit
 * data, so they are returned in full rather than the row appearing empty.
 */
function rowAsFields(current, columns) {
  return columns
    .filter((column) => !SNAPSHOT_META.has(column))
    .map((column) => ({
      column,
      label: humanise(column),
      oldValue: null,
      newValue: current[column],
      oldDisplay: null,
      newDisplay: null,
      coded: false,
      changed: null, // unknown: there is nothing to compare against
    }));
}

/** Same four verbs the structured format records explicitly. */
function snapshotAction(current, previous) {
  if (!previous) return 'CREATE';
  const was = Number(previous.IS_DELETED || 0);
  const is = Number(current.IS_DELETED || 0);
  if (!was && is) return 'DELETE';
  if (was && !is) return 'RESTORE';
  return 'UPDATE';
}

/**
 * A page of snapshot rows, each paired with its predecessor and reduced to a
 * field diff.
 *
 * Two queries, both bounded:
 *   1. the page itself, ordered by the primary key so it is an index read
 *   2. for exactly those rows, the immediately preceding snapshot of the same
 *      record
 *
 * Ordering is by AUDIT_ID rather than AUDIT_ON: AUDIT_ID is the primary key so
 * paging is cheap, it increases with time anyway, and AUDIT_ON is not indexed.
 */
async function snapshotRecords(meta, params) {
  const t = `\`${meta.source}\``;
  const columns = meta.columns;

  const where = [];
  const values = [];
  if (params.action && !meta.groupable) {
    // Action cannot be derived here, so an action filter can match nothing.
    return { rows: [], total: 0, derivable: false };
  }
  if (params.recordId !== null && params.recordId !== undefined && meta.groupable) {
    where.push(`\`${ROW_ID}\` = ?`);
    values.push(params.recordId);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total FROM ${t} ${whereSql}`, values
  );

  const totalPages = Math.max(1, Math.ceil(Number(total) / params.pageSize));
  const page = Math.min(params.page, totalPages);
  const offset = (page - 1) * params.pageSize;

  const [pageRows] = await pool.query(
    `SELECT * FROM ${t} ${whereSql}
      ORDER BY \`${SNAPSHOT_KEY}\` DESC
      LIMIT ${params.pageSize} OFFSET ${offset}`,
    values
  );

  /**
   * Predecessors for exactly the rows on this page, in one statement.
   *
   * The inner query pins the page's own rows by (record id, audit id) and, for
   * each, finds the highest audit id below it for the same record. Joining
   * that back gives the full previous snapshot. Bounded to the page, so the
   * cost does not grow with the table.
   */
  let previousByAuditId = new Map();
  if (meta.groupable && pageRows.length) {
    const pairs = pageRows.map((r) => [r[ROW_ID], r[SNAPSHOT_KEY]]);
    const pinned = pairs
      .map(() => `(q.\`${ROW_ID}\` = ? AND q.\`${SNAPSHOT_KEY}\` = ?)`)
      .join(' OR ');

    const [prev] = await pool.query(
      `SELECT /*+ MAX_EXECUTION_TIME(60000) */ p.*, m.cur AS _cur
         FROM (
           SELECT q.\`${SNAPSHOT_KEY}\` AS cur,
                  (SELECT MAX(r.\`${SNAPSHOT_KEY}\`)
                     FROM ${t} r
                    WHERE r.\`${ROW_ID}\` = q.\`${ROW_ID}\`
                      AND r.\`${SNAPSHOT_KEY}\` < q.\`${SNAPSHOT_KEY}\`) AS prev
             FROM ${t} q
            WHERE ${pinned}
         ) m
         JOIN ${t} p ON p.\`${SNAPSHOT_KEY}\` = m.prev`,
      pairs.flat()
    );
    previousByAuditId = new Map(prev.map((r) => [Number(r._cur), r]));
  }

  const userIds = pageRows
    .map((r) => (meta.actorColumn ? n(r[meta.actorColumn]) : null))
    .filter((v) => v !== null);
  const users = await resolveUsers(userIds);

  let rows = pageRows.map((r) => {
    const previous = previousByAuditId.get(Number(r[SNAPSHOT_KEY])) || null;
    const actorId = meta.actorColumn ? n(r[meta.actorColumn]) : null;

    // Groupable: a real diff against the predecessor. Not groupable: the
    // stored row itself, so the record is never shown as empty.
    const diff = meta.groupable
      ? diffSnapshots(r, previous, columns)
      : { fields: rowAsFields(r, columns), unchanged: 0 };

    return {
      system: 'snapshot',
      source: meta.source,
      table: meta.table,
      auditKey: n(r[SNAPSHOT_KEY]),
      recordId: meta.groupable ? n(r[ROW_ID]) : null,
      recordLabel: null,
      action: meta.groupable ? snapshotAction(r, previous) : null,
      when: r[SNAPSHOT_TS],
      user: actorId !== null
        ? (users.get(actorId) || { id: actorId, name: null, email: null })
        : null,
      ipAddress: null,
      fields: diff.fields,
      changedCount: diff.fields.filter((f) => f.changed === true).length,
      unchangedCount: diff.unchanged,
      // Whole stored row, no diff possible.
      fullRow: !meta.groupable,
      snapshotColumns: columns.filter((c) => !SNAPSHOT_META.has(c)).length,
      hasPredecessor: !!previous,
    };
  });

  // Action is derived per row, so it can only be filtered after the fact.
  if (params.action) rows = rows.filter((r) => r.action === params.action);

  return {
    rows, total: Number(total), page, totalPages, derivable: meta.groupable,
    actionFilterIsPostFilter: !!params.action,
  };
}

/* ------------------------------------------------------------------ */
/* Structured format -> common shape                                   */
/* ------------------------------------------------------------------ */

async function structuredRecords(metas, params, index) {
  // One SELECT per table, unioned, so several per-table audit tables read as
  // one feed. Each table's own column names are resolved in auditLog.
  const parts = [];
  const values = [];

  for (const meta of metas) {
    const t = `\`${meta.table}\``;
    const ts = `\`${meta.timestamp}\``;
    const col = (role) => (meta[role] ? `\`${meta[role]}\`` : 'NULL');

    const where = [];
    if (params.type) { where.push('AUDITABLE_TYPE = ?'); }
    if (params.action) { where.push('UPPER(TRIM(ACTION)) = ?'); }
    if (params.recordId !== null && params.recordId !== undefined) {
      where.push('AUDITABLE_ID = ?');
    }
    if (params.q) { where.push(`(AUDITABLE_TYPE LIKE ? OR ${col('label')} LIKE ? OR ${col('userName')} LIKE ?)`); }

    parts.push(`
      SELECT ${JSON.stringify(meta.table)} AS src,
             \`ID\`              AS auditKey,
             AUDITABLE_TYPE      AS auditableType,
             AUDITABLE_ID        AS recordId,
             ${col('label')}     AS recordLabel,
             UPPER(TRIM(ACTION)) AS action,
             ${col('userId')}    AS userId,
             ${col('userName')}  AS userName,
             ${col('userEmail')} AS userEmail,
             ${col('ip')}        AS ipAddress,
             ${ts}               AS whenOn,
             \`CHANGES\`         AS changes
        FROM ${t}
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`);

    if (params.type) values.push(params.type);
    if (params.action) values.push(params.action);
    if (params.recordId !== null && params.recordId !== undefined) values.push(params.recordId);
    if (params.q) {
      const term = `%${params.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      values.push(term, term, term);
    }
  }

  const union = parts.join('\n UNION ALL \n');

  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total FROM (${union}) u`, values
  );

  const totalPages = Math.max(1, Math.ceil(Number(total) / params.pageSize));
  const page = Math.min(params.page, totalPages);
  const offset = (page - 1) * params.pageSize;

  const [rows] = await pool.query(
    `SELECT * FROM (${union}) u ORDER BY whenOn DESC, auditKey DESC
      LIMIT ${params.pageSize} OFFSET ${offset}`,
    values
  );

  return {
    rows: rows.map((r) => {
      const resolved = auditLog.resolveTarget(r.src, r.auditableType, index);
      const fields = auditLog.describeChanges(r.changes);
      return {
        system: 'structured',
        source: r.src,
        table: resolved.table,
        linkEvidence: resolved.evidence,
        auditKey: n(r.auditKey),
        recordId: n(r.recordId),
        recordLabel: r.recordLabel,
        auditableType: r.auditableType,
        action: r.action,
        when: r.whenOn,
        user: (r.userId !== null || r.userName)
          ? { id: n(r.userId), name: r.userName, email: r.userEmail }
          : null,
        ipAddress: r.ipAddress,
        fields,
        // Reported for both formats so the UI reads one shape.
        changedCount: fields.filter((f) => f.changed === true).length,
        unchangedCount: fields.filter((f) => f.changed === false).length,
        fullRow: false,
        hasPredecessor: null, // not a concept in this format
      };
    }),
    total: Number(total),
    page,
    totalPages,
    derivable: true,
  };
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

/**
 * A page of audit records in the common shape.
 *
 * `source` selects where to read from:
 *   omitted / 'structured'  every structured table, unioned
 *   a snapshot table name   that table only
 *   a structured table name that table only
 *
 * A snapshot table must be named explicitly. Unioning thirty snapshot tables
 * holding 2.9 million rows between them is not something to do behind a
 * default, and each has different columns, so there is nothing to union on.
 */
async function listRecords(params = {}) {
  const sources = await listSources();
  const index = await tableIndex();

  const requestedSize = Number(params.pageSize);
  const pageSize = PAGE_SIZES.includes(requestedSize) ? requestedSize : DEFAULT_PAGE_SIZE;
  const recordIdRaw = params.recordId;
  const query = {
    page: Math.max(1, Math.floor(Number(params.page)) || 1),
    pageSize,
    action: params.action ? String(params.action).trim().toUpperCase() : null,
    type: params.type ? String(params.type) : null,
    q: String(params.q || '').trim().slice(0, 100) || null,
    recordId: recordIdRaw !== undefined && recordIdRaw !== null && String(recordIdRaw) !== ''
      && Number.isFinite(Number(recordIdRaw)) ? Number(recordIdRaw) : null,
  };

  const wanted = String(params.source || 'structured');

  // Structured feed: all structured tables together.
  if (wanted === 'structured' || wanted === 'all') {
    const logs = await auditLog.findLogTables();
    const metas = [...logs.values()];
    if (!metas.length) {
      const err = new Error('No structured audit tables found in this schema.');
      err.status = 404;
      throw err;
    }
    const result = await structuredRecords(metas, query, index);
    return {
      ...result, system: 'structured', source: 'structured',
      pageSize, query, sources, pageSizes: PAGE_SIZES,
    };
  }

  const structuredHit = sources.structured.find((s) => s.source === wanted);
  if (structuredHit) {
    const logs = await auditLog.findLogTables();
    const result = await structuredRecords([logs.get(wanted)], query, index);
    return {
      ...result, system: 'structured', source: wanted,
      pageSize, query, sources, pageSizes: PAGE_SIZES,
    };
  }

  const snapshotHit = sources.snapshot.find((s) => s.source === wanted);
  if (snapshotHit) {
    const columnsByTable = await readColumns();
    const meta = {
      ...snapshotHit,
      columns: columnsByTable.get(wanted) || [],
    };
    const result = await snapshotRecords(meta, query);
    return {
      ...result, system: 'snapshot', source: wanted,
      pageSize, query, sources, pageSizes: PAGE_SIZES,
    };
  }

  const err = new Error(`${wanted} is not a known audit source.`);
  err.status = 404;
  throw err;
}

module.exports = {
  listSources, listRecords, humanise, diffSnapshots, rowAsFields, snapshotAction,
};
