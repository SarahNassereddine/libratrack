// catalog-service: owns books and reviews (catalog_db). Exposes public search APIs,
// admin CRUD, and internal reserve/release endpoints used by loan-service.
const express = require('express');
const morgan = require('morgan');
const db = require('./db');
const { readUser, requireAuth, requireAdmin, requireService, INTERNAL_TOKEN } = require('./auth');

const app = express();
app.use(express.json());
app.use(morgan(':method :url :status :response-time ms'));
app.use(readUser);

const PAGE_SIZE = 8;
const LOAN_SERVICE_URL = process.env.LOAN_SERVICE_URL || 'http://localhost:4003';

const BOOKS = [
  ['9780262033848', 'Introduction to Algorithms', 'Thomas H. Cormen', 'Computer Science', 2009, 'The classic reference on algorithms and data structures used in university courses worldwide.', 4],
  ['9780132350884', 'Clean Code', 'Robert C. Martin', 'Software Engineering', 2008, 'A handbook of agile software craftsmanship: writing readable, maintainable code.', 3],
  ['9781449373320', 'Designing Data-Intensive Applications', 'Martin Kleppmann', 'Databases', 2017, 'The big ideas behind reliable, scalable and maintainable data systems.', 2],
  ['9781492034025', 'Building Microservices', 'Sam Newman', 'Software Architecture', 2021, 'Designing fine-grained systems: decomposition, communication, deployment and testing.', 3],
  ['9781617294549', 'Microservices Patterns', 'Chris Richardson', 'Software Architecture', 2018, 'Patterns such as database-per-service, saga and API gateway, with examples.', 2],
  ['9781098116248', 'Kubernetes: Up and Running', 'Brendan Burns', 'Cloud Computing', 2022, 'Dive into the future of infrastructure with container orchestration.', 2],
  ['9781492036731', 'Cloud Native Patterns', 'Cornelia Davis', 'Cloud Computing', 2019, 'Designing change-tolerant software for the cloud.', 1],
  ['9780131103627', 'The C Programming Language', 'Brian W. Kernighan', 'Computer Science', 1988, 'The definitive introduction to C by its creators.', 2],
  ['9780201633610', 'Design Patterns', 'Erich Gamma', 'Software Engineering', 1994, 'Elements of reusable object-oriented software (the Gang of Four book).', 2],
  ['9781593279288', 'Python Crash Course', 'Eric Matthes', 'Programming', 2019, 'A hands-on, project-based introduction to programming in Python.', 5],
  ['9781491950357', 'Building Secure and Reliable Systems', 'Heather Adkins', 'Security', 2020, 'Best practices for designing, implementing and maintaining systems at scale.', 1],
  ['9780135957059', 'The Pragmatic Programmer', 'David Thomas', 'Software Engineering', 2019, 'Your journey to mastery, 20th anniversary edition.', 3],
];

