// LibraTrack - monolithic entry point. One process, one codebase, one database.
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const morgan = require('morgan');
const db = require('./db');
const migrate = require('./migrate');
const { loadUser } = require('./middleware/auth');

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));

app.use(morgan('dev'));
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(loadUser);

app.locals.fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '-');
app.locals.stars = (n) => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n));

app.get('/', async (req, res, next) => {
  try {
    const { rows: latest } = await db.query('SELECT * FROM books ORDER BY created_at DESC, id DESC LIMIT 4');
    const counts = (await db.query('SELECT COUNT(*)::int AS titles, COALESCE(SUM(available_copies),0)::int AS available FROM books')).rows[0];
    res.render('index', { title: 'Welcome', latest, counts });
  } catch (e) { next(e); }
});

app.get('/health', async (req, res) => {
  try { await db.query('SELECT 1'); res.json({ status: 'ok' }); } catch (e) { res.status(503).json({ status: 'db-down' }); }
});

app.use('/', require('./routes/auth'));
app.use('/books', require('./routes/books'));
app.use('/loans', require('./routes/loans'));
app.use('/admin', require('./routes/admin'));

app.use((req, res) => res.status(404).render('error', { title: 'Not found', message: 'The page you requested does not exist.' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).render('error', { title: 'Error', message: 'Something went wrong. Please try again.' });
});

const PORT = Number(process.env.PORT || 3000);
migrate()
  .then(() => app.listen(PORT, () => console.log(`LibraTrack monolith listening on http://localhost:${PORT}`)))
  .catch((e) => { console.error('Startup failed:', e.message); process.exit(1); });
