const { pool, DB_NAME } = require('../db');

/**
 * The second audit system: a central activity log.
 *
 * The legacy `*_AUDIT` tables (see audit.js) store a full row snapshot per
 * change, one table per audited table, with no action column — the action has
 * to be inferred by comparing consecutive snapshots.
 *
 * This system is the opposite shape: ONE table covers every entity, the action
 * is recorded explicitly, and a JSON column holds a field-level diff including
 * human labels and resolved foreign-key captions.
 *
 *   ID              bigint
 *   AUDITABLE_TYPE  'Vehicle Log'              which kind of thing
 *   AUDITABLE_ID    3                          which row of it
 *   AUDITABLE_LABEL 'Vehicle Log - 2019-01-17' human name for that row
 *   ACTION          create | update | delete
 *   USER_ID/NAME/EMAIL                         who did it, snapshotted
 *   CHANGES         json                       the diff, see §CHANGES below
 *   IP_ADDRESS      '192.168.1.10'
 *   CREATED_ON      datetime(6)
 *
 * ## CHANGES
 *
 *   "<COLUMN>": { "old": <scalar|null>, "new": <scalar|null>, "label": "Driver",
 *                 "old_display": "<caption>", "new_display": "<caption>" }
 *
 * `label` is always present. The `_display` pair appears only where the raw
 * value is meaningless on its own — foreign keys and coded flags — and is a
 * snapshot, not a join. That is deliberate: if the referenced row is renamed
 * or deleted later, the log still shows what it said at the time.
 *
 * ## Detection
 *
 * Structural, matching the philosophy in audit.js: a table is an activity log
 * if it carries the four columns that define the shape. Nothing is included or
 * excluded because of what it is called, so a second log table is picked up
 * automatically.
 */

/** The columns that define this shape. All four must be present. */
const REQUIRED = ['AUDITABLE_TYPE', 'AUDITABLE_ID', 'ACTION', 'CHANGES'];

/**
 * Columns whose name has already changed once (ACTOR_* -> USER_*), so each is
 * resolved against what the table actually has rather than being hard coded.
 */
const OPTIONAL = {
  timestamp: ['CREATED_ON', 'CREATED_AT', 'LOGGED_ON', 'AUDIT_ON'],
  label: ['AUDITABLE_LABEL', 'AUDITABLE_NAME'],
  userId: ['USER_ID', 'ACTOR_ID'],
  userName: ['USER_NAME', 'ACTOR_NAME'],
  userEmail: ['USER_EMAIL', 'ACTOR_EMAIL'],
  ip: ['IP_ADDRESS', 'IP'],
};

/** Table-name prefixes used in this schema, tried when resolving a type. */
const PREFIXES = ['TXN_', 'MST_', 'RPT_', 'CONF_', 'IMT_'];

/* ------------------------------------------------------------------ */
/* Detection                                                           */
/* ------------------------------------------------------------------ */

/**
 * Finds every activity-log table and which optional columns each one has.
 * @returns {Promise<Map<string, object>>} table name -> column mapping
 */
async function findLogTables() {
  const [rows] = await pool.query(
    `SELECT TABLE_NAME, COLUMN_NAME
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ?`,
    [DB_NAME]
  );

  const byTable = new Map();
  for (const { TABLE_NAME, COLUMN_NAME } of rows) {
    if (!byTable.has(TABLE_NAME)) byTable.set(TABLE_NAME, new Set());
    byTable.get(TABLE_NAME).add(COLUMN_NAME.toUpperCase());
  }

  const logs = new Map();
  for (const [table, columns] of byTable) {
    if (!REQUIRED.every((c) => columns.has(c))) continue;

    const resolved = { table, columns };
    for (const [role, candidates] of Object.entries(OPTIONAL)) {
      resolved[role] = candidates.find((c) => columns.has(c)) || null;
    }
    // Without a timestamp there is no "when", which every view needs.
    if (!resolved.timestamp) continue;
    logs.set(table, resolved);
  }
  return logs;
}

/* ------------------------------------------------------------------ */
/* Resolving AUDITABLE_TYPE to a real table                            */
/* ------------------------------------------------------------------ */

