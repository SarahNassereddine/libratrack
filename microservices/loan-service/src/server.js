// loan-service: owns circulation data (loan_db.loans): borrow, return, fines, statistics.
// Borrowing spans two databases, so it is implemented as a saga:
//   1) reserve a copy in catalog-service  2) record the loan locally
//   if (2) fails -> compensating action: release the copy in catalog-service.
const express = require('express');
const morgan = require('morgan');
const db = require('./db');
const { readUser, requireAuth, requireAdmin, requireService, INTERNAL_TOKEN } = require('./auth');

const app = express();
app.use(express.json());
app.use(morgan(':method :url :status :response-time ms'));
app.use(readUser);

const CATALOG_URL = process.env.CATALOG_SERVICE_URL || 'http://localhost:4002';
const LOAN_DAYS = 14;
const MAX_ACTIVE_LOANS = 3;
const FINE_PER_DAY = 0.5;

const computeFine = (dueAt, returnedAt) => {
  const late = (returnedAt ? new Date(returnedAt) : new Date()) - new Date(dueAt);
  return late <= 0 ? 0 : Math.ceil(late / 86400000) * FINE_PER_DAY;
};
const decorate = (l) => ({
  ...l, fine: l.returned_at ? Number(l.fine) : computeFine(l.due_at, null),
  overdue: !l.returned_at && new Date(l.due_at) < new Date(),
});

async function callCatalog(path) {
  const r = await fetch(CATALOG_URL + path, { method: 'POST', headers: { 'x-service-token': INTERNAL_TOKEN }, signal: AbortSignal.timeout(4000) });
  return { status: r.status, data: await r.json() };
}

