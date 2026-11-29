// Accounts module: registration, login, logout
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { signUser } = require('../middleware/auth');

const router = express.Router();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

router.get('/login', (req, res) => res.render('login', { title: 'Log in', next: req.query.next || '/books', form: {} }));

router.post('/login', async (req, res, next) => {
  try {
    const email = (req.body.email || '').trim().toLowerCase();
    const { rows } = await db.query('SELECT * FROM users WHERE email = $1', [email]);
    const user = rows[0];
    if (!user || !(await bcrypt.compare(req.body.password || '', user.password_hash))) {
      return res.status(401).render('login', { title: 'Log in', next: req.body.next || '/books', form: { email }, err: 'Invalid email or password' });
    }
    res.cookie('token', signUser(user), { httpOnly: true, sameSite: 'lax', maxAge: 8 * 3600 * 1000 });
    const dest = (req.body.next || '/books').startsWith('/') ? req.body.next || '/books' : '/books';
    res.redirect(dest);
  } catch (e) { next(e); }
});

router.get('/register', (req, res) => res.render('register', { title: 'Create account', form: {} }));

router.post('/register', async (req, res, next) => {
  const form = { full_name: (req.body.full_name || '').trim(), email: (req.body.email || '').trim().toLowerCase() };
  const fail = (err) => res.status(400).render('register', { title: 'Create account', form, err });
  try {
    if (form.full_name.length < 3) return fail('Full name must be at least 3 characters');
    if (!EMAIL_RE.test(form.email)) return fail('Please enter a valid email address');
    if ((req.body.password || '').length < 6) return fail('Password must be at least 6 characters');
    if (req.body.password !== req.body.confirm) return fail('Passwords do not match');
    const exists = await db.query('SELECT 1 FROM users WHERE email = $1', [form.email]);
    if (exists.rowCount) return fail('An account with this email already exists');
    const hash = await bcrypt.hash(req.body.password, 10);
    const { rows } = await db.query(
      'INSERT INTO users (full_name, email, password_hash) VALUES ($1,$2,$3) RETURNING *',
      [form.full_name, form.email, hash]
    );
    res.cookie('token', signUser(rows[0]), { httpOnly: true, sameSite: 'lax', maxAge: 8 * 3600 * 1000 });
    res.redirect('/books?msg=' + encodeURIComponent('Welcome to LibraTrack, ' + rows[0].full_name + '!'));
  } catch (e) { next(e); }
});

router.post('/logout', (req, res) => {
  res.clearCookie('token');
  res.redirect('/?msg=' + encodeURIComponent('You have been logged out'));
});

module.exports = router;