/** Suffixes an audit table's name may carry over the table it audits. */
const AUDIT_SUFFIXES = ['_AUDITS', '_AUDIT', '_HISTORY', '_LOG', '_LOGS', '_CHANGES'];

/** Matches a normalised stem against the schema, trying prefixes and plurals. */
function matchStem(stem, tableIndex) {
  if (!stem) return null;
  const lookup = (name) => tableIndex.get(name) || null;

  const exact = lookup(stem);
  if (exact) return { table: exact, rule: 'name' };

  for (const prefix of PREFIXES) {
    const hit = lookup(prefix + stem);
    if (hit) return { table: hit, rule: 'name + prefix' };
  }

  // Plural and singular variants, same approach audit.js uses for _AUDIT stems.
  const variants = [`${stem}S`, `${stem}ES`];
  if (/Y$/.test(stem)) variants.push(stem.replace(/Y$/, 'IES'));
  if (/S$/.test(stem)) variants.push(stem.slice(0, -1));

  for (const variant of variants) {
    for (const candidate of [variant, ...PREFIXES.map((p) => p + variant)]) {
      const hit = lookup(candidate);
      if (hit) return { table: hit, rule: 'name variant' };
    }
  }
  return null;
}

const normalise = (s) => String(s || '')
  .trim()
  .toUpperCase()
  .replace(/[\s-]+/g, '_')
  .replace(/[^A-Z0-9_]/g, '');

/**
 * AUDITABLE_TYPE holds a display label ('Vehicle Log'), not a table name, so
 * it cannot be used as an identifier directly. Normalised and matched against
 * the schema, reporting which rule fired so the guess stays visible in the UI
 * rather than looking authoritative.
 *
 *   'Vehicle Log' -> VEHICLE_LOG -> TXN_VEHICLE_LOG   (evidence: 'name + prefix')
 */
function resolveType(auditableType, tableIndex) {
  const hit = matchStem(normalise(auditableType), tableIndex);
  return hit ? { table: hit.table, evidence: hit.rule } : { table: null, evidence: null };
}

/**
 * Resolves the audit table's OWN name to the table it audits, by stripping an
 * audit suffix:  TXN_VEHICLE_LOG_AUDITS -> TXN_VEHICLE_LOG.
 *
 * This is what makes a per-table layout work. The plan for this schema is one
 * audit table per audited table, all sharing the column format above, so the
 * table name is usually the strongest evidence available — and for a central
 * table such as MST_AUDITS it resolves to nothing and AUDITABLE_TYPE is used
 * instead.
 */
function resolveLogTableName(logTable, tableIndex) {
  const upper = String(logTable || '').toUpperCase();

  for (const suffix of AUDIT_SUFFIXES) {
    if (!upper.endsWith(suffix)) continue;
    const stem = upper.slice(0, -suffix.length);
    if (!stem) continue;
    // Never let an audit table resolve to itself.
    const hit = matchStem(stem, tableIndex);
    if (hit && hit.table.toUpperCase() !== upper) {
      return { table: hit.table, evidence: `audit table name (${hit.rule})` };
    }
  }
  return { table: null, evidence: null };
}

/**
 * Decides which table one (log table, AUDITABLE_TYPE) pair audits.
 *
 * Both signals are tried and the disagreement case is surfaced rather than
 * silently picking one, because a wrong link would attribute history to the
 * wrong table — worse than admitting the link is unclear.
 */
function resolveTarget(logTable, auditableType, tableIndex) {
  const byType = resolveType(auditableType, tableIndex);
  const byName = resolveLogTableName(logTable, tableIndex);

  if (byType.table && byName.table) {
    if (byType.table === byName.table) {
      return { table: byType.table, evidence: `${byType.evidence}, confirmed by table name` };
    }
    // Per-table layout: the table's own name is the more reliable signal.
    return {
      table: byName.table,
      evidence: `${byName.evidence} — conflicts with AUDITABLE_TYPE "${auditableType}" (${byType.table})`,
      conflict: { byType: byType.table, byName: byName.table },
    };
  }
  if (byName.table) return byName;
  return byType;
}

/* ------------------------------------------------------------------ */
/* Aggregates                                                          */
/* ------------------------------------------------------------------ */

