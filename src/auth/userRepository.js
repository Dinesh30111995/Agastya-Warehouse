const { pool } = require('../db');

/**
 * Read-only access to the existing MST_USER table for authentication.
 *
 * This module only ever runs SELECTs. The application performs no INSERT,
 * UPDATE, DELETE or DDL against the client's schema.
 *
 * Rows are considered able to sign in when they have an email, have a
 * password, and are not soft deleted. IFLG is not used as an active flag:
 * it is 0 or NULL for every row, so it carries no signal.
 */

const ACTIVE = `COALESCE(u.IS_DELETED, 0) = 0
  AND u.EMAIL IS NOT NULL AND TRIM(u.EMAIL) <> ''
  AND u.PASS IS NOT NULL AND u.PASS <> ''`;

/**
 * Candidate rows for an email address, lowest ID first.
 *
 * Email is not unique in MST_USER (66 addresses map to several active rows),
 * so this deliberately returns every match and lets the caller decide.
 * Comparison is on TRIM(LOWER(...)) because at least one row has stray
 * whitespace.
 */
async function findActiveByEmail(email) {
  const needle = String(email || '').trim().toLowerCase();
  if (!needle) return [];

  const [rows] = await pool.query(
    `SELECT u.ID, u.NAME, u.EMAIL, u.PASS, u.ROLE_ID, u.REGION_ID, u.AREA_ID,
            r.NAME AS ROLE_NAME, r.CODE AS ROLE_CODE,
            reg.NAME AS REGION_NAME, ar.NAME AS AREA_NAME
       FROM MST_USER u
       LEFT JOIN MST_ROLE   r   ON r.ID   = u.ROLE_ID
       LEFT JOIN MST_REGION reg ON reg.ID = u.REGION_ID
       LEFT JOIN MST_AREA   ar  ON ar.ID  = u.AREA_ID
      WHERE ${ACTIVE} AND LOWER(TRIM(u.EMAIL)) = ?
      ORDER BY u.ID`,
    [needle]
  );
  return rows;
}

/** Re-reads a user by primary key, used to refresh an active session. */
async function findActiveById(id) {
  const [rows] = await pool.query(
    `SELECT u.ID, u.NAME, u.EMAIL, u.ROLE_ID, u.REGION_ID, u.AREA_ID,
            r.NAME AS ROLE_NAME, r.CODE AS ROLE_CODE,
            reg.NAME AS REGION_NAME, ar.NAME AS AREA_NAME
       FROM MST_USER u
       LEFT JOIN MST_ROLE   r   ON r.ID   = u.ROLE_ID
       LEFT JOIN MST_REGION reg ON reg.ID = u.REGION_ID
       LEFT JOIN MST_AREA   ar  ON ar.ID  = u.AREA_ID
      WHERE ${ACTIVE} AND u.ID = ?`,
    [id]
  );
  return rows[0] || null;
}

/** Counts used by the sign-in page to explain who can actually log in. */
async function getSignInStats() {
  const [[row]] = await pool.query(`
    SELECT
      (SELECT COUNT(*) FROM MST_USER) AS totalUsers,
      (SELECT COUNT(*) FROM MST_USER u WHERE ${ACTIVE}) AS loginableUsers,
      (SELECT COUNT(*) FROM (
          SELECT LOWER(TRIM(u.EMAIL)) e FROM MST_USER u WHERE ${ACTIVE}
           GROUP BY e HAVING COUNT(*) > 1) t) AS ambiguousEmails`);
  return {
    totalUsers: Number(row.totalUsers),
    loginableUsers: Number(row.loginableUsers),
    ambiguousEmails: Number(row.ambiguousEmails),
  };
}

/** Shape handed to the client. Never includes PASS. */
function toPublicUser(row, extra = {}) {
  if (!row) return null;
  return {
    id: row.ID,
    name: row.NAME,
    email: String(row.EMAIL || '').trim(),
    roleId: row.ROLE_ID ?? null,
    role: row.ROLE_NAME || null,
    roleCode: row.ROLE_CODE || null,
    regionId: row.REGION_ID ?? null,
    region: row.REGION_NAME || null,
    areaId: row.AREA_ID ?? null,
    area: row.AREA_NAME || null,
    ...extra,
  };
}

module.exports = { findActiveByEmail, findActiveById, getSignInStats, toPublicUser };
