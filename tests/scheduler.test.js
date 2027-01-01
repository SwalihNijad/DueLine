import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DAY_MS,
  HOUR_MS,
  getTaskTimeline,
  detectCrunchWindows,
  generateMilestones,
  getUrgentTasks,
} from '../src/scheduler.js';

/** Small helper: build a task with a fixed announced date and deadline. */
function makeTask(overrides = {}) {
  return {
    id: 'task-1',
    title: 'Sample task',
    announcedAt: '2026-01-01T00:00:00.000Z',
    deadline: '2026-01-05T00:00:00.000Z',
    completed: false,
    ...overrides,
  };
}

test('getTaskTimeline computes progress, countdowns, and every urgency band', () => {
  // 96 hours total (1 Jan -> 5 Jan). At 2 Jan 12:00, 36h have passed (37.5%).
  const warning = getTaskTimeline(makeTask(), '2026-01-02T12:00:00.000Z');
  assert.equal(warning.progressPercent, 37.5);
  assert.equal(warning.urgency, 'warning');
  assert.equal(warning.overdue, false);
  assert.equal(warning.remainingMs, 60 * HOUR_MS);
  assert.equal(warning.daysLeft, 2);
  assert.equal(warning.hoursLeft, 12);
  assert.equal(warning.countdownLabel, '2d 12h left');

  // 36 hours before the deadline: 48h boundary is critical (red).
  const boundary = getTaskTimeline(makeTask(), '2026-01-03T00:00:00.000Z');
  assert.equal(boundary.remainingMs, 48 * HOUR_MS);
  assert.equal(boundary.urgency, 'critical');
  assert.equal(boundary.countdownLabel, '2d 0h left');

  // Less than 24h left: hours + minutes are shown.
  const hoursLeft = getTaskTimeline(makeTask(), '2026-01-04T05:30:00.000Z');
  assert.equal(hoursLeft.urgency, 'critical');
  assert.equal(hoursLeft.countdownLabel, '18h 30m left');

  // After the deadline: progress is clamped to 100 and the label shows the overrun.
  const overdue = getTaskTimeline(makeTask(), '2026-01-05T05:00:00.000Z');
  assert.equal(overdue.overdue, true);
  assert.equal(overdue.urgency, 'critical');
  assert.equal(overdue.progressPercent, 100);
  assert.equal(overdue.remainingMs, -5 * HOUR_MS);
  assert.equal(overdue.overdueHours, 5);
  assert.equal(overdue.countdownLabel, 'Overdue by 5h');

  const overdueMinutes = getTaskTimeline(makeTask(), '2026-01-05T00:45:00.000Z');
  assert.equal(overdueMinutes.countdownLabel, 'Overdue by 45m');
  assert.equal(overdueMinutes.overdueMinutes, 45);

  // Completed tasks are always "done", even if their deadline has passed.
  const done = getTaskTimeline(makeTask({ completed: true }), '2026-01-08T00:00:00.000Z');
  assert.equal(done.urgency, 'done');
  assert.equal(done.overdue, false);
  assert.equal(done.countdownLabel, 'Completed');

  // Before the announced date and after the deadline, progress stays inside 0–100.
  const before = getTaskTimeline(makeTask(), '2025-12-30T00:00:00.000Z');
  assert.equal(before.progressPercent, 0);
  assert.equal(before.urgency, 'safe');
  const longAfter = getTaskTimeline(makeTask(), '2026-01-20T00:00:00.000Z');
  assert.equal(longAfter.progressPercent, 100);
});

test('getTaskTimeline uses the exact 4-day warning boundary and rejects bad input', () => {
  // 9-day window: 1 Jan -> 10 Jan. At 6 Jan 00:00 exactly 96h (4 days) remain.
  const task = makeTask({ deadline: '2026-01-10T00:00:00.000Z' });

  const safe = getTaskTimeline(task, '2026-01-05T00:00:00.000Z'); // 5 days left
  assert.equal(safe.urgency, 'safe');

  const warningBoundary = getTaskTimeline(task, '2026-01-06T00:00:00.000Z'); // 4 days left
  assert.equal(warningBoundary.urgency, 'warning');
  assert.equal(warningBoundary.remainingMs, 4 * DAY_MS);

  assert.throws(() => getTaskTimeline(makeTask({ deadline: 'not-a-date' }), new Date()), TypeError);
  assert.throws(() => getTaskTimeline(null, new Date()), TypeError);
});