const n = (v) => (v === null || v === undefined ? null : Number(v));

/**
 * One summary per AUDITABLE_TYPE in one log table, with its action breakdown.
 *
 * Unlike the snapshot tables, actions need no derivation: they are a column.
 * So this is a cheap GROUP BY, not a full-table window scan, and needs no
 * cache. Action names are upper-cased to match the vocabulary the snapshot
 * side derives (CREATE / UPDATE / DELETE / RESTORE).
 *
 * `meta.table` comes from structural detection against information_schema,
 * never from user input, so interpolating it as an identifier is safe.
 */
async function summarise(meta) {
  const t = `\`${meta.table}\``;
  const ts = `\`${meta.timestamp}\``;
  const actor = meta.userId ? `\`${meta.userId}\`` : 'NULL';

  const [[types], [actions]] = await Promise.all([
    pool.query(
      `SELECT AUDITABLE_TYPE AS auditableType,
              COUNT(*)                        AS entries,
              COUNT(DISTINCT AUDITABLE_ID)    AS records,
              COUNT(DISTINCT ${actor})        AS actors,
              MIN(${ts})                      AS firstOn,
              MAX(${ts})                      AS lastOn
         FROM ${t}
        GROUP BY AUDITABLE_TYPE
        ORDER BY entries DESC`
    ),
    pool.query(
      `SELECT AUDITABLE_TYPE AS auditableType,
              UPPER(TRIM(ACTION)) AS action,
              COUNT(*)   AS count,
              MIN(${ts}) AS firstOn,
              MAX(${ts}) AS lastOn
         FROM ${t}
        GROUP BY AUDITABLE_TYPE, UPPER(TRIM(ACTION))
        ORDER BY count DESC`
    ),
  ]);

  const actionsByType = new Map();
  for (const row of actions) {
    if (!actionsByType.has(row.auditableType)) actionsByType.set(row.auditableType, []);
    actionsByType.get(row.auditableType).push({
      action: row.action,
      count: n(row.count),
      firstOn: row.firstOn,
      lastOn: row.lastOn,
    });
  }

  return types.map((row) => ({
    logTable: meta.table,
    auditableType: row.auditableType,
    entries: n(row.entries),
    records: n(row.records),
    actors: n(row.actors),
    firstOn: row.firstOn,
    lastOn: row.lastOn,
    actions: actionsByType.get(row.auditableType) || [],
  }));
}

/**
 * Every activity-log table, every type inside it, resolved to a real table.
 *
 * @param {Map<string,string>} tableIndex UPPERCASE name -> real name, supplied
 *   by audit.js which has already read the table list.
 */
