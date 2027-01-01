/**
 * scheduler.js — pure scheduling logic for DueLine.
 *
 * Rules for this file:
 *   1. NO DOM code, NO localStorage, NO IndexedDB, NO network.
 *   2. Every function is deterministic when `now` is passed in.
 *   3. Keep it small enough to explain line by line.
 */

export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** Urgency thresholds (see README): red <= 2 days, amber <= 4 days, green > 4 days. */
export const URGENT_HOURS = 48;
export const WARNING_HOURS = 96;

export const CATEGORIES = ['Assignment', 'Lab Exam', 'Internal', 'Project', 'Other'];
export const PRIORITIES = ['high', 'medium', 'low'];

/**
 * Convert a date value (Date, ISO string or timestamp) into milliseconds.
 * Returns NaN when the value is missing or not a real date.
 */
function toMilliseconds(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') return new Date(value).getTime();
  return Number.NaN;
}

/** Keep a number inside [min, max]. */
export function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/**
 * Turn a remaining-milliseconds value into a short, human countdown.
 * Examples: "2d 14h left", "5h 20m left", "Overdue by 5h", "Completed".
 */
export function formatCountdown(remainingMs, completed = false) {
  if (completed) return 'Completed';

  const overdue = remainingMs < 0;
  const totalMinutes = Math.floor(Math.abs(remainingMs) / MINUTE_MS);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;

  let amount;
  if (overdue) {
    if (days > 0) amount = `${days}d ${hours}h`;
    else if (hours > 0) amount = minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
    else amount = minutes > 0 ? `${minutes}m` : 'less than 1m';
    return `Overdue by ${amount}`;
  }

  if (days > 0) return `${days}d ${hours}h left`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m left` : `${hours}h left`;
  if (remainingMs > 0 && minutes === 0) return 'Less than 1m left';
  return `${minutes}m left`;
}

/**
 * getTaskTimeline(task, now)
 * --------------------------
 * Describes where a task sits between its announced date and its deadline.
 *
 * @param {object} task  Needs at least { deadline }; optional { announcedAt, completed }
 * @param {Date|string|number} [now=new Date()]  Injectable clock for tests.
 * @returns {{
 *   announcedAt: Date, deadline: Date, now: Date,
 *   totalMs: number, elapsedMs: number, remainingMs: number,
 *   progressPercent: number, overdue: boolean, completed: boolean,
 *   urgency: 'safe'|'warning'|'critical'|'done',
 *   daysLeft: number, hoursLeft: number, minutesLeft: number,
 *   overdueDays: number, overdueHours: number, overdueMinutes: number,
 *   countdownLabel: string
 * }}
 */
export function getTaskTimeline(task, now = new Date()) {
  if (!task || typeof task !== 'object') {
    throw new TypeError('getTaskTimeline expects a task object.');
  }

  const nowMs = toMilliseconds(now);
  const deadlineMs = toMilliseconds(task.deadline);
  if (!Number.isFinite(nowMs)) throw new TypeError('`now` must be a valid date.');
  if (!Number.isFinite(deadlineMs)) throw new TypeError('Task deadline must be a valid date.');

  // If a task has no usable announced date, treat "now" as the announcement.
  let announcedMs = toMilliseconds(task.announcedAt);
  if (!Number.isFinite(announcedMs)) announcedMs = nowMs;

  const completed = Boolean(task.completed);
  const totalMs = Math.max(0, deadlineMs - announcedMs);
  const remainingMs = deadlineMs - nowMs;

  // Progress is clamped so a task can never show -20% or 140%.
  let progressPercent;
  if (totalMs === 0) {
    progressPercent = nowMs >= deadlineMs ? 100 : 0;
  } else {
    progressPercent = clamp(((nowMs - announcedMs) / totalMs) * 100, 0, 100);
  }
  // Round to one decimal place so inline styles stay tidy and tests stay stable.
  progressPercent = Math.round(progressPercent * 10) / 10;

  const overdue = !completed && remainingMs < 0;

  let urgency;
  if (completed) urgency = 'done';
  else if (overdue || remainingMs <= URGENT_HOURS * HOUR_MS) urgency = 'critical';
  else if (remainingMs <= WARNING_HOURS * HOUR_MS) urgency = 'warning';
  else urgency = 'safe';

  // "Left" figures describe the size of the gap. Use `overdue` to know the direction.
  const absRemaining = Math.abs(remainingMs);
  const leftMinutes = Math.floor(absRemaining / MINUTE_MS);
  const leftDays = Math.floor(leftMinutes / (24 * 60));
  const leftHours = Math.floor((leftMinutes % (24 * 60)) / 60);
  const leftMinutesOnly = leftMinutes % 60;

  const overdueDays = overdue ? leftDays : 0;
  const overdueHours = overdue ? leftHours : 0;
  const overdueMinutes = overdue ? leftMinutesOnly : 0;

  return {
    announcedAt: new Date(announcedMs),
    deadline: new Date(deadlineMs),
    now: new Date(nowMs),
    totalMs,
    elapsedMs: Math.max(0, Math.min(nowMs - announcedMs, totalMs)),
    remainingMs,
    progressPercent,
    overdue,
    completed,
    urgency,
    daysLeft: leftDays,
    hoursLeft: leftHours,
    minutesLeft: leftMinutesOnly,
    overdueDays,
    overdueHours,
    overdueMinutes,
    countdownLabel: formatCountdown(remainingMs, completed),
  };
}

/**
 * detectCrunchWindows(tasks, windowHours = 48)
 * -------------------------------------------
 * A "crunch window" exists when two or more ACTIVE (not completed) tasks
 * have deadlines within `windowHours` of each other.
 *
 * Example: deadlines at +10h and +30h are 20 hours apart, so both task IDs
 * are returned. Three deadlines at +10h, +55h and +100h form two overlapping
 * close pairs, so all three IDs are returned.
 *
 * @param {Array<object>} tasks
 * @param {number} [windowHours=48]
 * @returns {Set<string>} IDs of tasks that belong to at least one crunch pair.
 */
export function detectCrunchWindows(tasks, windowHours = URGENT_HOURS) {
  if (!Array.isArray(tasks)) return new Set();
  const windowMs = Number(windowHours) * HOUR_MS;
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new RangeError('windowHours must be a positive number.');
  }

  // Keep only active tasks with valid deadlines, sorted soonest first.
  const active = tasks
    .filter((task) => task && !task.completed && Number.isFinite(toMilliseconds(task.deadline)))
    .map((task) => ({ id: task.id, time: toMilliseconds(task.deadline) }))
    .sort((a, b) => a.time - b.time);

  const crunchIds = new Set();

  // Compare every task with the later tasks. Once the gap is too large,
  // later tasks will be even further away, so we can stop the inner loop.
  for (let i = 0; i < active.length; i += 1) {
    for (let j = i + 1; j < active.length; j += 1) {
      if (active[j].time - active[i].time > windowMs) break;
      crunchIds.add(active[i].id);
      crunchIds.add(active[j].id);
    }
  }

  return crunchIds;
}

/**
 * getUrgentTasks(tasks, now = new Date(), windowHours = 48)
 * --------------------------------------------------------
 * Active tasks that are already overdue OR due within the next `windowHours`.
 * Used by the dashboard alert banner and browser notifications.
 */
export function getUrgentTasks(tasks, now = new Date(), windowHours = URGENT_HOURS) {
  if (!Array.isArray(tasks)) return [];
  const nowMs = toMilliseconds(now);
  if (!Number.isFinite(nowMs)) throw new TypeError('`now` must be a valid date.');
  const limitMs = Number(windowHours) * HOUR_MS;
  if (!Number.isFinite(limitMs) || limitMs < 0) {
    throw new RangeError('windowHours must be zero or a positive number.');
  }

  return tasks
    .filter((task) => {
      if (!task || task.completed) return false;
      const deadlineMs = toMilliseconds(task.deadline);
      if (!Number.isFinite(deadlineMs)) return false;
      const remainingMs = deadlineMs - nowMs;
      return remainingMs < 0 || remainingMs <= limitMs;
    })
    .sort((a, b) => toMilliseconds(a.deadline) - toMilliseconds(b.deadline));
}

/** The seven phases used for long tasks, from first day to final day. */
const LONG_PLAN = [
  { title: 'Understand & outline', detail: 'Read the brief, list every deliverable, and break the work into small steps.' },
  { title: 'Gather materials & examples', detail: 'Collect notes, references, and solved examples you will need before you start.' },
  { title: 'Draft your approach', detail: 'Sketch the structure or algorithm so you are not figuring it out while writing.' },
  { title: 'Build the main deliverable', detail: 'Complete the biggest and most important part while you still have buffer time.' },
  { title: 'Finish the remaining parts', detail: 'Close the gaps: diagrams, edge cases, citations, and anything marked in the rubric.' },
  { title: 'Review, test & polish', detail: 'Re-read the brief, test your work, and fix mistakes you can still catch.' },
  { title: 'Final review & submission', detail: 'Proofread, name your files clearly, and submit with time to spare.' },
];

/** Short-plan steps for day 2..(n-1) of tasks with 2–7 days left. */
const SHORT_MIDDLE_PLANS = {
  0: [],
  1: ['Build the main deliverable'],
  2: ['Gather & draft', 'Build & refine'],
  3: ['Gather & draft', 'Build the main deliverable', 'Complete & refine'],
  4: ['Gather & draft', 'Outline your answer', 'Build the main deliverable', 'Complete & refine'],
  5: ['Gather & draft', 'Outline your answer', 'Build the main deliverable', 'Complete & refine', 'Full review & polish'],
};

const MIDDLE_DETAILS = {
  'Gather & draft': 'Collect your notes and references, then write a rough first version without worrying about polish.',
  'Outline your answer': 'Turn the brief into a clear structure: headings, steps, or a plan for each requirement.',
  'Build the main deliverable': 'Do the heaviest piece of work today in one or two focused blocks.',
  'Build & refine': 'Create a complete first version, then improve the weakest section before you stop.',
  'Complete & refine': 'Finish the remaining sections and tidy the details against the rubric.',
  'Full review & polish': 'Test, proofread, format, and fix anything that could cost marks.',
};

/**
 * generateMilestones(daysLeft)
 * ----------------------------
 * Turns a number of remaining days into a simple, executable study plan.
 *
 * - 0 days (due now / overdue): one "submit what you have" step.
 * - 1 day: two focused steps for today.
 * - 2–7 days: a step for every day, ending with final review & submission.
 * - 8+ days: seven phases spread evenly across the available days.
 *
 * @param {number} daysLeft
 * @returns {Array<{day: number, title: string, detail: string}>}
 */
export function generateMilestones(daysLeft) {
  const numeric = Number(daysLeft);
  const days = Number.isFinite(numeric) ? Math.max(0, Math.floor(numeric)) : 0;

  if (days === 0) {
    return [{
      day: 0,
      title: 'Deadline reached',
      detail: 'Tidy your final files, submit what you have right now, and tell your teacher early if something is blocking you.',
    }];
  }

  if (days === 1) {
    return [
      {
        day: 1,
        title: 'Finish the core work',
        detail: 'Use one focused block to complete the main deliverable, then check it against the brief.',
      },
      {
        day: 1,
        title: 'Final review & submission',
        detail: 'Proofread, name your files clearly, and submit at least two hours before the deadline.',
      },
    ];
  }

  if (days <= 7) {
    const middle = SHORT_MIDDLE_PLANS[days - 2] || [];
    const milestones = [
      {
        day: 1,
        title: 'Understand & outline',
        detail: 'Read the brief, list every deliverable, and split the work into small steps.',
      },
      ...middle.map((title, index) => ({
        day: index + 2,
        title,
        detail: MIDDLE_DETAILS[title] || 'Make steady progress on the next part of the task.',
      })),
      {
        day: days,
        title: 'Final review & submission',
        detail: 'Check against the rubric, proofread, and submit with buffer before the deadline.',
      },
    ];
    return milestones;
  }

  // For 8+ days, spread the seven phases evenly from day 1 to the final day.
  // The gap between targets is (days - 1) / 6, which is > 1 when days >= 8,
  // so rounding always produces strictly increasing days.
  const targetDays = Array.from({ length: 7 }, (_, step) =>
    Math.round(1 + ((days - 1) * step) / 6)
  );

  return LONG_PLAN.map((phase, index) => ({
    day: targetDays[index],
    title: phase.title,
    detail: phase.detail,
  }));
}
