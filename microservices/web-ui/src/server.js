// web-ui: server-rendered frontend + API gateway (Backend-for-Frontend).
// It owns NO database. Every page is composed from calls to auth-service,
// catalog-service and loan-service. The HTML views are the same as the monolith's.
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const morgan = require('morgan');
const jwt = require('jsonwebtoken');
const { call, SERVICES, ServiceUnavailable } = require('./api');

const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.use(morgan(':method :url :status :response-time ms'));
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, '..', 'public')));

app.locals.fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '-');
app.locals.stars = (n) => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n));

// ---------- helpers ----------
const enc = encodeURIComponent;
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const COOKIE = { httpOnly: true, sameSite: 'lax', maxAge: 8 * 3600 * 1000 };

app.use((req, res, next) => {
  req.user = null; req.token = req.cookies.token || null;
  if (req.token) {
    try { req.user = jwt.verify(req.token, SECRET); } catch (_) { res.clearCookie('token'); req.token = null; }
  }
  Object.assign(res.locals, { user: req.user, msg: req.query.msg || null, err: req.query.err || null, path: req.path });
  next();
});
const requireLogin = (req, res, next) => (req.user ? next() : res.redirect('/login?err=' + enc('Please log in first') + '&next=' + enc(req.originalUrl)));
const requireAdmin = (req, res, next) => {
  if (!req.user) return requireLogin(req, res, next);
  if (req.user.role !== 'admin') return res.status(403).render('error', { title: 'Forbidden', message: 'Administrators only.' });
  next();
};
const notFound = (res, message = 'This book does not exist.') => res.status(404).render('error', { title: 'Not found', message });

// ---------- home ----------
app.get('/', wrap(async (req, res) => {
  const { data } = await call('catalog', '/api/books/summary');
  res.render('index', { title: 'Welcome', latest: data.latest, counts: data.counts });
}));

// ---------- accounts (auth-service) ----------
app.get('/login', (req, res) => res.render('login', { title: 'Log in', next: req.query.next || '/books', form: {} }));
app.post('/login', wrap(async (req, res) => {
  const { status, data } = await call('auth', '/api/auth/login', { method: 'POST', body: { email: req.body.email, password: req.body.password } });
  if (status !== 200) return res.status(401).render('login', { title: 'Log in', next: req.body.next || '/books', form: { email: req.body.email }, err: data.error });
  res.cookie('token', data.token, COOKIE);
  res.redirect((req.body.next || '/books').startsWith('/') ? req.body.next || '/books' : '/books');
}));

app.get('/register', (req, res) => res.render('register', { title: 'Create account', form: {} }));
app.post('/register', wrap(async (req, res) => {
  const form = { full_name: (req.body.full_name || '').trim(), email: (req.body.email || '').trim().toLowerCase() };
  if (req.body.password !== req.body.confirm) return res.status(400).render('register', { title: 'Create account', form, err: 'Passwords do not match' });
  const { status, data } = await call('auth', '/api/auth/register', { method: 'POST', body: { ...form, password: req.body.password } });
  if (status !== 201) return res.status(400).render('register', { title: 'Create account', form, err: data.error });
  res.cookie('token', data.token, COOKIE);
  res.redirect('/books?msg=' + enc('Welcome to LibraTrack, ' + data.user.full_name + '!'));
}));

app.post('/logout', (req, res) => { res.clearCookie('token'); res.redirect('/?msg=' + enc('You have been logged out')); });

// ---------- catalog (catalog-service + loan-service) ----------
app.get('/books', wrap(async (req, res) => {
  const q = (req.query.q || '').trim(); const category = req.query.category || ''; const page = req.query.page || 1;
  const { data } = await call('catalog', `/api/books?q=${enc(q)}&category=${enc(category)}&page=${enc(page)}`);
  res.render('books/list', { title: 'Catalog', ...data, q, category });
}));

app.get('/books/new', requireAdmin, (req, res) => res.render('books/form', { title: 'Add book', book: {}, action: '/books', errors: [] }));

app.post('/books', requireAdmin, wrap(async (req, res) => {
  const { status, data } = await call('catalog', '/api/books', { method: 'POST', body: req.body, token: req.token });
  if (status === 400) return res.status(400).render('books/form', { title: 'Add book', book: data.book, action: '/books', errors: data.errors });
  res.redirect(`/books/${data.book.id}?msg=` + enc('Book added to the catalog'));
}));

app.get('/books/:id', wrap(async (req, res) => {
  const { status, data } = await call('catalog', `/api/books/${enc(req.params.id)}`);
  if (status === 404) return notFound(res);
  let myLoan = null; let hasBorrowed = false; let err = res.locals.err;
  if (req.user) {
    try {
      const r = await call('loans', `/api/loans/me/book/${enc(req.params.id)}`, { token: req.token });
      myLoan = r.data.activeLoan; hasBorrowed = r.data.hasBorrowed;
    } catch (e) {
      // Graceful degradation: the catalog still works when loan-service is down
      if (!(e instanceof ServiceUnavailable)) throw e;
      err = 'Borrowing is temporarily unavailable. Please try again later.';
    }
  }
  const myReview = req.user ? data.reviews.find((r) => r.user_id === req.user.id) || null : null;
  res.render('books/detail', { title: data.book.title, ...data, myLoan, hasBorrowed, myReview, err });
}));

app.get('/books/:id/edit', requireAdmin, wrap(async (req, res) => {
  const { status, data } = await call('catalog', `/api/books/${enc(req.params.id)}`);
  if (status === 404) return notFound(res);
  res.render('books/form', { title: 'Edit book', book: data.book, action: `/books/${data.book.id}/edit`, errors: [] });
}));

