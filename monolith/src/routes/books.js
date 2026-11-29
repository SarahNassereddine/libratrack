// Catalog module: browse/search books, book details, reviews, admin CRUD
const express = require('express');
const db = require('../db');
const rules = require('../rules');
const { requireLogin, requireAdmin } = require('../middleware/auth');

const router = express.Router();

function validateBook(b) {
  const book = {
    isbn: (b.isbn || '').trim(),
    title: (b.title || '').trim(),
    author: (b.author || '').trim(),
    category: (b.category || '').trim(),
    published_year: b.published_year ? Number(b.published_year) : null,
    description: (b.description || '').trim(),
    total_copies: Number(b.total_copies),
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

// List + search + filter + pagination
router.get('/', async (req, res, next) => {
  try {
    const q = (req.query.q || '').trim();
    const category = req.query.category || '';
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const where = [];
    const params = [];
    if (q) { params.push('%' + q + '%'); where.push(`(title ILIKE $${params.length} OR author ILIKE $${params.length} OR isbn ILIKE $${params.length})`); }
    if (category) { params.push(category); where.push(`category = $${params.length}`); }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const total = (await db.query(`SELECT COUNT(*)::int AS n FROM books ${whereSql}`, params)).rows[0].n;
    const { rows: books } = await db.query(
      `SELECT b.*, COALESCE(AVG(r.rating),0)::float AS avg_rating, COUNT(r.id)::int AS review_count
       FROM books b LEFT JOIN reviews r ON r.book_id = b.id ${whereSql}
       GROUP BY b.id ORDER BY b.title LIMIT ${rules.PAGE_SIZE} OFFSET ${(page - 1) * rules.PAGE_SIZE}`,
      params
    );
    const { rows: cats } = await db.query('SELECT DISTINCT category FROM books ORDER BY category');
    res.render('books/list', {
      title: 'Catalog', books, q, category, page,
      pages: Math.max(1, Math.ceil(total / rules.PAGE_SIZE)), total,
      categories: cats.map((c) => c.category),
    });
  } catch (e) { next(e); }
});

router.get('/new', requireAdmin, (req, res) => res.render('books/form', { title: 'Add book', book: {}, action: '/books', errors: [] }));

router.post('/', requireAdmin, async (req, res, next) => {
  try {
    const { book, errors } = validateBook(req.body);
    if (!errors.length) {
      const dup = await db.query('SELECT 1 FROM books WHERE isbn=$1', [book.isbn]);
      if (dup.rowCount) errors.push('A book with this ISBN already exists');
    }
    if (errors.length) return res.status(400).render('books/form', { title: 'Add book', book, action: '/books', errors });
    const { rows } = await db.query(
      `INSERT INTO books (isbn,title,author,category,published_year,description,total_copies,available_copies)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING id`,
      [book.isbn, book.title, book.author, book.category, book.published_year, book.description, book.total_copies]
    );
    res.redirect(`/books/${rows[0].id}?msg=` + encodeURIComponent('Book added to the catalog'));
  } catch (e) { next(e); }
});

router.get('/:id', async (req, res, next) => {
  try {
    const { rows } = await db.query('SELECT * FROM books WHERE id=$1', [req.params.id]);
    if (!rows[0]) return res.status(404).render('error', { title: 'Not found', message: 'This book does not exist.' });
    const { rows: reviews } = await db.query(
      `SELECT r.*, u.full_name AS user_name FROM reviews r JOIN users u ON u.id = r.user_id
       WHERE r.book_id=$1 ORDER BY r.created_at DESC`, [req.params.id]);
    let myLoan = null; let hasBorrowed = false; let myReview = null;
    if (req.user) {
      myLoan = (await db.query('SELECT * FROM loans WHERE user_id=$1 AND book_id=$2 AND returned_at IS NULL', [req.user.id, req.params.id])).rows[0] || null;
      hasBorrowed = (await db.query('SELECT 1 FROM loans WHERE user_id=$1 AND book_id=$2', [req.user.id, req.params.id])).rowCount > 0;
      myReview = reviews.find((r) => r.user_id === req.user.id) || null;
    }
    const avg = reviews.length ? reviews.reduce((s, r) => s + r.rating, 0) / reviews.length : 0;
    res.render('books/detail', { title: rows[0].title, book: rows[0], reviews, avg, myLoan, hasBorrowed, myReview });
  } catch (e) { next(e); }
});

router.get('/:id/edit', requireAdmin, async (req, res, next) => {
  try {
    const { rows } = await db.query('SELECT * FROM books WHERE id=$1', [req.params.id]);
    if (!rows[0]) return res.status(404).render('error', { title: 'Not found', message: 'This book does not exist.' });
    res.render('books/form', { title: 'Edit book', book: rows[0], action: `/books/${rows[0].id}/edit`, errors: [] });
  } catch (e) { next(e); }
});

router.post('/:id/edit', requireAdmin, async (req, res, next) => {
  try {
    const { book, errors } = validateBook(req.body);
    book.id = req.params.id;
    const { rows } = await db.query('SELECT * FROM books WHERE id=$1', [req.params.id]);
    const current = rows[0];
    if (!current) return res.status(404).render('error', { title: 'Not found', message: 'This book does not exist.' });
    const onLoan = current.total_copies - current.available_copies;
    if (book.total_copies < onLoan) errors.push(`${onLoan} copies are currently on loan; total cannot be lower than that`);
    const dup = await db.query('SELECT 1 FROM books WHERE isbn=$1 AND id<>$2', [book.isbn, req.params.id]);
    if (dup.rowCount) errors.push('Another book already uses this ISBN');
    if (errors.length) return res.status(400).render('books/form', { title: 'Edit book', book, action: `/books/${req.params.id}/edit`, errors });
    await db.query(
      `UPDATE books SET isbn=$1,title=$2,author=$3,category=$4,published_year=$5,description=$6,
       total_copies=$7::int, available_copies=$7::int - $8::int WHERE id=$9`,
      [book.isbn, book.title, book.author, book.category, book.published_year, book.description, book.total_copies, onLoan, req.params.id]
    );
    res.redirect(`/books/${req.params.id}?msg=` + encodeURIComponent('Book updated'));
  } catch (e) { next(e); }
});

router.post('/:id/delete', requireAdmin, async (req, res, next) => {
  try {
    const { rows } = await db.query('SELECT * FROM books WHERE id=$1', [req.params.id]);
    if (!rows[0]) return res.redirect('/books?err=' + encodeURIComponent('Book not found'));
    if (rows[0].available_copies < rows[0].total_copies)
      return res.redirect(`/books/${req.params.id}?err=` + encodeURIComponent('Cannot delete: some copies are still on loan'));
    await db.tx(async (c) => {
      await c.query('DELETE FROM loans WHERE book_id=$1', [req.params.id]); // returned loan history
      await c.query('DELETE FROM books WHERE id=$1', [req.params.id]);
    });
    res.redirect('/books?msg=' + encodeURIComponent(`"${rows[0].title}" was removed from the catalog`));
  } catch (e) { next(e); }
});

// Reviews: only members who borrowed the book may review it (one review per member, editable)
router.post('/:id/reviews', requireLogin, async (req, res, next) => {
  try {
    const rating = parseInt(req.body.rating, 10);
    const comment = (req.body.comment || '').trim().slice(0, 1000);
    const back = `/books/${req.params.id}`;
    if (!(rating >= 1 && rating <= 5)) return res.redirect(back + '?err=' + encodeURIComponent('Choose a rating from 1 to 5'));
    const borrowed = await db.query('SELECT 1 FROM loans WHERE user_id=$1 AND book_id=$2', [req.user.id, req.params.id]);
    if (!borrowed.rowCount) return res.redirect(back + '?err=' + encodeURIComponent('You can only review books you have borrowed'));
    await db.query(
      `INSERT INTO reviews (user_id, book_id, rating, comment) VALUES ($1,$2,$3,$4)
       ON CONFLICT (user_id, book_id) DO UPDATE SET rating=EXCLUDED.rating, comment=EXCLUDED.comment, created_at=NOW()`,
      [req.user.id, req.params.id, rating, comment]
    );
    res.redirect(back + '?msg=' + encodeURIComponent('Thank you for your review!'));
  } catch (e) { next(e); }
});

module.exports = router;