async function getCoverage(tableIndex) {
  const logs = await findLogTables();
  if (logs.size === 0) {
    return { logTables: [], types: [], totals: { logTables: 0, entries: 0, types: 0, unresolved: 0 } };
  }

  const summaries = await Promise.all([...logs.values()].map(summarise));
  const types = summaries.flat().map((row) => {
    const { table, evidence, conflict } = resolveTarget(row.logTable, row.auditableType, tableIndex);
    return {
      ...row, auditsTable: table, linkEvidence: evidence, conflict: conflict || null,
    };
  });

  return {
    logTables: [...logs.keys()],
    types,
    totals: {
      logTables: logs.size,
      types: types.length,
      entries: types.reduce((s, r) => s + (r.entries || 0), 0),
      records: types.reduce((s, r) => s + (r.records || 0), 0),
      unresolved: types.filter((r) => !r.auditsTable).length,
      conflicts: types.filter((r) => r.conflict).length,
      // A table carrying several AUDITABLE_TYPEs is acting as a central log;
      // one type per table is the per-table layout. Reported so the page can
      // describe what it actually found instead of assuming either.
      centralTables: [...new Set(types.filter((r) => r.auditsTable).map((r) => r.logTable))]
        .filter((t) => types.filter((r) => r.logTable === t).length > 1).length,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Entry listing                                                       */
/* ------------------------------------------------------------------ */

const PAGE_SIZES = [10, 25, 50, 100];

/** Rejects any table that is not a detected activity log. */
async function assertLogTable(name) {
  const logs = await findLogTables();
  const meta = logs.get(name) || (name ? null : [...logs.values()][0]);
  if (!meta) {
    const err = new Error(
      `${name} is not an activity log table (needs ${REQUIRED.join(', ')}).`
    );
    err.status = 404;
    throw err;
  }
  return meta;
}

/** The default log table when the caller does not name one. */
async function defaultLogTable() {
  const logs = await findLogTables();
  const first = [...logs.values()][0];
  if (!first) {
    const err = new Error('No activity log table found in this schema.');
    err.status = 404;
    throw err;
  }
  return first;
}

/**
 * mysql2 parses a JSON column into an object already, but a driver or column
 * type change should not break the page, so a string is tolerated.
 *
 * Nothing is ever discarded. If the value cannot be parsed it is returned as
 * raw text for the caller to surface, because this is the client's recorded
 * data and hiding it would misrepresent the audit trail.
 *
 * @returns {{ ok: boolean, changes: object, raw: * }}
 */
function parseChanges(raw) {
  if (raw === null || raw === undefined) return { ok: true, changes: {}, raw: null };
  if (typeof raw === 'object') return { ok: true, changes: raw, raw };
  try {
    const parsed = JSON.parse(raw);
    // Valid JSON, but a scalar or array rather than the expected object.
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, changes: {}, raw: parsed };
    }
    return { ok: true, changes: parsed, raw };
  } catch {
    return { ok: false, changes: {}, raw };
  }
}

/**
 * Flattens one CHANGES object into an ordered array the UI can render without
 * knowing the shape.
 *
 * `display` prefers the resolved caption and falls back to the raw value, so a
 * foreign key reads as "Murugan S" while a plain column reads as its value.
 */
/** Keys this format defines. Anything else is passed through, not dropped. */
const KNOWN_KEYS = new Set(['old', 'new', 'label', 'old_display', 'new_display']);

/**
 * Whether a field actually moved.
 *
 * This format is supposed to record only changed fields, but that is a
 * convention a writer can break, so it is checked rather than assumed — and
 * the snapshot side reports the same flag, which lets one renderer serve both.
 * Compared as text because JSON and the driver can both represent the same
 * stored value as a number here and a string there.
 */
function valuesDiffer(a, b) {
  if (a === null || a === undefined) return !(b === null || b === undefined);
  if (b === null || b === undefined) return true;
  if (typeof a === 'object' || typeof b === 'object') {
    return JSON.stringify(a) !== JSON.stringify(b);
  }
  return String(a) !== String(b);
}

function describeChanges(raw) {
  const { ok, changes, raw: rawValue } = parseChanges(raw);

  // Unreadable or unexpected shape: hand the stored value through verbatim
  // rather than returning nothing. An operator can then see exactly what is
  // in the column and fix it at source.
  if (!ok) {
    return [{
      column: '(unreadable)',
      label: 'Stored CHANGES value',
      oldValue: null,
      newValue: typeof rawValue === 'string' ? rawValue : JSON.stringify(rawValue),
      oldDisplay: null,
      newDisplay: null,
      coded: false,
      changed: true,
      malformed: true,
      unreadable: true,
      extra: null,
    }];
  }

  const fields = Object.entries(changes).map(([column, detail]) => {
    const isObject = detail !== null && typeof detail === 'object' && !Array.isArray(detail);
    // A detail that is not the expected object is still the recorded value, so
    // it is kept as the new value rather than discarded.
    const d = isObject ? detail : {};
    const has = (k) => Object.prototype.hasOwnProperty.call(d, k);

    // Any key beyond the five this format defines, so a future addition
    // reaches the client instead of being silently lost.
    const extra = {};
    for (const [k, v] of Object.entries(d)) {
      if (!KNOWN_KEYS.has(k)) extra[k] = v;
    }

    const oldValue = has('old') ? d.old : null;
    const newValue = has('new') ? d.new : (isObject ? null : detail);

    return {
      column,
      label: d.label || column,
      // old / new are the audited fact. Everything else is decoration.
      oldValue,
      newValue,
      // Captions stored at write time, never re-resolved, so they can disagree
      // with the referenced row today. Supporting context only.
      oldDisplay: has('old_display') ? d.old_display : null,
      newDisplay: has('new_display') ? d.new_display : null,
      coded: has('old_display') || has('new_display'),
      // Same flag the snapshot side reports, so one renderer serves both.
      changed: valuesDiffer(oldValue, newValue),
      // True when the entry did not carry the expected { old, new } shape.
      malformed: !isObject,
      extra: Object.keys(extra).length ? extra : null,
    };
  });
  // Changed-to-something first, then alphabetical, so the eye lands on content.
  fields.sort((a, b) => {
    const aEmpty = a.newValue === null && a.newDisplay === null;
    const bEmpty = b.newValue === null && b.newDisplay === null;
    if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;
    return a.label.localeCompare(b.label);
  });
  return fields;
}

/**
 * Paginated entries, newest first.
 * Query: table, type, action, q, page, pageSize
 */
async function listEntries(params = {}) {
  const meta = params.table
    ? await assertLogTable(String(params.table))
    : await defaultLogTable();

  const t = `\`${meta.table}\``;
  const ts = `\`${meta.timestamp}\``;

  const col = (role) => (meta[role] ? `\`${meta[role]}\`` : 'NULL');

  const where = [];
  const values = [];

  if (params.type) {
    where.push('AUDITABLE_TYPE = ?');
    values.push(String(params.type));
  }
  if (params.action) {
    where.push('UPPER(TRIM(ACTION)) = ?');
    values.push(String(params.action).trim().toUpperCase());
  }
  const search = String(params.q || '').trim().slice(0, 100);
  if (search) {
    const term = `%${search.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const parts = ['AUDITABLE_TYPE LIKE ?', 'CAST(AUDITABLE_ID AS CHAR) = ?'];
    values.push(term, search);
    if (meta.label) { parts.push(`${col('label')} LIKE ?`); values.push(term); }
    if (meta.userName) { parts.push(`${col('userName')} LIKE ?`); values.push(term); }
    if (meta.userEmail) { parts.push(`${col('userEmail')} LIKE ?`); values.push(term); }
    where.push(`(${parts.join(' OR ')})`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total FROM ${t} ${whereSql}`,
    values
  );

  const requested = Number(params.pageSize);
  const pageSize = PAGE_SIZES.includes(requested) ? requested : 25;
  const totalPages = Math.max(1, Math.ceil(Number(total) / pageSize));
  const page = Math.min(Math.max(1, Math.floor(Number(params.page)) || 1), totalPages);
  const offset = (page - 1) * pageSize;

  // Page size and offset are bounded integers; every filter is parameterised.
  const [rows] = await pool.query(
    `SELECT ID                AS id,
            AUDITABLE_TYPE    AS auditableType,
            AUDITABLE_ID      AS auditableId,
            ${col('label')}   AS auditableLabel,
            UPPER(TRIM(ACTION)) AS action,
            ${col('userId')}    AS userId,
            ${col('userName')}  AS userName,
            ${col('userEmail')} AS userEmail,
            ${col('ip')}        AS ipAddress,
            ${ts}             AS createdOn,
            \`CHANGES\`       AS changes
       FROM ${t}
       ${whereSql}
      ORDER BY ${ts} DESC, ID DESC
      LIMIT ${pageSize} OFFSET ${offset}`,
    values
  );

  return {
    logTable: meta.table,
    rows: rows.map((r) => ({
      id: n(r.id),
      auditableType: r.auditableType,
      auditableId: n(r.auditableId),
      auditableLabel: r.auditableLabel,
      action: r.action,
      user: {
        id: n(r.userId),
        name: r.userName,
        email: r.userEmail,
      },
      ipAddress: r.ipAddress,
      createdOn: r.createdOn,
      fields: describeChanges(r.changes),
    })),
    page,
    pageSize,
    total: Number(total),
    totalPages,
    pageSizes: PAGE_SIZES,
    filters: {
      type: params.type || null,
      action: params.action || null,
      q: search || null,
    },
  };
}

module.exports = {
  findLogTables, getCoverage, listEntries, describeChanges, assertLogTable,
  resolveType, resolveLogTableName, resolveTarget, REQUIRED,
};