app.post('/books/:id/edit', requireAdmin, wrap(async (req, res) => {
  const { status, data } = await call('catalog', `/api/books/${enc(req.params.id)}`, { method: 'PUT', body: req.body, token: req.token });
  if (status === 404) return notFound(res);
  if (status === 400) return res.status(400).render('books/form', { title: 'Edit book', book: data.book, action: `/books/${req.params.id}/edit`, errors: data.errors });
  res.redirect(`/books/${req.params.id}?msg=` + enc('Book updated'));
}));

app.post('/books/:id/delete', requireAdmin, wrap(async (req, res) => {
  const { status, data } = await call('catalog', `/api/books/${enc(req.params.id)}`, { method: 'DELETE', token: req.token });
  if (status !== 200) return res.redirect(`/books/${req.params.id}?err=` + enc(data.error));
  res.redirect('/books?msg=' + enc(`"${data.title}" was removed from the catalog`));
}));

app.post('/books/:id/reviews', requireLogin, wrap(async (req, res) => {
  const { status, data } = await call('catalog', `/api/books/${enc(req.params.id)}/reviews`,
    { method: 'POST', body: { rating: req.body.rating, comment: req.body.comment }, token: req.token });
  const back = `/books/${req.params.id}`;
  res.redirect(status === 201 ? back + '?msg=' + enc('Thank you for your review!') : back + '?err=' + enc(data.error));
}));

// ---------- loans (loan-service) ----------
app.get('/loans', requireLogin, wrap(async (req, res) => {
  const { data } = await call('loans', '/api/loans/me', { token: req.token });
  res.render('loans/mine', { title: 'My loans', ...data });
}));

app.post('/loans/borrow/:bookId', requireLogin, wrap(async (req, res) => {
  const { status, data } = await call('loans', '/api/loans', { method: 'POST', body: { bookId: req.params.bookId }, token: req.token });
  if (status !== 201) return res.redirect(`/books/${req.params.bookId}?err=` + enc(data.error));
  res.redirect('/loans?msg=' + enc(data.message));
}));

app.post('/loans/:id/return', requireLogin, wrap(async (req, res) => {
  const { status, data } = await call('loans', `/api/loans/${enc(req.params.id)}/return`, { method: 'POST', token: req.token });
  const dest = req.body.redirect === 'admin' ? '/admin/loans' : '/loans';
  res.redirect(dest + (status === 200 ? '?msg=' + enc(data.message) : '?err=' + enc(data.error)));
}));

// ---------- administration (API composition across all services) ----------
app.get('/admin', requireAdmin, wrap(async (req, res) => {
  const [cat, loans, users] = await Promise.all([
    call('catalog', '/api/stats', { token: req.token }),
    call('loans', '/api/stats', { token: req.token }),
    call('auth', '/api/users/stats', { token: req.token }),
  ]);
  const stats = {
    titles: cat.data.titles, copies: cat.data.copies, available: cat.data.available,
    active_loans: loans.data.active_loans, overdue: loans.data.overdue, fines_collected: loans.data.fines_collected,
    members: users.data.members,
  };
  res.render('admin/dashboard', { title: 'Admin dashboard', stats, popular: loans.data.popular, byCategory: cat.data.byCategory });
}));

app.get('/admin/loans', requireAdmin, wrap(async (req, res) => {
  const { data } = await call('loans', `/api/loans?status=${enc(req.query.status || 'active')}`, { token: req.token });
  res.render('admin/loans', { title: 'All loans', ...data });
}));

app.get('/admin/users', requireAdmin, wrap(async (req, res) => {
  const [u, l] = await Promise.all([call('auth', '/api/users', { token: req.token }), call('loans', '/api/stats', { token: req.token })]);
  const active = Object.fromEntries(l.data.activeByUser.map((a) => [a.user_id, a.n]));
  res.render('admin/users', { title: 'Users', users: u.data.users.map((x) => ({ ...x, active_loans: active[x.id] || 0 })) });
}));

app.post('/admin/users/:id/role', requireAdmin, wrap(async (req, res) => {
  const { status, data } = await call('auth', `/api/users/${enc(req.params.id)}/role`, { method: 'PATCH', body: { role: req.body.role }, token: req.token });
  res.redirect('/admin/users' + (status === 200 ? '?msg=' + enc('Role updated') : '?err=' + enc(data.error)));
}));

// New in the cloud-native version: live health of every service
app.get('/admin/system', requireAdmin, wrap(async (req, res) => {
  const checks = await Promise.all(Object.entries(SERVICES).map(async ([name, url]) => {
    const t = Date.now();
    try {
      const r = await fetch(url + '/ready', { signal: AbortSignal.timeout(2000) });
      return { name, url, ok: r.ok, ms: Date.now() - t, status: (await r.json()).status };
    } catch (e) { return { name, url, ok: false, ms: Date.now() - t, status: 'unreachable' }; }
  }));
  res.render('admin/system', { title: 'System status', checks, hostname: require('os').hostname() });
}));

app.get('/health', (req, res) => res.json({ status: 'ok', service: 'web-ui' }));
app.get('/ready', (req, res) => res.json({ status: 'ready' }));

app.use((req, res) => res.status(404).render('error', { title: 'Not found', message: 'The page you requested does not exist.' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof ServiceUnavailable) {
    return res.status(503).render('error', { title: 'Service unavailable', message: `The ${err.service} service is temporarily unavailable. Please try again in a moment.` });
  }
  console.error(err);
  res.status(500).render('error', { title: 'Error', message: 'Something went wrong. Please try again.' });
});

const PORT = Number(process.env.PORT || 3000);
const server = app.listen(PORT, () => console.log(`web-ui listening on ${PORT}`, SERVICES));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