async function migrate() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS loans (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL, user_name VARCHAR(120) NOT NULL, user_email VARCHAR(160) NOT NULL,   -- from auth-service
      book_id INT NOT NULL, book_title VARCHAR(200) NOT NULL, book_author VARCHAR(160),           -- from catalog-service
      borrowed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), due_at TIMESTAMPTZ NOT NULL,
      returned_at TIMESTAMPTZ, fine NUMERIC(8,2) NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS loans_user_idx ON loans(user_id);
    CREATE INDEX IF NOT EXISTS loans_book_idx ON loans(book_id);`);
  const { rows } = await db.query('SELECT COUNT(*)::int AS n FROM loans');
  if (rows[0].n === 0) {
    await db.query(`INSERT INTO loans (user_id,user_name,user_email,book_id,book_title,book_author,borrowed_at,due_at,returned_at,fine) VALUES
      (2,'Sara Haddad','student@libratrack.edu',2,'Clean Code','Robert C. Martin', NOW()-INTERVAL '20 days', NOW()-INTERVAL '6 days', NULL, 0),
      (2,'Sara Haddad','student@libratrack.edu',9,'Design Patterns','Erich Gamma', NOW()-INTERVAL '40 days', NOW()-INTERVAL '26 days', NOW()-INTERVAL '22 days', 2.00)`);
    console.log('seeded demo loans');
  }
}

app.get('/api/loans/me', requireAuth, async (req, res, next) => {
  try {
    const { rows } = await db.query('SELECT * FROM loans WHERE user_id=$1 ORDER BY returned_at IS NOT NULL, due_at', [req.user.id]);
    const loans = rows.map(decorate);
    res.json({ loans, active: loans.filter((l) => !l.returned_at), totalFines: loans.reduce((s, l) => s + Number(l.fine), 0), max: MAX_ACTIVE_LOANS });
  } catch (e) { next(e); }
});

// Used by the book page: does the current user hold / has ever held this book?
app.get('/api/loans/me/book/:bookId', requireAuth, async (req, res, next) => {
  try {
    const { rows } = await db.query('SELECT * FROM loans WHERE user_id=$1 AND book_id=$2 ORDER BY borrowed_at DESC', [req.user.id, req.params.bookId]);
    res.json({ activeLoan: rows.find((l) => !l.returned_at) || null, hasBorrowed: rows.length > 0 });
  } catch (e) { next(e); }
});

app.get('/api/loans', requireAdmin, async (req, res, next) => {
  try {
    const status = req.query.status || 'active';
    const filter = status === 'active' ? 'WHERE returned_at IS NULL'
      : status === 'overdue' ? 'WHERE returned_at IS NULL AND due_at < NOW()'
      : status === 'returned' ? 'WHERE returned_at IS NOT NULL' : '';
    const { rows } = await db.query(`SELECT * FROM loans ${filter} ORDER BY borrowed_at DESC`);
    res.json({ loans: rows.map(decorate), status });
  } catch (e) { next(e); }
});

app.post('/api/loans', requireAuth, async (req, res, next) => {
  const bookId = parseInt(req.body.bookId, 10);
  if (!bookId) return res.status(400).json({ error: 'bookId is required' });
  let reserved = false;
  try {
    const loan = await db.tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock($1)', [req.user.id]); // serialise borrows of the same member
      const active = (await c.query('SELECT book_id FROM loans WHERE user_id=$1 AND returned_at IS NULL', [req.user.id])).rows;
      if (active.length >= MAX_ACTIVE_LOANS) throw Object.assign(new Error(`You already have ${MAX_ACTIVE_LOANS} active loans. Return a book first.`), { status: 409 });
      if (active.some((a) => a.book_id === bookId)) throw Object.assign(new Error('You already borrowed this book'), { status: 409 });

      // Saga step 1: reserve a copy in catalog-service
      let r;
      try { r = await callCatalog(`/internal/books/${bookId}/reserve`); } catch (_) {
        throw Object.assign(new Error('Catalog service is unavailable, please try again later'), { status: 503 });
      }
      if (r.status !== 200) throw Object.assign(new Error(r.data.error || 'Could not reserve the book'), { status: r.status });
      reserved = true;

      // Saga step 2: record the loan in our own database
      const { rows } = await c.query(
        `INSERT INTO loans (user_id,user_name,user_email,book_id,book_title,book_author,due_at)
         VALUES ($1,$2,$3,$4,$5,$6, NOW() + INTERVAL '${LOAN_DAYS} days') RETURNING *`,
        [req.user.id, req.user.name, req.user.email, bookId, r.data.book.title, r.data.book.author]);
      return rows[0];
    });
    res.status(201).json({ loan: decorate(loan), message: `Book borrowed. Please return it within ${LOAN_DAYS} days.` });
  } catch (e) {
    if (reserved) {
      // Compensating transaction: give the copy back
      await callCatalog(`/internal/books/${bookId}/release`).catch((err) => console.error('COMPENSATION FAILED', bookId, err.message));
    }
    if (e.status) return res.status(e.status).json({ error: e.message });
    next(e);
  }
});

app.post('/api/loans/:id/return', requireAuth, async (req, res, next) => {
  try {
    const result = await db.tx(async (c) => {
      const loan = (await c.query('SELECT * FROM loans WHERE id=$1 AND returned_at IS NULL FOR UPDATE', [req.params.id])).rows[0];
      if (!loan) throw Object.assign(new Error('Loan not found or already returned'), { status: 404 });
      if (loan.user_id !== req.user.id && req.user.role !== 'admin') throw Object.assign(new Error('This is not your loan'), { status: 403 });
      try {
        const r = await callCatalog(`/internal/books/${loan.book_id}/release`);
        if (r.status !== 200) throw new Error();
      } catch (_) {
        throw Object.assign(new Error('Catalog service is unavailable, please try again later'), { status: 503 });
      }
      const fine = computeFine(loan.due_at, new Date());
      await c.query('UPDATE loans SET returned_at=NOW(), fine=$1 WHERE id=$2', [fine, loan.id]);
      return { fine };
    });
    res.json({ fine: result.fine, message: result.fine > 0 ? `Book returned. Late fee: $${result.fine.toFixed(2)}` : 'Book returned on time. Thank you!' });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    next(e);
  }
});

app.get('/api/stats', requireAdmin, async (req, res, next) => {
  try {
    const s = (await db.query(`SELECT
        COUNT(*) FILTER (WHERE returned_at IS NULL)::int AS active_loans,
        COUNT(*) FILTER (WHERE returned_at IS NULL AND due_at < NOW())::int AS overdue,
        COALESCE(SUM(fine),0)::float AS fines_collected FROM loans`)).rows[0];
    const popular = (await db.query(`SELECT book_id AS id, MAX(book_title) AS title, COUNT(*)::int AS times_borrowed
        FROM loans GROUP BY book_id ORDER BY times_borrowed DESC, title LIMIT 5`)).rows;
    const activeByUser = (await db.query(`SELECT user_id, COUNT(*)::int AS n FROM loans WHERE returned_at IS NULL GROUP BY user_id`)).rows;
    res.json({ ...s, popular, activeByUser });
  } catch (e) { next(e); }
});

app.get('/internal/loans/has-borrowed', requireService, async (req, res, next) => {
  try {
    const { rowCount } = await db.query('SELECT 1 FROM loans WHERE user_id=$1 AND book_id=$2 LIMIT 1', [req.query.userId, req.query.bookId]);
    res.json({ borrowed: rowCount > 0 });
  } catch (e) { next(e); }
});

app.get('/health', (req, res) => res.json({ status: 'ok', service: 'loan-service' }));
app.get('/ready', async (req, res) => {
  try { await db.query('SELECT 1'); res.json({ status: 'ready' }); } catch (_) { res.status(503).json({ status: 'db-unavailable' }); }
});
app.use((req, res) => res.status(404).json({ error: 'Not found' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Internal error' }); });

const PORT = Number(process.env.PORT || 4003);
(async () => {
  await db.waitForDb();
  // Several replicas may start at the same time: only one runs the migration/seed at once
  const lock = await db.pool.connect();
  try { await lock.query('SELECT pg_advisory_lock(7212)'); await migrate(); } finally { await lock.query('SELECT pg_advisory_unlock(7212)'); lock.release(); }
  const server = app.listen(PORT, () => console.log(`loan-service listening on ${PORT}`));
  process.on('SIGTERM', () => server.close(() => db.pool.end().then(() => process.exit(0))));
})().catch((e) => { console.error('startup failed', e); process.exit(1); });
