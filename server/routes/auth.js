/**
 * Auth routes — /api/auth
 *
 *   POST /register  create an account, return { token, user }
 *   POST /login     verify email + password, return { token, user }
 *   GET  /me        protected; return the profile for the Bearer token
 *
 * Passwords are hashed with bcryptjs before they touch the database. The
 * plain password is never stored and never returned.
 */

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const requireAuth = require('../middleware/auth');
const asyncHandler = require('../middleware/asyncHandler');

const router = express.Router();

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SEMESTERS = ['1', '2', '3', '4', '5', '6', '7', '8'];
const BCRYPT_ROUNDS = 10;
const TOKEN_LIFETIME = '7d';

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  error.expose = true;
  return error;
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Create a signed JWT whose subject is the user's Mongo _id. */
function signToken(user) {
  return jwt.sign({ sub: user._id.toString() }, process.env.JWT_SECRET, {
    expiresIn: TOKEN_LIFETIME,
  });
}

/* -------------------------------------------------------------------------- */
/* POST /api/auth/register                                                    */
/* -------------------------------------------------------------------------- */
router.post(
  '/register',
  asyncHandler(async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const name = cleanText(body.name);
    const email = cleanText(body.email).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const semester = cleanText(body.semester);
    const section = cleanText(body.section);

    if (!name) throw httpError(400, 'Please enter your name.');
    if (name.length > 80) throw httpError(400, 'Name must be 80 characters or fewer.');
    if (!email) throw httpError(400, 'Please enter your email address.');
    if (!EMAIL_PATTERN.test(email)) throw httpError(400, 'Please enter a valid email address.');
    if (!password) throw httpError(400, 'Please choose a password.');
    if (password.length < 6) throw httpError(400, 'Password must be at least 6 characters long.');
    if (password.length > 128) throw httpError(400, 'Password must be 128 characters or fewer.');
    if (!SEMESTERS.includes(semester)) throw httpError(400, 'Semester must be between 1 and 8.');
    if (!section) throw httpError(400, 'Please enter your section, for example "A".');
    if (section.length > 10) throw httpError(400, 'Section must be 10 characters or fewer.');

    const existing = await User.findOne({ email });
    if (existing) throw httpError(409, 'An account with this email already exists. Try logging in.');

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const user = await User.create({ name, email, passwordHash, semester, section });

    res.status(201).json({ token: signToken(user), user: user.toPublic() });
  })
);

/* -------------------------------------------------------------------------- */
/* POST /api/auth/login                                                       */
/* -------------------------------------------------------------------------- */
router.post(
  '/login',
  asyncHandler(async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const email = cleanText(body.email).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';

    if (!email || !password) throw httpError(400, 'Email and password are required.');

    // passwordHash is `select: false` in the schema, so ask for it explicitly.
    const user = await User.findOne({ email }).select('+passwordHash');
    if (!user) throw httpError(401, 'Invalid email or password.');

    const passwordMatches = await bcrypt.compare(password, user.passwordHash);
    if (!passwordMatches) throw httpError(401, 'Invalid email or password.');

    res.json({ token: signToken(user), user: user.toPublic() });
  })
);

/* -------------------------------------------------------------------------- */
/* GET /api/auth/me (protected)                                               */
/* -------------------------------------------------------------------------- */
router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.userId);
    if (!user) throw httpError(401, 'Your session is no longer valid. Please log in again.');
    res.json({ user: user.toPublic() });
  })
);

module.exports = router;
