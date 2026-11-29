// Single shared PostgreSQL connection pool used by every module of the monolith.
const { Pool } = require('pg');

const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || 'libratrack',
  password: process.env.DB_PASSWORD || 'libratrack',
  database: process.env.DB_NAME || 'libratrack',
  max: 10,
});

module.exports = {
  pool,
  query: (text, params) => pool.query(text, params),
  // Run a function inside a single database transaction
  async tx(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },
};
