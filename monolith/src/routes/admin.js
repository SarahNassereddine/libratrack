// Administration module: dashboard statistics, all loans, user management
const express = require('express');
const db = require('../db');
const rules = require('../rules');
const { requireAdmin } = require('../middleware/auth');

const router = express.Router();
router.use(requireAdmin);

router.get('/', async (req, res, next) => {
  try {
    const stats = (await db.query(`
      SELECT
        (SELECT COUNT(*) FROM books)::int AS titles,
        (SELECT COALESCE(SUM(total_copies),0) FROM books)::int AS copies,
        (SELECT COALESCE(SUM(available_copies),0) FROM books)::int AS available,
        (SELECT COUNT(*) FROM loans WHERE returned_at IS NULL)::int AS active_loans,
        (SELECT COUNT(*) FROM loans WHERE returned_at IS NULL AND due_at < NOW())::int AS overdue,
        (SELECT COUNT(*) FROM users WHERE role='member')::int AS members,
        (SELECT COALESCE(SUM(fine),0) FROM loans)::float AS fines_collected`)).rows[0];
    const { rows: popular } = await db.query(`
      SELECT b.id, b.title, b.author, COUNT(l.id)::int AS times_borrowed FROM books b
      JOIN loans l ON l.book_id=b.id GROUP BY b.id ORDER BY times_borrowed DESC, b.title LIMIT 5`);
    const { rows: byCategory } = await db.query(`
      SELECT category, COUNT(*)::int AS titles, SUM(total_copies)::int AS copies FROM books GROUP BY category ORDER BY titles DESC`);
    res.render('admin/dashboard', { title: 'Admin dashboard', stats, popular, byCategory });
  } catch (e) { next(e); }
});

router.get('/loans', async (req, res, next) => {
  try {
    const status = req.query.status || 'active';
    const filter = status === 'active' ? 'WHERE l.returned_at IS NULL'
      : status === 'overdue' ? 'WHERE l.returned_at IS NULL AND l.due_at < NOW()'
      : status === 'returned' ? 'WHERE l.returned_at IS NOT NULL' : '';
    const { rows } = await db.query(`
      SELECT l.*, b.title AS book_title, u.full_name AS user_name, u.email AS user_email
      FROM loans l JOIN books b ON b.id=l.book_id JOIN users u ON u.id=l.user_id ${filter}
      ORDER BY l.borrowed_at DESC`);
    const loans = rows.map((l) => ({ ...l, fine: l.returned_at ? Number(l.fine) : rules.computeFine(l.due_at, null), overdue: !l.returned_at && new Date(l.due_at) < new Date() }));
    res.render('admin/loans', { title: 'All loans', loans, status });
  } catch (e) { next(e); }
});

router.get('/users', async (req, res, next) => {
  try {
    const { rows: users } = await db.query(`
      SELECT u.id, u.full_name, u.email, u.role, u.created_at,
        COUNT(l.id) FILTER (WHERE l.returned_at IS NULL)::int AS active_loans
      FROM users u LEFT JOIN loans l ON l.user_id=u.id GROUP BY u.id ORDER BY u.created_at`);
    res.render('admin/users', { title: 'Users', users });
  } catch (e) { next(e); }
});

router.post('/users/:id/role', async (req, res, next) => {
  try {
    if (String(req.params.id) === String(req.user.id)) return res.redirect('/admin/users?err=' + encodeURIComponent('You cannot change your own role'));
    const role = req.body.role === 'admin' ? 'admin' : 'member';
    await db.query('UPDATE users SET role=$1 WHERE id=$2', [role, req.params.id]);
    res.redirect('/admin/users?msg=' + encodeURIComponent('Role updated'));
  } catch (e) { next(e); }
});

module.exports = router;
