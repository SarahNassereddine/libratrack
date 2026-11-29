// auth-service: owns user accounts (auth_db.users), issues JWTs, manages roles.
const express = require('express');
const morgan = require('morgan');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('./db');
const { SECRET, readUser, requireAdmin, requireService } = require('./auth');

const app = express();
app.use(express.json());
app.use(morgan(':method :url :status :response-time ms'));
app.use(readUser);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const publicUser = (u) => ({ id: u.id, full_name: u.full_name, email: u.email, role: u.role, created_at: u.created_at });
const sign = (u) => jwt.sign({ id: u.id, name: u.full_name, email: u.email, role: u.role }, SECRET, { expiresIn: '8h' });

async function migrate() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS users (
      id            SERIAL PRIMARY KEY,
      full_name     VARCHAR(120) NOT NULL,
      email         VARCHAR(160) NOT NULL UNIQUE,
      password_hash VARCHAR(100) NOT NULL,
      role          VARCHAR(20)  NOT NULL DEFAULT 'member' CHECK (role IN ('member','admin')),
      created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
    )`);
  const { rows } = await db.query('SELECT COUNT(*)::int AS n FROM users');
  if (rows[0].n === 0) {
    await db.query(
      `INSERT INTO users (full_name, email, password_hash, role) VALUES
       ('Library Administrator','admin@libratrack.edu',$1,'admin'), ('Sara Haddad','student@libratrack.edu',$2,'member')`,
      [await bcrypt.hash('Admin@123', 10), await bcrypt.hash('Student@123', 10)]
    );
    console.log('seeded demo users');
  }
}

app.post('/api/auth/register', async (req, res, next) => {
  try {
    const full_name = (req.body.full_name || '').trim();
    const email = (req.body.email || '').trim().toLowerCase();
    const password = req.body.password || '';
    if (full_name.length < 3) return res.status(400).json({ error: 'Full name must be at least 3 characters' });
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Please enter a valid email address' });
    if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
    const { rows } = await db.query(
      `INSERT INTO users (full_name, email, password_hash) VALUES ($1,$2,$3)
       ON CONFLICT (email) DO NOTHING RETURNING *`, [full_name, email, await bcrypt.hash(password, 10)]);
    if (!rows[0]) return res.status(409).json({ error: 'An account with this email already exists' });
    res.status(201).json({ user: publicUser(rows[0]), token: sign(rows[0]) });
  } catch (e) { next(e); }
});

app.post('/api/auth/login', async (req, res, next) => {
  try {
    const email = (req.body.email || '').trim().toLowerCase();
    const { rows } = await db.query('SELECT * FROM users WHERE email=$1', [email]);
    if (!rows[0] || !(await bcrypt.compare(req.body.password || '', rows[0].password_hash)))
      return res.status(401).json({ error: 'Invalid email or password' });
    res.json({ user: publicUser(rows[0]), token: sign(rows[0]) });
  } catch (e) { next(e); }
});

app.get('/api/auth/me', (req, res) => (req.user ? res.json({ user: req.user }) : res.status(401).json({ error: 'Not logged in' })));

app.get('/api/users', requireAdmin, async (req, res, next) => {
  try {
    const { rows } = await db.query('SELECT * FROM users ORDER BY created_at, id');
    res.json({ users: rows.map(publicUser) });
  } catch (e) { next(e); }
});

app.patch('/api/users/:id/role', requireAdmin, async (req, res, next) => {
  try {
    if (String(req.params.id) === String(req.user.id)) return res.status(400).json({ error: 'You cannot change your own role' });
    const role = req.body.role === 'admin' ? 'admin' : 'member';
    const { rowCount } = await db.query('UPDATE users SET role=$1 WHERE id=$2', [role, req.params.id]);
    if (!rowCount) return res.status(404).json({ error: 'User not found' });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

app.get('/api/users/stats', requireAdmin, async (req, res, next) => {
  try {
    const { rows } = await db.query(`SELECT COUNT(*) FILTER (WHERE role='member')::int AS members, COUNT(*)::int AS users FROM users`);
    res.json(rows[0]);
  } catch (e) { next(e); }
});

// Internal lookup used by other services
app.get('/internal/users/:id', requireService, async (req, res, next) => {
  try {
    const { rows } = await db.query('SELECT * FROM users WHERE id=$1', [req.params.id]);
    return rows[0] ? res.json({ user: publicUser(rows[0]) }) : res.status(404).json({ error: 'User not found' });
  } catch (e) { next(e); }
});

// Liveness and readiness probes (used by Docker and Kubernetes)
app.get('/health', (req, res) => res.json({ status: 'ok', service: 'auth-service' }));
app.get('/ready', async (req, res) => {
  try { await db.query('SELECT 1'); res.json({ status: 'ready' }); } catch (_) { res.status(503).json({ status: 'db-unavailable' }); }
});

app.use((req, res) => res.status(404).json({ error: 'Not found' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Internal error' }); });

const PORT = Number(process.env.PORT || 4001);
(async () => {
  await db.waitForDb();
  // Several replicas may start at the same time: only one runs the migration/seed at once
  const lock = await db.pool.connect();
  try { await lock.query('SELECT pg_advisory_lock(7212)'); await migrate(); } finally { await lock.query('SELECT pg_advisory_unlock(7212)'); lock.release(); }
  const server = app.listen(PORT, () => console.log(`auth-service listening on ${PORT}`));
  // Graceful shutdown when the container/pod is stopped
  process.on('SIGTERM', () => server.close(() => db.pool.end().then(() => process.exit(0))));
})().catch((e) => { console.error('startup failed', e); process.exit(1); });
