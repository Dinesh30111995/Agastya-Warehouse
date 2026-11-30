const mysql = require('mysql2/promise');
const config = require('./config');

/**
 * Shared connection pool.
 *
 * This application only ever reads from the client's schema. Nothing in the
 * codebase issues INSERT, UPDATE, DELETE or DDL.
 */
const pool = mysql.createPool({
  ...config.db,
  waitForConnections: true,
  connectionLimit: 8,

  /**
   * Return DATE/DATETIME/TIMESTAMP as strings instead of JS Date objects.
   *
   * A MySQL DATE carries no timezone. Converted to a Date it becomes local
   * midnight, and `toISOString()` then shifts it back by the UTC offset,
   * landing on the previous day: 2025-03-23 was being rendered as 2025-03-22
   * for anyone east of UTC. Keeping the driver's text avoids the round trip
   * entirely, so a stored date reads back exactly as stored.
   */
  dateStrings: true,
});

module.exports = { pool, DB_NAME: config.db.database };
