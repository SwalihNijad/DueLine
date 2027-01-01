/**
 * Task routes — /api/tasks (every route requires a valid Bearer token).
 *
 *   GET    /      list the logged-in user's tasks
 *   POST   /      create a task
 *   PUT    /:id   update a task (partial updates are allowed)
 *   DELETE /:id   delete a task
 *
 * Security rule: every query includes `userId: req.userId`, so one student can
 * never read, change, or delete another student's tasks. Asking for someone
 * else's task ID simply returns 404, which does not reveal that it exists.
 */

const express = require('express');
const mongoose = require('mongoose');
const Task = require('../models/Task');
const requireAuth = require('../middleware/auth');
const asyncHandler = require('../middleware/asyncHandler');

const { CATEGORIES, PRIORITIES } = Task;
const MAX_LINKS = 50;

const router = express.Router();

// Every route below this line needs `Authorization: Bearer <token>`.
router.use(requireAuth);

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  error.expose = true;
  return error;
}

function readBody(req) {
  return req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
}

function parseDate(value, label) {
  if (value === undefined || value === null || value === '') return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw httpError(400, `${label} must be a valid date.`);
  return date;
}

/**
 * Keep only clean `{ label, url }` pairs with http/https URLs. Invalid or
 * dangerous links (for example `javascript:`) are dropped instead of saved.
 */
function sanitizeLinks(value) {
  if (!Array.isArray(value)) return [];
  const links = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const rawUrl = String(raw.url ?? '').trim();
    if (!rawUrl) continue;

    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;

    const label = String(raw.label ?? '').trim().slice(0, 120) || parsed.hostname.replace(/^www\./, '');
    links.push({ label, url: parsed.href });
    if (links.length >= MAX_LINKS) break;
  }
  return links;
}

/**
 * Copy allowed fields from the request body onto a Task document.
 * With `partial: true` (PUT), only fields present in the body change.
 */
function applyTaskInput(task, body, { partial }) {
  const has = (key) => Object.prototype.hasOwnProperty.call(body, key);

  if (!partial || has('title')) {
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title) throw httpError(400, 'A task needs a title.');
    task.title = title;
  }

  if (!partial || has('subject')) {
    const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
    if (!subject) throw httpError(400, 'A task needs a subject.');
    task.subject = subject;
  }

  if (has('category')) {
    if (!CATEGORIES.includes(body.category)) {
      throw httpError(400, `Category must be one of: ${CATEGORIES.join(', ')}.`);
    }
    task.category = body.category;
  } else if (!partial) {
    task.category = 'Other';
  }

  if (has('priority')) {
    if (!PRIORITIES.includes(body.priority)) {
      throw httpError(400, 'Priority must be high, medium, or low.');
    }
    task.priority = body.priority;
  } else if (!partial) {
    task.priority = 'medium';
  }

  if (!partial || has('announcedDate')) {
    const announced = parseDate(body.announcedDate, 'Announced date');
    if (!announced) {
      if (partial) throw httpError(400, 'Announced date is required.');
      task.announcedDate = new Date();
    } else {
      task.announcedDate = announced;
    }
  }

  if (!partial || has('dueDate')) {
    const due = parseDate(body.dueDate, 'Deadline');
    if (!due) throw httpError(400, 'A deadline is required.');
    task.dueDate = due;
  }

  if (has('completed')) task.completed = Boolean(body.completed);
  if (has('notes')) task.notes = typeof body.notes === 'string' ? body.notes : '';
  if (has('links')) task.links = sanitizeLinks(body.links);
}

/* -------------------------------------------------------------------------- */
/* GET /api/tasks                                                             */
/* -------------------------------------------------------------------------- */
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const tasks = await Task.find({ userId: req.userId }).sort({ createdAt: -1 });
    res.json({ tasks: tasks.map((task) => task.toJSON()) });
  })
);

/* -------------------------------------------------------------------------- */
/* POST /api/tasks                                                            */
/* -------------------------------------------------------------------------- */
router.post(
  '/',
  asyncHandler(async (req, res) => {
    const task = new Task({ userId: req.userId });
    applyTaskInput(task, readBody(req), { partial: false });
    await task.save();
    res.status(201).json({ task: task.toJSON() });
  })
);

/* -------------------------------------------------------------------------- */
/* PUT /api/tasks/:id                                                         */
/* -------------------------------------------------------------------------- */
router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Task not found.');

    const task = await Task.findOne({ _id: id, userId: req.userId });
    if (!task) throw httpError(404, 'Task not found.');

    applyTaskInput(task, readBody(req), { partial: true });
    await task.save();
    res.json({ task: task.toJSON() });
  })
);

/* -------------------------------------------------------------------------- */
/* DELETE /api/tasks/:id                                                      */
/* -------------------------------------------------------------------------- */
router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Task not found.');

    const deleted = await Task.findOneAndDelete({ _id: id, userId: req.userId });
    if (!deleted) throw httpError(404, 'Task not found.');

    res.json({ ok: true, id });
  })
);

module.exports = router;