async function migrate() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS books (
      id SERIAL PRIMARY KEY, isbn VARCHAR(20) NOT NULL UNIQUE, title VARCHAR(200) NOT NULL,
      author VARCHAR(160) NOT NULL, category VARCHAR(60) NOT NULL, published_year INT, description TEXT,
      total_copies INT NOT NULL CHECK (total_copies >= 0), available_copies INT NOT NULL CHECK (available_copies >= 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CHECK (available_copies <= total_copies));
    CREATE TABLE IF NOT EXISTS reviews (
      id SERIAL PRIMARY KEY, book_id INT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      user_id INT NOT NULL,              -- reference to auth-service (no cross-database foreign key)
      user_name VARCHAR(120) NOT NULL,   -- copied from the JWT so reviews render without calling auth-service
      rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5), comment TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (user_id, book_id));`);
  const { rows } = await db.query('SELECT COUNT(*)::int AS n FROM books');
  if (rows[0].n === 0) {
    for (const b of BOOKS) {
      await db.query(`INSERT INTO books (isbn,title,author,category,published_year,description,total_copies,available_copies)
                      VALUES ($1,$2,$3,$4,$5,$6,$7,$7)`, b);
    }
    // matches the seeded overdue loan held in loan-service
    await db.query(`UPDATE books SET available_copies = available_copies - 1 WHERE isbn='9780132350884'`);
    await db.query(`INSERT INTO reviews (book_id,user_id,user_name,rating,comment)
      SELECT id, 2, 'Sara Haddad', 4, 'Dense but essential. The Observer and Strategy chapters helped me in my OOP course.' FROM books WHERE isbn='9780201633610'`);
    console.log('seeded demo books and reviews');
  }
}

function validateBook(b) {
  const book = {
    isbn: String(b.isbn || '').trim(), title: String(b.title || '').trim(), author: String(b.author || '').trim(),
    category: String(b.category || '').trim(), published_year: b.published_year ? Number(b.published_year) : null,
    description: String(b.description || '').trim(), total_copies: Number(b.total_copies),
  };
  const errors = [];
  if (!/^[0-9Xx-]{10,17}$/.test(book.isbn)) errors.push('ISBN must be 10-13 digits');
  if (book.title.length < 2) errors.push('Title is required');
  if (book.author.length < 2) errors.push('Author is required');
  if (!book.category) errors.push('Category is required');
  if (book.published_year !== null && (!Number.isInteger(book.published_year) || book.published_year < 1400 || book.published_year > new Date().getFullYear()))
    errors.push('Published year is not valid');
  if (!Number.isInteger(book.total_copies) || book.total_copies < 1 || book.total_copies > 100) errors.push('Copies must be between 1 and 100');
  return { book, errors };
}

// ---------- Public API ----------
app.get('/api/books', async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    const category = String(req.query.category || '');
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const where = []; const params = [];
    if (q) { params.push('%' + q + '%'); where.push(`(b.title ILIKE $${params.length} OR b.author ILIKE $${params.length} OR b.isbn ILIKE $${params.length})`); }
    if (category) { params.push(category); where.push(`b.category = $${params.length}`); }
    const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const total = (await db.query(`SELECT COUNT(*)::int AS n FROM books b ${w}`, params)).rows[0].n;
    const { rows: books } = await db.query(
      `SELECT b.*, COALESCE(AVG(r.rating),0)::float AS avg_rating, COUNT(r.id)::int AS review_count
       FROM books b LEFT JOIN reviews r ON r.book_id=b.id ${w} GROUP BY b.id ORDER BY b.title
       LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`, params);
    const cats = (await db.query('SELECT DISTINCT category FROM books ORDER BY category')).rows.map((r) => r.category);
    res.json({ books, total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), categories: cats });
  } catch (e) { next(e); }
});

app.get('/api/books/summary', async (req, res, next) => {
  try {
    const counts = (await db.query('SELECT COUNT(*)::int AS titles, COALESCE(SUM(available_copies),0)::int AS available FROM books')).rows[0];
    const latest = (await db.query('SELECT * FROM books ORDER BY created_at DESC, id DESC LIMIT 4')).rows;
    res.json({ counts, latest });
  } catch (e) { next(e); }
});

app.get('/api/books/:id', async (req, res, next) => {
  try {
    const { rows } = await db.query('SELECT * FROM books WHERE id=$1', [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Book not found' });
    const { rows: reviews } = await db.query('SELECT * FROM reviews WHERE book_id=$1 ORDER BY created_at DESC', [req.params.id]);
    const avg = reviews.length ? reviews.reduce((s, r) => s + r.rating, 0) / reviews.length : 0;
    res.json({ book: rows[0], reviews, avg });
  } catch (e) { next(e); }
});

// ---------- Admin API ----------
app.post('/api/books', requireAdmin, async (req, res, next) => {
  try {
    const { book, errors } = validateBook(req.body);
    if (!errors.length && (await db.query('SELECT 1 FROM books WHERE isbn=$1', [book.isbn])).rowCount) errors.push('A book with this ISBN already exists');
    if (errors.length) return res.status(400).json({ errors, book });
    const { rows } = await db.query(
      `INSERT INTO books (isbn,title,author,category,published_year,description,total_copies,available_copies)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING *`,
      [book.isbn, book.title, book.author, book.category, book.published_year, book.description, book.total_copies]);
    res.status(201).json({ book: rows[0] });
  } catch (e) { next(e); }
});

app.put('/api/books/:id', requireAdmin, async (req, res, next) => {
  try {
    const { book, errors } = validateBook(req.body);
    const current = (await db.query('SELECT * FROM books WHERE id=$1', [req.params.id])).rows[0];
    if (!current) return res.status(404).json({ error: 'Book not found' });
    const onLoan = current.total_copies - current.available_copies;
    if (book.total_copies < onLoan) errors.push(`${onLoan} copies are currently on loan; total cannot be lower than that`);
    if ((await db.query('SELECT 1 FROM books WHERE isbn=$1 AND id<>$2', [book.isbn, req.params.id])).rowCount) errors.push('Another book already uses this ISBN');
    if (errors.length) return res.status(400).json({ errors, book: { ...book, id: current.id } });
    const { rows } = await db.query(
      `UPDATE books SET isbn=$1,title=$2,author=$3,category=$4,published_year=$5,description=$6,
       total_copies=$7::int, available_copies=$7::int - $8::int WHERE id=$9 RETURNING *`,
      [book.isbn, book.title, book.author, book.category, book.published_year, book.description, book.total_copies, onLoan, req.params.id]);
    res.json({ book: rows[0] });
  } catch (e) { next(e); }
});

app.delete('/api/books/:id', requireAdmin, async (req, res, next) => {
  try {
    const current = (await db.query('SELECT * FROM books WHERE id=$1', [req.params.id])).rows[0];
    if (!current) return res.status(404).json({ error: 'Book not found' });
    if (current.available_copies < current.total_copies) return res.status(409).json({ error: 'Cannot delete: some copies are still on loan' });
    await db.query('DELETE FROM books WHERE id=$1', [req.params.id]);
    res.json({ ok: true, title: current.title });
  } catch (e) { next(e); }
});

app.get('/api/stats', requireAdmin, async (req, res, next) => {
  try {
    const totals = (await db.query(`SELECT COUNT(*)::int AS titles, COALESCE(SUM(total_copies),0)::int AS copies,
                                    COALESCE(SUM(available_copies),0)::int AS available FROM books`)).rows[0];
    const byCategory = (await db.query(`SELECT category, COUNT(*)::int AS titles, SUM(total_copies)::int AS copies
                                        FROM books GROUP BY category ORDER BY titles DESC`)).rows;
    res.json({ ...totals, byCategory });
  } catch (e) { next(e); }
});

// ---------- Reviews (needs loan-service to confirm the member borrowed the book) ----------
app.post('/api/books/:id/reviews', requireAuth, async (req, res, next) => {
  try {
    const rating = parseInt(req.body.rating, 10);
    const comment = String(req.body.comment || '').trim().slice(0, 1000);
    if (!(rating >= 1 && rating <= 5)) return res.status(400).json({ error: 'Choose a rating from 1 to 5' });
    if (!(await db.query('SELECT 1 FROM books WHERE id=$1', [req.params.id])).rowCount) return res.status(404).json({ error: 'Book not found' });
    let borrowed;
    try {
      const r = await fetch(`${LOAN_SERVICE_URL}/internal/loans/has-borrowed?userId=${req.user.id}&bookId=${req.params.id}`,
        { headers: { 'x-service-token': INTERNAL_TOKEN }, signal: AbortSignal.timeout(3000) });
      borrowed = (await r.json()).borrowed;
    } catch (_) {
      return res.status(503).json({ error: 'Reviews are temporarily unavailable (loan service unreachable)' });
    }
    if (!borrowed) return res.status(403).json({ error: 'You can only review books you have borrowed' });
    await db.query(
      `INSERT INTO reviews (book_id,user_id,user_name,rating,comment) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (user_id,book_id) DO UPDATE SET rating=EXCLUDED.rating, comment=EXCLUDED.comment, user_name=EXCLUDED.user_name, created_at=NOW()`,
      [req.params.id, req.user.id, req.user.name, rating, comment]);
    res.status(201).json({ ok: true });
  } catch (e) { next(e); }
});

// ---------- Internal API for loan-service (part of the borrow/return saga) ----------
app.post('/internal/books/:id/reserve', requireService, async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `UPDATE books SET available_copies = available_copies - 1 WHERE id=$1 AND available_copies > 0
       RETURNING id, title, author`, [req.params.id]);
    if (rows[0]) return res.json({ book: rows[0] });
    const exists = (await db.query('SELECT 1 FROM books WHERE id=$1', [req.params.id])).rowCount;
    res.status(exists ? 409 : 404).json({ error: exists ? 'No copies available right now' : 'Book not found' });
  } catch (e) { next(e); }
});

app.post('/internal/books/:id/release', requireService, async (req, res, next) => {
  try {
    const { rowCount } = await db.query(
      'UPDATE books SET available_copies = available_copies + 1 WHERE id=$1 AND available_copies < total_copies', [req.params.id]);
    res.json({ ok: true, released: rowCount });
  } catch (e) { next(e); }
});

app.get('/health', (req, res) => res.json({ status: 'ok', service: 'catalog-service' }));
app.get('/ready', async (req, res) => {
  try { await db.query('SELECT 1'); res.json({ status: 'ready' }); } catch (_) { res.status(503).json({ status: 'db-unavailable' }); }
});
app.use((req, res) => res.status(404).json({ error: 'Not found' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Internal error' }); });

const PORT = Number(process.env.PORT || 4002);
(async () => {
  await db.waitForDb();
  // Several replicas may start at the same time: only one runs the migration/seed at once
  const lock = await db.pool.connect();
  try { await lock.query('SELECT pg_advisory_lock(7212)'); await migrate(); } finally { await lock.query('SELECT pg_advisory_unlock(7212)'); lock.release(); }
  const server = app.listen(PORT, () => console.log(`catalog-service listening on ${PORT}`));
  process.on('SIGTERM', () => server.close(() => db.pool.end().then(() => process.exit(0))));
})().catch((e) => { console.error('startup failed', e); process.exit(1); });