test('detectCrunchWindows flags only active tasks that belong to a close pair', () => {
  const base = Date.parse('2026-03-01T00:00:00.000Z');
  const at = (hours) => new Date(base + hours * HOUR_MS).toISOString();

  const tasks = [
    { id: 'a', deadline: at(10), completed: false }, // 20h apart from b -> crunch
    { id: 'b', deadline: at(30), completed: false }, // 70h apart from c -> no default crunch
    { id: 'c', deadline: at(100), completed: false },
    { id: 'done', deadline: at(20), completed: true }, // completed tasks never count
  ];

  // Default window is 48 hours.
  assert.deepEqual([...detectCrunchWindows(tasks)].sort(), ['a', 'b']);

  // A 72-hour window now pulls in b + c as well.
  assert.deepEqual([...detectCrunchWindows(tasks, 72)].sort(), ['a', 'b', 'c']);

  // Chain: 0h, 40h, 80h. Each end is paired through the middle task.
  const chain = [
    { id: 'first', deadline: at(0), completed: false },
    { id: 'middle', deadline: at(40), completed: false },
    { id: 'last', deadline: at(80), completed: false },
  ];
  assert.deepEqual([...detectCrunchWindows(chain)].sort(), ['first', 'last', 'middle']);

  // No pairs, no crunch.
  assert.equal(detectCrunchWindows([{ id: 'solo', deadline: at(10), completed: false }]).size, 0);
  assert.equal(detectCrunchWindows([]).size, 0);
  assert.throws(() => detectCrunchWindows(tasks, 0), RangeError);
});

test('generateMilestones builds ordered plans that end on the deadline day', () => {
  const dueNow = generateMilestones(0);
  assert.equal(dueNow.length, 1);
  assert.equal(dueNow[0].day, 0);
  assert.match(dueNow[0].title, /Deadline reached/i);

  // Negative and invalid inputs are treated as "due now".
  assert.equal(generateMilestones(-4)[0].day, 0);
  assert.equal(generateMilestones('abc')[0].day, 0);

  // One day left: two actionable steps for the same day.
  const oneDay = generateMilestones(1);
  assert.equal(oneDay.length, 2);
  assert.ok(oneDay.every((step) => step.day === 1));

  // 2–7 days: one milestone per day, strictly increasing, final day included.
  for (let days = 2; days <= 7; days += 1) {
    const plan = generateMilestones(days);
    assert.equal(plan.length, days, `${days}-day plan should have ${days} steps`);
    assert.equal(plan[0].day, 1);
    assert.equal(plan.at(-1).day, days);
    assert.match(plan.at(-1).title, /Final review/i);
    for (let i = 1; i < plan.length; i += 1) {
      assert.ok(plan[i].day > plan[i - 1].day, 'days must increase');
      assert.ok(plan[i].title.length > 0);
      assert.ok(plan[i].detail.length > 0);
    }
  }

  // 8+ days: seven phases spread across the remaining days.
  for (const days of [8, 10, 14, 30, 100]) {
    const plan = generateMilestones(days);
    assert.equal(plan.length, 7);
    assert.equal(plan[0].day, 1);
    assert.equal(plan.at(-1).day, days);
    assert.match(plan.at(-1).title, /Final review/i);
    for (let i = 1; i < plan.length; i += 1) {
      assert.ok(plan[i].day > plan[i - 1].day, `days must strictly increase for ${days}`);
    }
  }

  // Decimal day counts are floored (4.9 becomes a 4-day plan).
  assert.equal(generateMilestones(4.9).length, 4);
});

test('getUrgentTasks returns overdue tasks and tasks inside the window, soonest first', () => {
  const now = '2026-02-10T12:00:00.000Z';
  const nowMs = Date.parse(now);
  const at = (hours) => new Date(nowMs + hours * HOUR_MS).toISOString();

  const tasks = [
    { id: 'later', deadline: at(49), completed: false },
    { id: 'boundary', deadline: at(48), completed: false },
    { id: 'soon', deadline: at(5), completed: false },
    { id: 'overdue', deadline: at(-5), completed: false },
    { id: 'done', deadline: at(2), completed: true },
    { id: 'bad-date', deadline: 'nope', completed: false },
  ];

  assert.deepEqual(
    getUrgentTasks(tasks, now).map((task) => task.id),
    ['overdue', 'soon', 'boundary']
  );

  // A tighter 12-hour window keeps only overdue + soon.
  assert.deepEqual(
    getUrgentTasks(tasks, now, 12).map((task) => task.id),
    ['overdue', 'soon']
  );

  assert.deepEqual(getUrgentTasks([], now), []);
});
