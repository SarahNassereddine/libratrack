// Connection pool to THIS service's private database (database-per-service pattern).
const { Pool } = require('pg');

const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  max: 10,
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = {
  pool,
  query: (text, params) => pool.query(text, params),
  async tx(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  },
  // Containers start in any order: retry until the database accepts connections
  async waitForDb(retries = 30) {
    for (let i = 1; i <= retries; i++) {
      try { await pool.query('SELECT 1'); return; } catch (e) {
        console.log(`waiting for database (${i}/${retries}): ${e.message}`);
        await sleep(2000);
      }
    }
    throw new Error('database not reachable');
  },
};
