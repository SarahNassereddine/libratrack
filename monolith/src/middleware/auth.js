// JWT stored in an httpOnly cookie identifies the logged-in user.
const jwt = require('jsonwebtoken');

const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';

function signUser(user) {
  return jwt.sign({ id: user.id, name: user.full_name, email: user.email, role: user.role }, SECRET, { expiresIn: '8h' });
}

// Makes `req.user` and `res.locals.user` available on every request (or null)
function loadUser(req, res, next) {
  const token = req.cookies && req.cookies.token;
  req.user = null;
  if (token) {
    try { req.user = jwt.verify(token, SECRET); } catch (_) { res.clearCookie('token'); }
  }
  res.locals.user = req.user;
  res.locals.msg = req.query.msg || null;
  res.locals.err = req.query.err || null;
  res.locals.path = req.path;
  next();
}

function requireLogin(req, res, next) {
  if (!req.user) return res.redirect('/login?err=' + encodeURIComponent('Please log in first') + '&next=' + encodeURIComponent(req.originalUrl));
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) return requireLogin(req, res, next);
  if (req.user.role !== 'admin') return res.status(403).render('error', { title: 'Forbidden', message: 'Administrators only.' });
  next();
}

module.exports = { signUser, loadUser, requireLogin, requireAdmin };
