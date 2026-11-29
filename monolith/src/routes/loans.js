// Circulation module: borrow, return, my loans
const express = require('express');
const db = require('../db');
const rules = require('../rules');
const { requireLogin } = require('../middleware/auth');

const router = express.Router();

class RuleError extends Error {}

router.get('/', requireLogin, async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT l.*, b.title AS book_title, b.author AS book_author FROM loans l JOIN books b ON b.id = l.book_id
       WHERE l.user_id=$1 ORDER BY l.returned_at IS NOT NULL, l.due_at`, [req.user.id]);
    const loans = rows.map((l) => ({ ...l, fine: l.returned_at ? Number(l.fine) : rules.computeFine(l.due_at, null), overdue: !l.returned_at && new Date(l.due_at) < new Date() }));
    const active = loans.filter((l) => !l.returned_at);
    const totalFines = loans.reduce((s, l) => s + Number(l.fine), 0);
    res.render('loans/mine', { title: 'My loans', loans, active, totalFines, max: rules.MAX_ACTIVE_LOANS });
  } catch (e) { next(e); }
});

router.post('/borrow/:bookId', requireLogin, async (req, res, next) => {
  const back = `/books/${req.params.bookId}`;
  try {
    await db.tx(async (c) => {
      const active = await c.query('SELECT book_id FROM loans WHERE user_id=$1 AND returned_at IS NULL', [req.user.id]);
      if (active.rows.length >= rules.MAX_ACTIVE_LOANS) throw new RuleError(`You already have ${rules.MAX_ACTIVE_LOANS} active loans. Return a book first.`);
      if (active.rows.some((r) => String(r.book_id) === String(req.params.bookId))) throw new RuleError('You already borrowed this book');
      const upd = await c.query('UPDATE books SET available_copies = available_copies - 1 WHERE id=$1 AND available_copies > 0 RETURNING title', [req.params.bookId]);
      if (!upd.rowCount) throw new RuleError('No copies available right now');
      await c.query(`INSERT INTO loans (user_id, book_id, due_at) VALUES ($1,$2, NOW() + INTERVAL '${rules.LOAN_DAYS} days')`, [req.user.id, req.params.bookId]);
    });
    res.redirect('/loans?msg=' + encodeURIComponent(`Book borrowed. Please return it within ${rules.LOAN_DAYS} days.`));
  } catch (e) {
    if (e instanceof RuleError) return res.redirect(back + '?err=' + encodeURIComponent(e.message));
    next(e);
  }
});

router.post('/:id/return', requireLogin, async (req, res, next) => {
  try {
    const result = await db.tx(async (c) => {
      const { rows } = await c.query('SELECT * FROM loans WHERE id=$1 AND returned_at IS NULL FOR UPDATE', [req.params.id]);
      const loan = rows[0];
      if (!loan) throw new RuleError('Loan not found or already returned');
      if (loan.user_id !== req.user.id && req.user.role !== 'admin') throw new RuleError('This is not your loan');
      const fine = rules.computeFine(loan.due_at, new Date());
      await c.query('UPDATE loans SET returned_at=NOW(), fine=$1 WHERE id=$2', [fine, loan.id]);
      await c.query('UPDATE books SET available_copies = available_copies + 1 WHERE id=$1', [loan.book_id]);
      return { fine };
    });
    const dest = req.body.redirect === 'admin' ? '/admin/loans' : '/loans';
    const msg = result.fine > 0 ? `Book returned. Late fee: $${result.fine.toFixed(2)}` : 'Book returned on time. Thank you!';
    res.redirect(dest + '?msg=' + encodeURIComponent(msg));
  } catch (e) {
    if (e instanceof RuleError) return res.redirect('/loans?err=' + encodeURIComponent(e.message));
    next(e);
  }
});

module.exports = router;
