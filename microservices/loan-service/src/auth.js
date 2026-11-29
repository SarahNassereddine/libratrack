// Stateless authentication: every service verifies the JWT issued by auth-service
// with the shared secret, so no session store or call to auth-service is needed.
const jwt = require('jsonwebtoken');

const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const INTERNAL_TOKEN = process.env.INTERNAL_TOKEN || 'dev-internal-token';

function readUser(req, res, next) {
  const h = req.headers.authorization || '';
  req.user = null;
  if (h.startsWith('Bearer ')) {
    try { req.user = jwt.verify(h.slice(7), SECRET); } catch (_) { /* invalid/expired token */ }
  }
  next();
}
const requireAuth = (req, res, next) => (req.user ? next() : res.status(401).json({ error: 'Authentication required' }));
const requireAdmin = (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Administrators only' });
  next();
};
// Internal endpoints may only be called by other services
const requireService = (req, res, next) =>
  (req.headers['x-service-token'] === INTERNAL_TOKEN ? next() : res.status(403).json({ error: 'Internal endpoint' }));

module.exports = { SECRET, INTERNAL_TOKEN, readUser, requireAuth, requireAdmin, requireService };
