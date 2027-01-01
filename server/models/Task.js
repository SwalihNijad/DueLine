/**
 * Task model — one deadline that belongs to exactly one user.
 *
 * API field names use "date" (`announcedDate`, `dueDate`) while the frontend
 * keeps its original names (`announcedAt`, `deadline`). `src/storage.js` maps
 * between the two so the existing UI and scheduler stay unchanged.
 */

const mongoose = require('mongoose');

const CATEGORIES = ['Assignment', 'Lab Exam', 'Internal', 'Project', 'Other'];
const PRIORITIES = ['high', 'medium', 'low'];

/** Only http(s) URLs are accepted, both here and in the frontend. */
function isHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const linkSchema = new mongoose.Schema(
  {
    label: {
      type: String,
      trim: true,
      maxlength: [120, 'Link label must be 120 characters or fewer.'],
      default: '',
    },
    url: {
      type: String,
      required: [true, 'Link URL is required.'],
      trim: true,
      maxlength: [2048, 'Link URL is too long.'],
      validate: {
        validator: isHttpUrl,
        message: 'Only http and https links are allowed.',
      },
    },
  },
  { _id: false }
);

const taskSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: [true, 'A task needs a title.'],
      trim: true,
      maxlength: [160, 'Title must be 160 characters or fewer.'],
    },
    subject: {
      type: String,
      required: [true, 'A task needs a subject.'],
      trim: true,
      maxlength: [80, 'Subject must be 80 characters or fewer.'],
    },
    category: {
      type: String,
      enum: { values: CATEGORIES, message: 'Unknown task category.' },
      default: 'Other',
    },
    priority: {
      type: String,
      enum: { values: PRIORITIES, message: 'Priority must be high, medium, or low.' },
      default: 'medium',
    },
    announcedDate: {
      type: Date,
      required: [true, 'An announced date is required.'],
      default: Date.now,
    },
    dueDate: {
      type: Date,
      required: [true, 'A deadline is required.'],
    },
    completed: {
      type: Boolean,
      default: false,
    },
    notes: {
      type: String,
      default: '',
      maxlength: [20000, 'Notes must be 20,000 characters or fewer.'],
    },
    links: {
      type: [linkSchema],
      default: [],
    },
  },
  { timestamps: true }
);

// The dashboard and calendar ask for a user's tasks ordered by due date, while
// the list endpoint returns newest-created first. A compound index helps both.
taskSchema.index({ userId: 1, dueDate: 1 });
taskSchema.index({ userId: 1, createdAt: -1 });

// Expose `id` instead of Mongo's `_id` in JSON responses, and hide bookkeeping
// fields the frontend does not need.
taskSchema.set('toJSON', {
  transform: (_document, returned) => {
    returned.id = returned._id.toString();
    delete returned._id;
    delete returned.__v;
    return returned;
  },
});

module.exports = mongoose.model('Task', taskSchema);
module.exports.CATEGORIES = CATEGORIES;
module.exports.PRIORITIES = PRIORITIES;
module.exports.isHttpUrl = isHttpUrl;
