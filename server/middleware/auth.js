/**
 * Auth middleware — protects routes that need a logged-in user.
 *
 * The frontend sends `Authorization: Bearer <token>`. We verify the JWT with
 * JWT_SECRET, check that the user still exists, and attach `req.userId` so
 * every task query can be scoped to that user.
 */

const jwt = require('jsonwebtoken');
const User = require('../models/User');

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');

  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ message: 'Please log in to continue.' });
  }

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(payload.sub).select('_id');
    if (!user) {
      return res.status(401).json({ message: 'Your session is no longer valid. Please log in again.' });
    }
    req.userId = user._id.toString();
    return next();
  } catch (error) {
    // Covers expired/tampered tokens and a missing JWT_SECRET configuration.
    return res.status(401).json({ message: 'Your session has expired. Please log in again.' });
  }
}

module.exports = requireAuth;
