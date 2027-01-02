/**
 * DueLine API — Express + MongoDB backend.
 *
 * Reads configuration from `server/.env` (loaded with an explicit path so it
 * works whether you run `npm start` inside `server/` or `node server/index.js`
 * from the project root):
 *
 *   MONGO_URI   MongoDB connection string (Atlas M0 or local MongoDB)
 *   JWT_SECRET  long random secret used to sign login tokens
 *   PORT        port to listen on (default 5000)
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');

const authRoutes = require('./routes/auth');
const taskRoutes = require('./routes/tasks');

const DEFAULT_PORT = 5000;

function createApp() {
  const app = express();

  // Allow the static frontend (any origin/port) to call this API, including
  // the Authorization header on preflight requests.
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'DueLine API',
      database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
      time: new Date().toISOString(),
    });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/tasks', taskRoutes);

  // Unknown API routes return JSON instead of Express's default HTML page.
  app.use((req, res) => {
    res.status(404).json({ message: `Route not found: ${req.method} ${req.originalUrl}` });
  });

  // Central error handler: turns validation / duplicate-key / JSON errors into
  // small, readable JSON responses the frontend can show inline.
  // eslint-disable-next-line no-unused-vars
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);

    if (error.type === 'entity.parse.failed') {
      return res.status(400).json({ message: 'Request body must be valid JSON.' });
    }
    if (error.name === 'ValidationError') {
      const first = Object.values(error.errors || {})[0];
      return res.status(400).json({ message: first?.message || 'Validation failed.' });
    }
    if (error.name === 'CastError') {
      return res.status(400).json({ message: 'That value is not valid.' });
    }
    if (error.code === 11000) {
      return res.status(409).json({ message: 'An account with this email already exists. Try logging in.' });
    }

    const status = Number(error.status) || 500;
    if (status >= 500) console.error('DueLine API error:', error);
    return res.status(status).json({
      message: error.expose && error.message ? error.message : 'Something went wrong on the server. Please try again.',
    });
  });

  return app;
}

async function start() {
  const mongoUri = process.env.MONGO_URI;
  const jwtSecret = process.env.JWT_SECRET;

  if (!mongoUri) {
    console.error('Missing MONGO_URI. Copy server/.env.example to server/.env and add your MongoDB connection string.');
    process.exit(1);
  }
  if (!jwtSecret) {
    console.error('Missing JWT_SECRET. Add a long random string to server/.env before starting.');
    process.exit(1);
  }

  const port = Number(process.env.PORT) || DEFAULT_PORT;

  try {
    await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10000 });
    console.log('MongoDB connected.');
  } catch (error) {
    console.error('Could not connect to MongoDB:', error.message);
    process.exit(1);
  }

  const app = createApp();
  return app.listen(port, () => {
    console.log(`DueLine API listening on http://localhost:${port}`);
    console.log(`Health check: http://localhost:${port}/api/health`);
  });
}

if (require.main === module) {
  start();
}

module.exports = { createApp, start };
