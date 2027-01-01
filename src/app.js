/**
 * app.js — all DOM, rendering, and browser interaction for DueLine.
 *
 * How this file is organised:
 *   1. Imports, DOM references, and app state
 *   2. Small pure-ish helpers (escaping, dates, formatting)
 *   3. Welcome / profile gate, sidebar drawer, and hash routing
 *   4. Global alert banner and browser notifications
 *   5. One render function per view (dashboard, tasks, timeline, calendar, subjects, settings, detail)
 *   6. Add/edit task dialog, backup, import/export, sample data
 *   7. Event wiring and boot
 *
 * Scheduling rules live in scheduler.js, and storage lives in storage.js.
 */

import {
  DAY_MS,
  HOUR_MS,
  URGENT_HOURS,
  CATEGORIES,
  PRIORITIES,
  getTaskTimeline,
  detectCrunchWindows,
  generateMilestones,
  getUrgentTasks,
} from './scheduler.js';

import {
  MAX_FILE_BYTES,
  registerUser,
  loginUser,
  getCurrentUser,
  logoutUser,
  getAuthToken,
  getTasks,
  getCachedTasks,
  getCachedTaskById,
  createTask,
  updateTask,
  deleteTask,
  replaceTasks,
  getSettings,
  saveSettings,
  resetAllData,
  addFile,
  getFilesForTask,
  getFile,
  deleteFile,
  deleteFilesForTask,
} from './storage.js';

/* -------------------------------------------------------------------------- */
/* 1. DOM references & state                                                  */
/* -------------------------------------------------------------------------- */

const $ = (id) => document.getElementById(id);

const dom = {
  // Auth screen (Log In / Sign Up)
  welcome: $('welcome-screen'),
  authLoading: $('auth-loading'),
  authContent: $('auth-content'),
  authTabs: Array.from(document.querySelectorAll('[data-auth-tab]')),
  authSignupFields: $('auth-signup-fields'),
  welcomeTitle: $('welcome-title'),
  welcomeSubtitle: $('welcome-subtitle'),
  welcomeForm: $('welcome-form'),
  welcomeName: $('welcome-name'),
  welcomeSemester: $('welcome-semester'),
  welcomeSection: $('welcome-section'),
  welcomeEmail: $('welcome-email'),
  welcomePassword: $('welcome-password'),
  welcomeError: $('welcome-error'),
  welcomeSubmit: $('welcome-submit'),

  // App shell
  app: $('app'),
  sidebar: $('sidebar'),
  sidebarBackdrop: $('sidebar-backdrop'),
  sidebarLogout: $('sidebar-logout'),
  mobileMenuBtn: $('mobile-menu-btn'),
  mobileAddBtn: $('mobile-add-btn'),
  sidebarAvatar: $('sidebar-avatar'),
  sidebarName: $('sidebar-name'),
  sidebarMeta: $('sidebar-meta'),
  alertBanner: $('alert-banner'),
  view: $('view'),

  // Task dialog
  taskDialog: $('task-dialog'),
  taskForm: $('task-form'),
  taskDialogEyebrow: $('task-dialog-eyebrow'),
  taskDialogTitle: $('task-dialog-title'),
  taskDialogClose: $('task-dialog-close'),
  taskTitle: $('task-title'),
  taskSubject: $('task-subject'),
  taskCategory: $('task-category'),
  taskPriority: $('task-priority'),
  taskDeadline: $('task-deadline'),
  taskAnnounced: $('task-announced'),
  taskNotes: $('task-notes'),
  taskFormError: $('task-form-error'),
  taskDeleteBtn: $('task-delete-btn'),
  taskCancelBtn: $('task-cancel-btn'),
  taskSaveBtn: $('task-save-btn'),
  subjectSuggestions: $('subject-suggestions'),

  // Confirm "Done" dialog
  doneDialog: $('done-dialog'),
  doneTaskTitle: $('done-task-title'),
  doneConfirmBtn: $('done-confirm-btn'),
  doneCancelBtn: $('done-cancel-btn'),

  toastRegion: $('toast-region'),
};

const KNOWN_ROUTES = ['dashboard', 'tasks', 'timeline', 'calendar', 'subjects', 'settings'];
const NOTIFIED_KEY = 'dueline.notified.v1';

// How often the visible view re-renders so countdowns, urgency colours, crunch
// flags, stats, and the alert banner follow the real clock. Countdown labels
// only show minutes, so every 30 seconds is plenty.
const LIVE_TICK_MS = 30_000;

const state = {
  // Profile comes from GET /api/auth/me after login; it is never stored locally.
  profile: null,
  settings: getSettings(),
  currentRoute: { name: 'dashboard' },

  // Auth screen state: which tab is open, whether a request is running, and
  // the last email typed so a session expiry can prefill it.
  authMode: 'login', // 'login' | 'signup'
  authBusy: false,
  lastAuthEmail: '',

  // All Tasks filters survive re-renders while navigating around the SPA.
  taskFilters: {
    query: '',
    category: 'all',
    status: 'all',
    sort: 'soonest',
  },

  // Calendar cursor = first day of the month being viewed; selected = YYYY-MM-DD.
  calendarCursor: startOfMonth(new Date()),
  calendarSelected: localDateKey(new Date()),

  // Task dialog context.
  editingTaskId: null,

  // Detail workspace temporary state.
  pendingNotes: null, // { taskId, value, statusEl }
  noteTimer: null,
  notesChain: Promise.resolve(true), // serialises notes PUT requests
  detailToken: 0,
  detailFiles: new Map(),
  fileObjectUrls: new Map(),

  // "Mark as completed" confirmation dialog.
  doneTaskId: null,
  doneBusy: false,

  // Reminder keys already shown in this browser tab/session.
  notifiedKeys: readNotifiedKeys(),

  // Async jobs in progress (uploads, imports, deletes). The periodic live
  // refresh waits until this is back to 0 so it never interrupts them.
  busyJobs: 0,
};

/* -------------------------------------------------------------------------- */
/* 2. Helpers: escaping, dates, formatting                                    */
/* -------------------------------------------------------------------------- */

const ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escape text before placing it inside HTML so user input can never run as markup. */
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ESCAPE_MAP[char]);
}

/** Inline SVG icon that references a symbol from the sprite in index.html. */
function icon(name, extraClass = '') {
  return `<svg class="icon ${extraClass}" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
}

function pad2(number) {
  return String(number).padStart(2, '0');
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date, amount) {
  const next = new Date(date);
  next.setDate(next.getDate() + amount);
  return next;
}

function startOfMonth(date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function addMonths(date, amount) {
  return new Date(date.getFullYear(), date.getMonth() + amount, 1);
}

/** Monday-based week start (Indian academic weeks usually begin on Monday). */
function startOfWeek(date) {
  const day = startOfDay(date);
  const offset = (day.getDay() + 6) % 7; // Monday = 0, Sunday = 6
  return addDays(day, -offset);
}

/** YYYY-MM-DD using local time (not UTC), so a late-night deadline stays on its day. */
function localDateKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function parseDateKey(key) {
  const [year, month, day] = String(key).split('-').map(Number);
  return new Date(year, (month || 1) - 1, day || 1);
}

function formatDateShort(value) {
  const date = value instanceof Date ? value : new Date(value);
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function formatDateLong(value) {
  const date = value instanceof Date ? value : new Date(value);
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatDateTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  return `${formatDateLong(date)}, ${formatTime(date)}`;
}

function formatTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function formatMonthYear(date) {
  return date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

function formatDayHeading(key) {
  return parseDateKey(key).toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
}

function formatDaySub(key) {
  return parseDateKey(key).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

/** Convert a Date into the local "YYYY-MM-DDTHH:mm" format datetime-local inputs expect. */
function toDateTimeLocalValue(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function initials(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '--';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
}

function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || 'there';
}

function plural(count, singular, pluralWord = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralWord}`;
}

function greetingFor(date) {
  const hour = date.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function priorityLabel(priority) {
  return priority.charAt(0).toUpperCase() + priority.slice(1);
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10240 ? 1 : 0)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function extensionOf(name) {
  const parts = String(name || '').split('.');
  if (parts.length < 2) return 'FILE';
  return parts.pop().slice(0, 4).toUpperCase() || 'FILE';
}

function fileTypeLabel(type, name) {
  const mime = String(type || '').toLowerCase();
  if (mime.includes('pdf')) return 'PDF document';
  if (mime.startsWith('image/')) return 'Image';
  if (mime.includes('presentation') || mime.includes('powerpoint')) return 'Slides';
  if (mime.includes('word') || mime.includes('document')) return 'Document';
  if (mime.includes('spreadsheet') || mime.includes('excel')) return 'Spreadsheet';
  if (mime.startsWith('text/')) return 'Text file';
  if (mime.includes('zip') || mime.includes('compressed')) return 'Archive';
  return `${extensionOf(name)} file`;
}

function makeClientId(prefix) {
  const uuid = globalThis.crypto?.randomUUID?.();
  return `${prefix}_${uuid || `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`}`;
}

/** Show a small in-app confirmation/error message. */
function showToast(message, type = 'success') {
  const toast = document.createElement('div');
  toast.className = `toast${type === 'error' ? ' toast--error' : ''}`;
  toast.innerHTML = `${icon(type === 'error' ? 'alert' : 'check')}<span>${escapeHtml(message)}</span>`;
  dom.toastRegion.append(toast);

  window.setTimeout(() => {
    toast.classList.add('is-leaving');
    window.setTimeout(() => toast.remove(), 200);
  }, 3400);
}

/* -------------------------------------------------------------------------- */
/* 3. Auth gate, sidebar drawer, routing                                      */
/* -------------------------------------------------------------------------- */

function updateSidebarProfile() {
  const profile = state.profile;
  if (!profile) return;
  dom.sidebarName.textContent = profile.name;
  dom.sidebarMeta.textContent = `Semester ${profile.semester} · Section ${profile.section}`;
  dom.sidebarAvatar.textContent = initials(profile.name);
}

function clearAuthError() {
  dom.welcomeError.hidden = true;
  dom.welcomeError.textContent = '';
}

function showAuthError(message) {
  dom.welcomeError.textContent = message;
  dom.welcomeError.hidden = false;
}

/** Switch the auth screen between the Log In and Sign Up tabs. */
function setAuthMode(mode, { focus = true } = {}) {
  state.authMode = mode === 'signup' ? 'signup' : 'login';
  const isSignup = state.authMode === 'signup';

  dom.authTabs.forEach((tab) => {
    const active = tab.dataset.authTab === state.authMode;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  });

  dom.authSignupFields.hidden = !isSignup;
  dom.welcomeTitle.textContent = isSignup ? 'Create your account.' : 'Welcome back.';
  dom.welcomeSubtitle.textContent = isSignup
    ? 'Set up your semester in under a minute. Your tasks sync to your account.'
    : 'Log in to pick up your deadlines where you left off.';
  dom.welcomeSubmit.textContent = isSignup ? 'Sign Up' : 'Log In';
  dom.welcomePassword.setAttribute('autocomplete', isSignup ? 'new-password' : 'current-password');
  dom.welcomePassword.placeholder = isSignup ? 'At least 6 characters' : 'Your password';
  clearAuthError();

  if (focus) {
    window.setTimeout(() => (isSignup ? dom.welcomeName : dom.welcomeEmail).focus(), 20);
  }
}

/** Lock the submit button and tabs while a login/signup request is running. */
function setAuthBusy(busy, label = '') {
  state.authBusy = busy;
  dom.welcomeSubmit.disabled = busy;
  dom.welcomeSubmit.textContent = busy ? label : (state.authMode === 'signup' ? 'Sign Up' : 'Log In');
  dom.welcomeForm.setAttribute('aria-busy', String(busy));
  dom.authTabs.forEach((tab) => {
    tab.disabled = busy;
  });
}

/**
 * Show the full-screen auth gate.
 * @param {'login'|'signup'} mode
 * @param {{ message?: string, loading?: boolean }} options
 *   loading: show "Checking your session…" while boot validates a saved JWT.
 */
function openAuth(mode = 'login', { message = '', loading = false } = {}) {
  flushNotesSave();
  clearDetailFileUrls();
  closeSidebar();
  closeTaskDialogSilently();
  closeDoneDialogSilently();

  state.authBusy = false;
  dom.app.hidden = true;
  dom.welcome.hidden = false;
  dom.welcomeSubmit.disabled = false;
  dom.authTabs.forEach((tab) => {
    tab.disabled = false;
  });
  clearAuthError();

  if (loading) {
    dom.authLoading.hidden = false;
    dom.authContent.hidden = true;
    dom.welcomeForm.reset();
    return;
  }

  dom.authLoading.hidden = true;
  dom.authContent.hidden = false;
  dom.welcomeForm.reset();
  dom.welcomePassword.value = '';
  dom.welcomeEmail.value = state.lastAuthEmail || '';
  setAuthMode(mode, { focus: false });
  if (message) showAuthError(message);

  window.setTimeout(() => {
    (state.authMode === 'signup' ? dom.welcomeName : dom.welcomeEmail).focus();
  }, 30);
}

/** Hand the app shell to a logged-in user once the task cache is filled. */
function enterApp(profile) {
  state.profile = profile;
  state.settings = getSettings();
  state.doneTaskId = null;
  dom.welcome.hidden = true;
  dom.app.hidden = false;
  updateSidebarProfile();

  resetTaskFilters();
  resetCalendarState();

  // Normalise an empty or unknown hash to the dashboard without adding history.
  const raw = window.location.hash.replace(/^#\/?/, '');
  const section = raw.split('/')[0];
  if (!KNOWN_ROUTES.includes(section) && section !== 'task') {
    window.history.replaceState(null, '', '#/dashboard');
  }

  renderRoute({ scroll: false });
  checkBrowserNotifications();
}

/** Log In / Sign Up submit: validate inline, call the API, then enter the app. */
async function handleAuthSubmit(event) {
  event.preventDefault();
  if (state.authBusy) return;
  clearAuthError();

  const isSignup = state.authMode === 'signup';
  const name = dom.welcomeName.value.trim();
  const semester = dom.welcomeSemester.value;
  const section = dom.welcomeSection.value.trim();
  const email = dom.welcomeEmail.value.trim().toLowerCase();
  const password = dom.welcomePassword.value;

  // Friendly inline validation before making a network request.
  if (isSignup) {
    if (!name) return showAuthError('Please enter your name.');
    if (name.length > 80) return showAuthError('Name must be 80 characters or fewer.');
    if (!semester) return showAuthError('Please choose your semester.');
    if (!section) return showAuthError('Please enter your section, for example "A".');
    if (section.length > 10) return showAuthError('Section must be 10 characters or fewer.');
  }
  if (!email) return showAuthError('Please enter your email address.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return showAuthError('Enter a valid email address, like you@college.edu.');
  }
  if (!password) return showAuthError('Please enter your password.');
  if (isSignup && password.length < 6) return showAuthError('Use at least 6 characters for your password.');
  if (password.length > 128) return showAuthError('Password must be 128 characters or fewer.');

  state.lastAuthEmail = email;
  setAuthBusy(true, isSignup ? 'Creating account…' : 'Logging in…');

  try {
    const result = isSignup
      ? await registerUser({ name, email, password, semester, section })
      : await loginUser({ email, password });

    const profile = result.user || (await getCurrentUser());
    await getTasks(); // fill the in-memory cache before rendering any view

    dom.welcomePassword.value = '';
    enterApp(profile);
    showToast(
      isSignup
        ? `Welcome to DueLine, ${firstName(profile.name)}.`
        : `Welcome back, ${firstName(profile.name)}.`
    );
  } catch (error) {
    // Never leave a half-finished login behind (for example: login worked, but
    // loading the tasks failed). The watcher stays on the auth screen.
    logoutUser();
    state.profile = null;
    showAuthError(
      error.message ||
        (isSignup ? 'Could not create your account. Please try again.' : 'Could not log you in. Please try again.')
    );
  } finally {
    setAuthBusy(false);
  }
}

/** Sidebar / Settings Log out: save pending notes, then forget the token. */
async function handleLogout() {
  if (!state.profile) return;

  state.busyJobs += 1;
  try {
    await flushNotesSave();
  } finally {
    state.busyJobs -= 1;
  }

  // A 401 while flushing may already have sent us to the login screen.
  if (!state.profile) return;

  logoutUser();
  state.profile = null;
  state.notifiedKeys.clear();
  try {
    window.sessionStorage.removeItem(NOTIFIED_KEY);
  } catch {
    // Session storage is optional.
  }
  resetTaskFilters();
  resetCalendarState();
  window.history.replaceState(null, '', '#/dashboard');
  openAuth('login');
  showToast('You have been logged out.');
}

/**
 * Central handler for 401 responses from task requests. Clears the dead token
 * and returns to the auth screen with a clear inline message. Returns true when
 * the error was handled, so callers can stop their own error UI.
 */
function handleAuthFailure(error) {
  if (!error || error.status !== 401) return false;
  if (!state.profile) return true; // already signing out / on the auth screen

  if (state.noteTimer) window.clearTimeout(state.noteTimer);
  state.noteTimer = null;
  state.pendingNotes = null;
  state.notesChain = Promise.resolve(false);

  logoutUser();
  state.profile = null;
  state.notifiedKeys.clear();
  try {
    window.sessionStorage.removeItem(NOTIFIED_KEY);
  } catch {
    // Session storage is optional.
  }
  resetTaskFilters();
  resetCalendarState();
  window.history.replaceState(null, '', '#/dashboard');
  openAuth('login', { message: 'Your session expired. Please log in again.' });
  return true;
}

/** Show the auth screen unless it is already visible (keeps a half-typed form intact). */
function showAuthGate() {
  if (dom.welcome.hidden) openAuth(state.authMode);
}

function openSidebar() {
  dom.sidebar.classList.add('is-open');
  dom.sidebarBackdrop.classList.add('is-visible');
  dom.mobileMenuBtn.setAttribute('aria-expanded', 'true');
  document.body.classList.add('nav-open');
}

function closeSidebar() {
  dom.sidebar.classList.remove('is-open');
  dom.sidebarBackdrop.classList.remove('is-visible');
  dom.mobileMenuBtn.setAttribute('aria-expanded', 'false');
  document.body.classList.remove('nav-open');
}

function toggleSidebar() {
  if (dom.sidebar.classList.contains('is-open')) closeSidebar();
  else openSidebar();
}

/** Read the current hash and return { name, id? }. Unknown routes fall back to dashboard. */
function parseRoute() {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [name, ...rest] = raw.split('/');

  if (name === 'task' && rest.length > 0 && rest.join('/')) {
    let id = rest.join('/');
    try {
      id = decodeURIComponent(id);
    } catch {
      // Keep the raw ID if it was not valid percent-encoding.
    }
    return { name: 'task', id };
  }

  if (KNOWN_ROUTES.includes(name)) return { name };
  return { name: 'dashboard' };
}

function updateActiveNav(routeName) {
  document.querySelectorAll('.nav__link').forEach((link) => {
    const isActive = link.dataset.nav === routeName;
    link.classList.toggle('is-active', isActive);
    if (isActive) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

/** Scroll to the top instantly (the stylesheet uses smooth scrolling for in-page jumps). */
function scrollPageToTop() {
  window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
}

function navigate(hash) {
  if (window.location.hash === hash) renderRoute({ scroll: true });
  else window.location.hash = hash;
}

/**
 * Render the view for the current hash. This is the heart of the SPA:
 * there are no page reloads, only a swap of the contents inside #view.
 */
function renderRoute({ scroll = false } = {}) {
  if (!state.profile) {
    showAuthGate();
    return;
  }

  // Persist any half-typed notes before the old view is replaced.
  flushNotesSave();
  closeSidebar();
  clearDetailFileUrls();

  const route = parseRoute();
  state.currentRoute = route;

  updateActiveNav(route.name);
  renderAlertBanner();

  switch (route.name) {
    case 'dashboard':
      renderDashboard();
      break;
    case 'tasks':
      renderTasksView();
      break;
    case 'timeline':
      renderTimelineView();
      break;
    case 'calendar':
      renderCalendarView();
      break;
    case 'subjects':
      renderSubjectsView();
      break;
    case 'settings':
      renderSettingsView();
      break;
    case 'task':
      renderDetailView(route.id);
      break;
    default:
      renderDashboard();
  }

  updateSubjectSuggestions();

  if (scroll) scrollPageToTop();
}

function handleHashChange() {
  if (!state.profile) {
    showAuthGate();
    return;
  }
  renderRoute({ scroll: true });
}

/* -------------------------------------------------------------------------- */
/* 4. Global alert banner & browser notifications                             */
/* -------------------------------------------------------------------------- */

/** Shared helper: page heading block used by every top-level view. */
function pageHead({ eyebrow, title, subtitle, actions = '' }) {
  return `
    <header class="page-head">
      <div class="page-head__main">
        <p class="eyebrow page-head__eyebrow">${escapeHtml(eyebrow)}</p>
        <h1 class="page-head__title">${escapeHtml(title)}</h1>
        <p class="page-head__subtitle">${subtitle}</p>
      </div>
      ${actions ? `<div class="page-head__actions">${actions}</div>` : ''}
    </header>
  `;
}

/**
 * Re-render the banner at the top of every app view.
 * It appears for overdue tasks, deadlines inside 48 hours, or a crunch window.
 */
function renderAlertBanner() {
  const now = new Date();
  const tasks = getCachedTasks();
  const crunchIds = detectCrunchWindows(tasks);
  const urgent = getUrgentTasks(tasks, now); // overdue + due within 48h, sorted soonest first

  let overdueCount = 0;
  let dueSoonCount = 0;
  for (const task of urgent) {
    const timeline = getTaskTimeline(task, now);
    if (timeline.overdue) overdueCount += 1;
    else dueSoonCount += 1;
  }

  if (overdueCount === 0 && dueSoonCount === 0 && crunchIds.size === 0) {
    dom.alertBanner.hidden = true;
    dom.alertBanner.innerHTML = '';
    dom.alertBanner.className = 'alert-banner';
    return;
  }

  const isCritical = overdueCount > 0;
  const parts = [];
  if (overdueCount > 0) parts.push(`${plural(overdueCount, 'task')} overdue`);
  if (dueSoonCount > 0) parts.push(`${plural(dueSoonCount, 'task')} due within 48 hours`);
  if (crunchIds.size > 0) {
    parts.push(`${plural(crunchIds.size, 'deadline')} inside one crunch window`);
  }

  let title = 'Deadlines need a little attention';
  if (overdueCount > 0 && crunchIds.size > 0) title = 'Overdue work and a crunch window';
  else if (overdueCount > 0) title = 'Overdue work needs attention';
  else if (crunchIds.size > 0) title = 'Crunch window detected';
  else if (dueSoonCount > 0) title = 'Deadlines are close';

  const detail = `${parts.join(' · ')}. Start with the nearest deadline and shrink it to today’s first milestone.`;
  const actionLabel = crunchIds.size > 0 ? 'Plan the crunch' : 'Review urgent tasks';

  dom.alertBanner.className = `alert-banner${isCritical ? ' alert-banner--critical' : ''}`;
  dom.alertBanner.innerHTML = `
    <span class="alert-banner__icon">${icon('alert')}</span>
    <div class="alert-banner__body">
      <p class="alert-banner__title">${escapeHtml(title)}</p>
      <p class="alert-banner__text">${escapeHtml(detail)}</p>
    </div>
    <button type="button" class="btn btn--sm alert-banner__action" data-alert-action>
      ${escapeHtml(actionLabel)} ${icon('arrow-right', 'icon--sm')}
    </button>
  `;
  dom.alertBanner.hidden = false;
}

function handleAlertAction(event) {
  if (!event.target.closest('[data-alert-action]')) return;
  // Show active tasks, soonest first, so the banner leads somewhere useful.
  resetTaskFilters({ status: 'active', sort: 'soonest' });
  navigate('#/tasks');
}

function readNotifiedKeys() {
  try {
    const raw = window.sessionStorage.getItem(NOTIFIED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

function persistNotifiedKeys() {
  try {
    window.sessionStorage.setItem(NOTIFIED_KEY, JSON.stringify([...state.notifiedKeys]));
  } catch {
    // Session storage is optional; reminders still work for this page load.
  }
}

/**
 * Send at most ONE browser notification per check, covering anything new:
 * overdue tasks, tasks inside 48 hours, or a newly detected crunch window.
 * Dedupe keys are kept in sessionStorage so a refresh does not spam the student.
 */
function checkBrowserNotifications() {
  if (!state.profile || !state.settings.notifications) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;

  const now = new Date();
  const tasks = getCachedTasks();
  const urgent = getUrgentTasks(tasks, now);
  const crunchIds = detectCrunchWindows(tasks);

  const newUrgent = [];
  for (const task of urgent) {
    const timeline = getTaskTimeline(task, now);
    const key = `task:${task.id}:${localDateKey(timeline.deadline)}:${timeline.overdue ? 'overdue' : 'soon'}`;
    if (state.notifiedKeys.has(key)) continue;
    state.notifiedKeys.add(key);
    newUrgent.push({ task, timeline });
  }

  const crunchKey = `crunch:${[...crunchIds].sort().join('|')}`;
  const isNewCrunch = crunchIds.size >= 2 && !state.notifiedKeys.has(crunchKey);
  if (isNewCrunch) state.notifiedKeys.add(crunchKey);

  if (newUrgent.length === 0 && !isNewCrunch) return;

  const overdueCount = newUrgent.filter((item) => item.timeline.overdue).length;
  const soonCount = newUrgent.length - overdueCount;

  const parts = [];
  if (overdueCount > 0) parts.push(`${plural(overdueCount, 'task')} overdue`);
  if (soonCount > 0) parts.push(`${plural(soonCount, 'task')} due within 48 hours`);
  if (isNewCrunch) parts.push(`${plural(crunchIds.size, 'deadline')} in one crunch window`);

  let title = 'DueLine reminder';
  if (overdueCount > 0) title = 'Overdue work needs attention';
  else if (isNewCrunch) title = 'Crunch window detected';
  else if (soonCount > 0) title = 'Deadline coming up';

  const nearest = newUrgent[0];
  const body = `${parts.join(' · ')}.${nearest ? ` Nearest: “${nearest.task.title}” — ${nearest.timeline.countdownLabel}.` : ''} Open DueLine to see the plan.`;

  try {
    new Notification(title, { body, tag: 'dueline-reminder' });
  } catch (error) {
    console.warn('DueLine: browser notification could not be shown.', error);
  }
  persistNotifiedKeys();
}

/**
 * "Live countdown" refresh: re-render the current view from the real clock so
 * countdown labels, urgency colours, stats, the alert banner, calendar dots,
 * and week groupings never go stale while the app sits open.
 *
 * It is deliberately skipped whenever a re-render would steal focus or
 * interrupt the student: while typing in any field, while the task dialog or
 * the mobile drawer is open, during uploads/imports/deletes, while dragging a
 * file, on the welcome screen, or in a hidden tab. When the tab becomes
 * visible again, the visibility handler calls this immediately.
 */
function liveRefresh() {
  if (!state.profile || document.hidden) return;
  if (state.busyJobs > 0) return;
  if (!dom.welcome.hidden || dom.taskDialog.open || dom.doneDialog.open) return;
  if (dom.sidebar.classList.contains('is-open')) return;

  const active = document.activeElement;
  if (active) {
    const tag = active.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable) return;
  }
  if (document.querySelector('.dropzone.is-dragging')) return;

  renderRoute({ scroll: false });
}

/* -------------------------------------------------------------------------- */
/* 5. Shared UI builders                                                      */
/* -------------------------------------------------------------------------- */

const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };

/** Reusable empty-state block. `action` maps to a data-action handled globally. */
function emptyState({ iconName = 'inbox', title, text, action = '', actionLabel = '', actionStyle = 'btn--primary' }) {
  const button = action
    ? `<button type="button" class="btn ${actionStyle}" data-action="${escapeHtml(action)}">${escapeHtml(actionLabel)}</button>`
    : '';
  return `
    <div class="empty-state">
      <span class="empty-state__icon">${icon(iconName)}</span>
      <h2 class="empty-state__title">${escapeHtml(title)}</h2>
      <p class="empty-state__text">${escapeHtml(text)}</p>
      ${button}
    </div>
  `;
}

/** Shared task card used on the Dashboard and All Tasks views. */
function taskCard(task, timeline) {
  const urgency = timeline.urgency;
  const progress = task.completed ? 100 : timeline.progressPercent;
  const priority = PRIORITIES.includes(task.priority) ? task.priority : 'medium';
  const id = escapeHtml(task.id);
  const title = escapeHtml(task.title);
  const subject = escapeHtml(task.subject);
  const category = escapeHtml(task.category);
  const countdown = escapeHtml(timeline.countdownLabel);

  return `
    <article class="task-card u-${urgency}${task.completed ? ' is-done' : ''}" data-task-id="${id}">
      <div class="task-card__top">
        <div class="task-card__meta">
          <span class="subject-chip" title="${subject}">${subject}</span>
          <span class="tag">${category}</span>
        </div>
        <span class="priority" title="${priorityLabel(priority)} priority">
          <i class="priority-dot priority-dot--${priority}" aria-hidden="true"></i>${priorityLabel(priority)}
        </span>
      </div>

      <h3 class="task-card__title">
        <button type="button" data-action="open-task" data-id="${id}">${title}</button>
      </h3>

      <div class="mini-timeline" style="--p:${progress}%"
           role="img"
           aria-label="${escapeHtml(`Timeline for ${task.title}: ${Math.round(progress)} percent elapsed from ${formatDateShort(timeline.announcedAt)} to ${formatDateShort(timeline.deadline)}`)}">
        <div class="mini-timeline__track">
          <div class="mini-timeline__fill"></div>
          <div class="mini-timeline__marker"></div>
        </div>
        <div class="mini-timeline__labels" aria-hidden="true">
          <span>Announced</span><span>Today</span><span>Deadline</span>
        </div>
      </div>

      <div class="task-card__footer">
        <span class="task-card__status">
          <span class="status-dot" aria-hidden="true"></span>${countdown}
        </span>
        <div class="task-card__actions">
          <button type="button" class="btn btn--sm btn--done" data-action="toggle-done" data-id="${id}"
                  aria-pressed="${task.completed}"
                  title="${task.completed ? 'Move back to active tasks' : 'Mark this task as completed'}">
            ${icon(task.completed ? 'refresh' : 'check', 'icon--sm')}<span>${task.completed ? 'Undo' : 'Done'}</span>
          </button>
          <button type="button" class="btn btn--sm btn--view" data-action="open-task" data-id="${id}">
            <span>View</span>${icon('arrow-right', 'icon--sm')}
          </button>
        </div>
      </div>
    </article>
  `;
}

/**
 * Full "Announced -> Today -> Deadline" timeline bar.
 * The elapsed section is filled with ink; the remaining section uses the
 * urgency tint and the marker sits at the current progress percentage.
 */
function bigTimelineHtml(timeline) {
  const progress = timeline.completed ? 100 : timeline.progressPercent;
  const percentText = timeline.completed
    ? 'Completed'
    : timeline.overdue
      ? '100% elapsed · overdue'
      : `${Math.round(progress)}% elapsed`;
  const label = `Timeline from ${formatDateLong(timeline.announcedAt)} to ${formatDateLong(timeline.deadline)}: ${percentText}`;

  return `
    <div class="big-timeline" style="--p:${progress}%" role="img" aria-label="${escapeHtml(label)}">
      <span class="big-timeline__marker" aria-hidden="true">Today</span>
      <div class="big-timeline__bar" aria-hidden="true">
        <div class="big-timeline__elapsed"></div>
        <div class="big-timeline__remaining"></div>
      </div>
      <div class="big-timeline__axis" aria-hidden="true">
        <span><strong>Announced</strong> ${escapeHtml(formatDateLong(timeline.announcedAt))}</span>
        <span class="big-timeline__percent">${escapeHtml(percentText)}</span>
        <span><strong>Deadline</strong> ${escapeHtml(formatDateLong(timeline.deadline))}</span>
      </div>
    </div>
  `;
}

/* -------------------------------------------------------------------------- */
/* 6. Dashboard view                                                          */
/* -------------------------------------------------------------------------- */

function compareByDeadline(a, b) {
  return (
    new Date(a.deadline).getTime() - new Date(b.deadline).getTime() ||
    PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
  );
}

/**
 * Decide which dashboard week group a deadline belongs to.
 * Calendar weeks run Monday -> Sunday; anything after the current month goes
 * into an extra "Beyond This Month" group so no active task is ever hidden.
 */
function dashboardGroupFor(deadline, now) {
  const weekStart = startOfWeek(now);
  const startOfThisWeek = weekStart.getTime();
  const startOfNextWeek = addDays(weekStart, 7).getTime();
  const startOfFollowingWeek = addDays(weekStart, 14).getTime();
  const startOfNextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
  const time = deadline.getTime();

  if (time < startOfNextWeek) return 'thisWeek'; // includes overdue tasks and the rest of this week
  if (time < startOfFollowingWeek) return 'nextWeek';
  if (time < startOfNextMonth) return 'laterMonth';
  return 'beyond';
}

function dashboardWeekSection(title, hint, entries, emptyMessage) {
  const cards = entries.length
    ? `<div class="task-grid">${entries.map((entry) => taskCard(entry.task, entry.timeline)).join('')}</div>`
    : `<p class="section-empty">${escapeHtml(emptyMessage)}</p>`;

  return `
    <section class="week-section" aria-label="${escapeHtml(title)}">
      <div class="section-head">
        <h2 class="section-head__title">${escapeHtml(title)}</h2>
        <span class="section-head__count">${entries.length}</span>
        <span class="section-head__hint">${escapeHtml(hint)}</span>
      </div>
      ${cards}
    </section>
  `;
}

function renderDashboard() {
  const now = new Date();
  const tasks = getCachedTasks();
  const entries = tasks.map((task) => ({ task, timeline: getTaskTimeline(task, now) }));
  const activeEntries = entries.filter((entry) => !entry.task.completed);
  const completedCount = entries.length - activeEntries.length;

  const overdueCount = activeEntries.filter((entry) => entry.timeline.overdue).length;
  const due48Count = activeEntries.filter(
    (entry) => !entry.timeline.overdue && entry.timeline.remainingMs <= URGENT_HOURS * HOUR_MS
  ).length;

  const crunchIds = detectCrunchWindows(tasks);
  const crunchEntries = activeEntries.filter((entry) => crunchIds.has(entry.task.id));
  // "Crunch Days" = distinct calendar days that hold at least one crunch task.
  const crunchDayKeys = new Set(crunchEntries.map((entry) => localDateKey(entry.timeline.deadline)));
  const activeSubjects = new Set(activeEntries.map((entry) => entry.task.subject));

  // Group active tasks into This Week / Next Week / Later This Month / Beyond.
  const groups = { thisWeek: [], nextWeek: [], laterMonth: [], beyond: [] };
  for (const entry of activeEntries) {
    groups[dashboardGroupFor(entry.timeline.deadline, now)].push(entry);
  }
  for (const key of Object.keys(groups)) groups[key].sort((a, b) => compareByDeadline(a.task, b.task));

  let subtitle;
  if (entries.length === 0) {
    subtitle = 'Your board is empty. Add your first deadline and DueLine will start watching the clock.';
  } else if (activeEntries.length === 0) {
    subtitle = `Everything is handed in — ${plural(completedCount, 'task')} completed. Add the next deadline when it lands.`;
  } else if (overdueCount > 0) {
    subtitle = `${plural(overdueCount, 'task')} overdue and ${activeEntries.length - overdueCount} still active. Start with the nearest deadline — small steps count.`;
  } else if (due48Count > 0) {
    subtitle = `${plural(due48Count, 'task')} land${due48Count === 1 ? 's' : ''} within 48 hours. Pick the first milestone and begin there.`;
  } else {
    subtitle = `${plural(activeEntries.length, 'active task')} across ${plural(activeSubjects.size, 'subject')}. Nothing is due in the next 48 hours.`;
  }

  const addButton = `<button type="button" class="btn btn--primary" data-action="add-task">${icon('plus')}Add task</button>`;

  const statsHtml = `
    <section class="stats-grid" aria-label="Semester summary">
      <article class="stat-card">
        <div class="stat-card__top"><span class="stat-card__label">Active Tasks</span><span class="stat-card__mark"></span></div>
        <p class="stat-card__value">${activeEntries.length}</p>
        <p class="stat-card__meta">${escapeHtml(plural(activeSubjects.size, 'subject'))} in play</p>
      </article>
      <article class="stat-card ${due48Count > 0 ? 'stat-card--critical' : ''}">
        <div class="stat-card__top"><span class="stat-card__label">Due in 48h</span><span class="stat-card__mark"></span></div>
        <p class="stat-card__value">${due48Count}</p>
        <p class="stat-card__meta">${due48Count > 0 ? 'Next two days — stay close' : 'Nothing urgent in two days'}</p>
      </article>
      <article class="stat-card ${crunchDayKeys.size > 0 ? 'stat-card--warning' : ''}">
        <div class="stat-card__top"><span class="stat-card__label">Crunch Days</span><span class="stat-card__mark"></span></div>
        <p class="stat-card__value">${crunchDayKeys.size}</p>
        <p class="stat-card__meta">${crunchEntries.length > 0 ? `${plural(crunchEntries.length, 'task')} in 48h clusters` : 'No close deadline clusters'}</p>
      </article>
      <article class="stat-card ${completedCount > 0 ? 'stat-card--calm' : ''}">
        <div class="stat-card__top"><span class="stat-card__label">Completed</span><span class="stat-card__mark"></span></div>
        <p class="stat-card__value">${completedCount}</p>
        <p class="stat-card__meta">${completedCount > 0 ? 'Done and dusted' : 'Nothing checked off yet'}</p>
      </article>
    </section>
  `;

  let bodyHtml;
  if (entries.length === 0) {
    bodyHtml = emptyState({
      iconName: 'spark',
      title: 'A clear board.',
      text: 'Add your first assignment, lab exam, internal, or project. DueLine will sort it into the right week and warn you before the crunch.',
      action: 'add-task',
      actionLabel: 'Add your first task',
    });
  } else if (activeEntries.length === 0) {
    bodyHtml = emptyState({
      iconName: 'check',
      title: 'Everything is handed in.',
      text: `${plural(completedCount, 'task')} completed. Switch to All Tasks to review or undo completed work, or add the next deadline.`,
      action: 'add-task',
      actionLabel: 'Add a new task',
      actionStyle: 'btn--secondary',
    });
  } else {
    const sections = [
      dashboardWeekSection('This Week', 'Rest of this week & overdue', groups.thisWeek, 'Nothing due in the rest of this week. A good time to get ahead.'),
      dashboardWeekSection('Next Week', 'Monday to Sunday', groups.nextWeek, 'Next week is clear so far.'),
      dashboardWeekSection('Later This Month', 'After next week, this month', groups.laterMonth, 'No deadlines later this month — or this month is almost over.'),
    ];
    if (groups.beyond.length > 0) {
      sections.push(
        dashboardWeekSection('Beyond This Month', 'Next month & later', groups.beyond, '')
      );
    }
    bodyHtml = sections.join('');
  }

  dom.view.innerHTML = `
    ${pageHead({
      eyebrow: now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }),
      title: `${greetingFor(now)}, ${firstName(state.profile.name)}.`,
      subtitle: escapeHtml(subtitle),
      actions: addButton,
    })}
    ${statsHtml}
    ${bodyHtml}
  `;
}

/* -------------------------------------------------------------------------- */
/* 7. All Tasks view                                                          */
/* -------------------------------------------------------------------------- */

function resetTaskFilters(overrides = {}) {
  state.taskFilters = {
    query: '',
    category: 'all',
    status: 'all',
    sort: 'soonest',
    ...overrides,
  };
}

/** Apply the All Tasks search, category, status, and sort controls. */
function filterAndSortTasks(tasks, filters) {
  const query = filters.query.trim().toLowerCase();

  const filtered = tasks.filter((task) => {
    if (filters.category !== 'all' && task.category !== filters.category) return false;
    if (filters.status === 'active' && task.completed) return false;
    if (filters.status === 'completed' && !task.completed) return false;
    if (query) {
      const haystack = [task.title, task.subject, task.category, task.notes].join(' ').toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });

  const sorted = [...filtered];
  if (filters.sort === 'priority') {
    sorted.sort(
      (a, b) =>
        (PRIORITY_RANK[a.priority] ?? 1) - (PRIORITY_RANK[b.priority] ?? 1) ||
        compareByDeadline(a, b)
    );
  } else if (filters.sort === 'recent') {
    sorted.sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() ||
        compareByDeadline(a, b)
    );
  } else {
    sorted.sort(compareByDeadline);
  }
  return sorted;
}

function renderTasksView() {
  const filters = state.taskFilters;
  const addButton = `<button type="button" class="btn btn--primary" data-action="add-task">${icon('plus')}Add task</button>`;

  const categoryOptions = ['all', ...CATEGORIES]
    .map((value) => `<option value="${escapeHtml(value)}"${filters.category === value ? ' selected' : ''}>${value === 'all' ? 'All categories' : escapeHtml(value)}</option>`)
    .join('');

  const statusOptions = [
    ['all', 'All statuses'],
    ['active', 'Active'],
    ['completed', 'Completed'],
  ]
    .map(([value, label]) => `<option value="${value}"${filters.status === value ? ' selected' : ''}>${label}</option>`)
    .join('');

  const sortOptions = [
    ['soonest', 'Soonest deadline'],
    ['priority', 'Highest priority'],
    ['recent', 'Recently added'],
  ]
    .map(([value, label]) => `<option value="${value}"${filters.sort === value ? ' selected' : ''}>${label}</option>`)
    .join('');

  dom.view.innerHTML = `
    ${pageHead({
      eyebrow: 'Everything in one place',
      title: 'All tasks',
      subtitle: 'Search, filter, and sort every assignment, lab exam, internal, and project.',
      actions: addButton,
    })}

    <section class="task-toolbar" aria-label="Task filters">
      <div class="search-field">
        ${icon('search')}
        <label class="sr-only" for="task-search">Search tasks</label>
        <input id="task-search" type="search" placeholder="Search by title, subject, category, or notes…" value="${escapeHtml(filters.query)}" autocomplete="off">
      </div>
      <div class="toolbar-filters">
        <div class="filter-field">
          <label for="filter-category">Category</label>
          <select id="filter-category" class="select-control">${categoryOptions}</select>
        </div>
        <div class="filter-field">
          <label for="filter-status">Status</label>
          <select id="filter-status" class="select-control">${statusOptions}</select>
        </div>
        <div class="filter-field">
          <label for="filter-sort">Sort by</label>
          <select id="filter-sort" class="select-control">${sortOptions}</select>
        </div>
        <button type="button" class="btn btn--ghost btn--sm" id="clear-filters-btn" data-action="clear-filters">Clear filters</button>
      </div>
    </section>

    <div class="results-bar">
      <span id="task-results-count"></span>
      <span>Tip: press <strong>View</strong> to open notes, milestones, and materials.</span>
    </div>
    <div id="task-results"></div>
  `;

  const searchInput = $('task-search');
  searchInput.addEventListener('input', () => {
    state.taskFilters.query = searchInput.value;
    renderTaskResults();
  });

  $('filter-category').addEventListener('change', (event) => {
    state.taskFilters.category = event.target.value;
    renderTaskResults();
  });
  $('filter-status').addEventListener('change', (event) => {
    state.taskFilters.status = event.target.value;
    renderTaskResults();
  });
  $('filter-sort').addEventListener('change', (event) => {
    state.taskFilters.sort = event.target.value;
    renderTaskResults();
  });

  renderTaskResults();
}

/** Only the results list changes while typing, so the search box keeps focus. */
function renderTaskResults() {
  const container = $('task-results');
  if (!container) return;

  const allTasks = getCachedTasks();
  const now = new Date();
  const filtered = filterAndSortTasks(allTasks, state.taskFilters);
  const filters = state.taskFilters;

  const countEl = $('task-results-count');
  if (countEl) {
    countEl.innerHTML = `Showing <strong>${filtered.length}</strong> of ${plural(allTasks.length, 'task')}`;
  }

  const clearBtn = $('clear-filters-btn');
  const hasActiveFilters =
    filters.query.trim() !== '' ||
    filters.category !== 'all' ||
    filters.status !== 'all' ||
    filters.sort !== 'soonest';
  if (clearBtn) clearBtn.disabled = !hasActiveFilters;

  if (allTasks.length === 0) {
    container.innerHTML = emptyState({
      iconName: 'inbox',
      title: 'No tasks yet.',
      text: 'Add your first assignment, lab exam, internal, or project deadline and it will show up here.',
      action: 'add-task',
      actionLabel: 'Add your first task',
    });
    return;
  }

  if (filtered.length === 0) {
    container.innerHTML = emptyState({
      iconName: 'search',
      title: 'No tasks match those filters.',
      text: 'Try a different search word, or clear the filters to see your whole semester again.',
      action: 'clear-filters',
      actionLabel: 'Clear filters',
      actionStyle: 'btn--secondary',
    });
    return;
  }

  container.innerHTML = `
    <div class="task-grid">
      ${filtered.map((task) => taskCard(task, getTaskTimeline(task, now))).join('')}
    </div>
  `;
}

/* -------------------------------------------------------------------------- */
/* 8. Timeline view                                                           */
/* -------------------------------------------------------------------------- */

function renderTimelineView() {
  const now = new Date();
  const tasks = getCachedTasks();
  const entries = tasks
    .filter((task) => !task.completed)
    .map((task) => ({ task, timeline: getTaskTimeline(task, now) }))
    .sort((a, b) => compareByDeadline(a.task, b.task));

  const addButton = `<button type="button" class="btn btn--primary" data-action="add-task">${icon('plus')}Add task</button>`;

  let bodyHtml;
  if (entries.length === 0) {
    bodyHtml = emptyState({
      iconName: 'timeline',
      title: 'Nothing on the clock.',
      text: entries.length === 0 && tasks.length > 0
        ? 'Every task is completed. Add a new deadline or undo a completed task to see it on the timeline.'
        : 'Add a deadline with an announced date and it will appear here as an elapsed-versus-remaining time bar.',
      action: 'add-task',
      actionLabel: 'Add a task',
    });
  } else {
    const legend = `
      <div class="view-legend" aria-label="Timeline legend">
        <span class="legend-item"><i class="legend-swatch legend-swatch--elapsed"></i>Elapsed time</span>
        <span class="legend-item"><i class="legend-swatch legend-swatch--remaining"></i>Time remaining</span>
        <span class="legend-item"><i class="legend-swatch legend-swatch--today"></i>Today marker</span>
      </div>
    `;

    const rows = entries.map(({ task, timeline }) => {
      const id = escapeHtml(task.id);
      return `
        <article class="timeline-row u-${timeline.urgency}${timeline.overdue ? ' is-overdue' : ''}">
          <div class="timeline-row__head">
            <div class="timeline-row__title-group">
              <div class="timeline-row__meta">
                <span class="subject-chip">${escapeHtml(task.subject)}</span>
                <span class="tag">${escapeHtml(task.category)}</span>
              </div>
              <h2 class="timeline-row__title">
                <button type="button" class="timeline-title-btn" data-action="open-task" data-id="${id}">${escapeHtml(task.title)}</button>
              </h2>
            </div>
            <span class="timeline-row__status">
              <span class="status-dot" aria-hidden="true"></span>${escapeHtml(timeline.countdownLabel)}
            </span>
          </div>
          ${bigTimelineHtml(timeline)}
        </article>
      `;
    }).join('');

    bodyHtml = `${legend}<div class="timeline-stack">${rows}</div>`;
  }

  dom.view.innerHTML = `
    ${pageHead({
      eyebrow: 'Elapsed vs remaining',
      title: 'Timeline',
      subtitle: 'Every active deadline as a stacked time bar: how much of the runway is already gone, and how much is left.',
      actions: addButton,
    })}
    ${bodyHtml}
  `;
}

/* -------------------------------------------------------------------------- */
/* 9. Calendar view                                                           */
/* -------------------------------------------------------------------------- */

/** Group every task (active + completed) by its local deadline date. */
function groupTasksByDate(tasks, now) {
  const byDate = new Map();
  for (const task of tasks) {
    const timeline = getTaskTimeline(task, now);
    const key = localDateKey(timeline.deadline);
    if (!byDate.has(key)) byDate.set(key, []);
    byDate.get(key).push({ task, timeline });
  }
  for (const entries of byDate.values()) {
    entries.sort((a, b) => a.timeline.deadline.getTime() - b.timeline.deadline.getTime());
  }
  return byDate;
}

/** Move the calendar one month and select a useful default day in that month. */
function shiftCalendarMonth(delta) {
  const nextMonth = addMonths(state.calendarCursor, delta);
  const prefix = `${nextMonth.getFullYear()}-${pad2(nextMonth.getMonth() + 1)}-`;

  // Land on the first deadline in that month if there is one, otherwise the 1st.
  const deadlineDays = getCachedTasks()
    .map((task) => localDateKey(new Date(task.deadline)))
    .filter((key) => key.startsWith(prefix))
    .sort();

  state.calendarCursor = nextMonth;
  state.calendarSelected = deadlineDays[0] || localDateKey(nextMonth);
  renderRoute({ scroll: false });
}

function selectCalendarDay(key) {
  const date = parseDateKey(key);
  state.calendarCursor = startOfMonth(date);
  state.calendarSelected = key;
  renderRoute({ scroll: false });
}

function goToCalendarToday() {
  const today = new Date();
  state.calendarCursor = startOfMonth(today);
  state.calendarSelected = localDateKey(today);
  renderRoute({ scroll: false });
}

function renderCalendarView() {
  const now = new Date();
  const tasks = getCachedTasks();
  const byDate = groupTasksByDate(tasks, now);

  const cursor = startOfMonth(state.calendarCursor);
  const selectedKey = state.calendarSelected;
  const todayKey = localDateKey(now);
  const selectedEntries = byDate.get(selectedKey) || [];

  // Six rows of seven days always cover a month, even when it starts on Sunday.
  const gridStart = startOfWeek(cursor);
  const days = Array.from({ length: 42 }, (_, index) => addDays(gridStart, index));
  const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  const cellsHtml = days.map((date) => {
    const key = localDateKey(date);
    const dayEntries = byDate.get(key) || [];
    const classes = [
      'cal-cell',
      date.getMonth() !== cursor.getMonth() ? 'is-outside' : '',
      key === todayKey ? 'is-today' : '',
      key === selectedKey ? 'is-selected' : '',
    ].filter(Boolean).join(' ');

    const dots = dayEntries.slice(0, 3)
      .map((entry) => `<span class="cal-dot cal-dot--${entry.timeline.urgency}"></span>`)
      .join('');
    const more = dayEntries.length > 3 ? `<span class="cal-more">+${dayEntries.length - 3}</span>` : '';
    const label = `${date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}, ${plural(dayEntries.length, 'task')}`;

    return `
      <button type="button" class="${classes}" data-calendar-day="${key}" aria-label="${escapeHtml(label)}" aria-pressed="${key === selectedKey}">
        <span class="cal-cell__num">${date.getDate()}</span>
        <span class="cal-cell__dots" aria-hidden="true">${dots}${more}</span>
      </button>
    `;
  }).join('');

  const dayTasksHtml = selectedEntries.length
    ? `<div class="day-list">${selectedEntries.map(({ task, timeline }) => `
        <article class="day-task u-${timeline.urgency}">
          <span class="day-task__dot" aria-hidden="true"></span>
          <div>
            <h3 class="day-task__title">${escapeHtml(task.title)}</h3>
            <p class="day-task__meta">${escapeHtml(task.subject)} · ${escapeHtml(task.category)} · ${escapeHtml(formatTime(timeline.deadline))}</p>
            <p class="day-task__status">${escapeHtml(timeline.countdownLabel)}</p>
          </div>
          <button type="button" class="day-task__go" data-action="open-task" data-id="${escapeHtml(task.id)}" aria-label="Open ${escapeHtml(task.title)}">
            ${icon('arrow-right', 'icon--sm')}
          </button>
        </article>
      `).join('')}</div>`
    : `
      <div class="day-panel__empty">
        ${icon('inbox')}
        <p>No deadlines on this day.<br>A good day to get ahead.</p>
      </div>
    `;

  const addButton = `<button type="button" class="btn btn--primary" data-action="add-task">${icon('plus')}Add task</button>`;

  dom.view.innerHTML = `
    ${pageHead({
      eyebrow: 'Month at a glance',
      title: 'Calendar',
      subtitle: 'Coloured dots mark deadlines: green is safe, amber is getting close, red is urgent. Click any date to see its tasks.',
      actions: addButton,
    })}

    <div class="calendar-layout">
      <section class="calendar-card" aria-label="Monthly calendar">
        <div class="calendar-toolbar">
          <h2 class="calendar-toolbar__month">${escapeHtml(formatMonthYear(cursor))}</h2>
          <button type="button" class="btn btn--sm btn--secondary" id="calendar-today-btn">Today</button>
          <div class="calendar-toolbar__nav">
            <button type="button" class="icon-btn" id="calendar-prev-btn" aria-label="Previous month">${icon('chevron-left')}</button>
            <button type="button" class="icon-btn" id="calendar-next-btn" aria-label="Next month">${icon('chevron-right')}</button>
          </div>
        </div>

        <div class="calendar-grid" role="grid" aria-label="${escapeHtml(formatMonthYear(cursor))}">
          ${weekdays.map((day) => `<div class="cal-weekday" role="columnheader">${day}</div>`).join('')}
          ${cellsHtml}
        </div>
      </section>

      <aside class="day-panel" aria-live="polite" aria-label="Deadlines on selected day">
        <div class="day-panel__head">
          <div>
            <h2 class="day-panel__date">${escapeHtml(formatDayHeading(selectedKey))}</h2>
            <p class="day-panel__sub">${escapeHtml(formatDaySub(selectedKey))} · ${plural(selectedEntries.length, 'deadline')}</p>
          </div>
        </div>
        ${dayTasksHtml}
      </aside>
    </div>
  `;

  $('calendar-prev-btn').addEventListener('click', () => shiftCalendarMonth(-1));
  $('calendar-next-btn').addEventListener('click', () => shiftCalendarMonth(1));
  $('calendar-today-btn').addEventListener('click', goToCalendarToday);
  dom.view.querySelectorAll('[data-calendar-day]').forEach((cell) => {
    cell.addEventListener('click', () => selectCalendarDay(cell.dataset.calendarDay));
  });
}

/* -------------------------------------------------------------------------- */
/* 10. Subjects view                                                          */
/* -------------------------------------------------------------------------- */

function renderSubjectsView() {
  const now = new Date();
  const tasks = getCachedTasks();
  const crunchIds = detectCrunchWindows(tasks);

  // Group tasks by subject name (trimmed and compared case-insensitively).
  const groups = new Map();
  for (const task of tasks) {
    const subject = (task.subject || 'General').trim() || 'General';
    const key = subject.toLowerCase();
    if (!groups.has(key)) groups.set(key, { name: subject, tasks: [] });
    groups.get(key).tasks.push(task);
  }

  const subjects = [...groups.values()].map(({ name, tasks: subjectTasks }) => {
    const active = subjectTasks
      .filter((task) => !task.completed)
      .map((task) => ({ task, timeline: getTaskTimeline(task, now) }))
      .sort((a, b) => compareByDeadline(a.task, b.task));
    const completedCount = subjectTasks.length - active.length;
    const urgentCount = active.filter(
      (entry) => entry.timeline.overdue || entry.timeline.remainingMs <= URGENT_HOURS * HOUR_MS
    ).length;
    const crunchCount = active.filter((entry) => crunchIds.has(entry.task.id)).length;
    return { name, active, completedCount, total: subjectTasks.length, urgentCount, crunchCount };
  }).sort((a, b) =>
    b.active.length - a.active.length ||
    b.total - a.total ||
    a.name.localeCompare(b.name)
  );

  const addButton = `<button type="button" class="btn btn--primary" data-action="add-task">${icon('plus')}Add task</button>`;

  let bodyHtml;
  if (subjects.length === 0) {
    bodyHtml = emptyState({
      iconName: 'subjects',
      title: 'No subjects yet.',
      text: 'Every task has a subject. Add one deadline and this view will start grouping your workload by subject.',
      action: 'add-task',
      actionLabel: 'Add your first task',
    });
  } else {
    const maxActive = Math.max(1, ...subjects.map((subject) => subject.active.length));

    const cards = subjects.map((subject) => {
      const loadPercent = Math.round((subject.active.length / maxActive) * 100);
      const badges = [];
      if (subject.urgentCount > 0) {
        badges.push(`<span class="mini-badge mini-badge--critical">${subject.urgentCount} due/overdue within 48h</span>`);
      }
      if (subject.crunchCount > 0) {
        badges.push(`<span class="mini-badge mini-badge--warning">${subject.crunchCount} in crunch window</span>`);
      }
      if (subject.active.length > 0 && subject.urgentCount === 0 && subject.crunchCount === 0) {
        badges.push('<span class="mini-badge mini-badge--safe">No urgent deadlines</span>');
      }

      const list = subject.active.length
        ? `<div class="subject-list">${subject.active.map(({ task, timeline }) => `
            <button type="button" class="subject-task u-${timeline.urgency}" data-action="open-task" data-id="${escapeHtml(task.id)}">
              <span class="subject-task__dot" aria-hidden="true"></span>
              <span class="subject-task__info">
                <span class="subject-task__title">${escapeHtml(task.title)}</span>
                <span class="subject-task__due">${escapeHtml(task.category)} · ${escapeHtml(formatDateShort(timeline.deadline))} at ${escapeHtml(formatTime(timeline.deadline))}</span>
              </span>
              <span class="subject-task__status">${escapeHtml(timeline.countdownLabel)}</span>
              ${icon('chevron-right', 'subject-task__chevron')}
            </button>
          `).join('')}</div>`
        : '<p class="subject-card__empty">Everything here is complete. Nice work.</p>';

      return `
        <article class="subject-card">
          <div class="subject-card__head">
            <div>
              <h2 class="subject-card__title">${escapeHtml(subject.name)}</h2>
              <p class="subject-card__meta">${subject.active.length} active · ${subject.completedCount} completed</p>
            </div>
            <span class="subject-card__count${subject.active.length === 0 ? ' is-clear' : ''}">
              ${subject.active.length === 0 ? 'All clear' : `${subject.active.length} active`}
            </span>
          </div>
          <div class="subject-card__load" role="img" aria-label="${escapeHtml(`${subject.active.length} active tasks; fullest subject has ${maxActive}`)}">
            <div class="subject-card__load-fill" style="width:${loadPercent}%"></div>
          </div>
          <div class="subject-card__badges">${badges.join('')}</div>
          ${list}
        </article>
      `;
    }).join('');

    bodyHtml = `
      <div class="subjects-grid">${cards}</div>
    `;
  }

  dom.view.innerHTML = `
    ${pageHead({
      eyebrow: 'Where the work is piling up',
      title: 'Subjects',
      subtitle: 'Tasks grouped by subject, fullest first. The bar shows each subject’s active workload relative to the busiest one.',
      actions: addButton,
    })}
    ${bodyHtml}
  `;
}

/* -------------------------------------------------------------------------- */
/* 11. Settings / Backup view                                                 */
/* -------------------------------------------------------------------------- */

/** True only when reminders are switched on AND the browser has granted permission. */
function notificationsAreOn() {
  return Boolean(state.settings.notifications) &&
    'Notification' in window &&
    Notification.permission === 'granted';
}

function renderSettingsView() {
  const profile = state.profile;
  const tasks = getCachedTasks();
  const activeCount = tasks.filter((task) => !task.completed).length;
  const notificationSupported = 'Notification' in window;
  const permission = notificationSupported ? Notification.permission : 'unsupported';
  const notificationsOn = notificationsAreOn();

  let notificationNote;
  if (!notificationSupported) {
    notificationNote = 'This browser does not support desktop notifications. In-app alerts at the top of the app still work.';
  } else if (permission === 'denied') {
    notificationNote = 'Notifications are blocked for this page. Allow them in your browser’s site settings, then switch this on again.';
  } else if (notificationsOn) {
    notificationNote = 'On. DueLine sends one summary reminder when a task becomes overdue, enters the 48-hour window, or forms a crunch window.';
  } else {
    notificationNote = 'Off. In-app alerts still appear at the top of every view whenever something needs attention.';
  }

  dom.view.innerHTML = `
    ${pageHead({
      eyebrow: 'Your space, your data',
      title: 'Settings & backup',
      subtitle: 'Manage your account, browser reminders, and a portable JSON backup of your schedule.',
    })}

    <div class="settings-grid">
      <section class="settings-card settings-card--wide" aria-labelledby="settings-profile-title">
        <div class="profile-summary">
          <div class="profile-summary__info">
            <span class="profile-avatar" aria-hidden="true">${escapeHtml(initials(profile.name))}</span>
            <div>
              <h2 class="profile-summary__name" id="settings-profile-title">${escapeHtml(profile.name)}</h2>
              <p class="profile-summary__meta">Semester ${escapeHtml(profile.semester)} · Section ${escapeHtml(profile.section)}</p>
              <p class="profile-summary__meta">${escapeHtml(profile.email || '')}</p>
              <div class="profile-summary__facts">
                <span class="mini-badge">${plural(tasks.length, 'task')} saved</span>
                <span class="mini-badge">${plural(activeCount, 'active task')}</span>
                <span class="mini-badge">Synced account</span>
              </div>
            </div>
          </div>
          <div class="profile-summary__actions">
            <button type="button" class="btn btn--secondary btn--sm" id="settings-logout-btn">
              ${icon('logout', 'icon--sm')}Log out
            </button>
            <a href="#/dashboard" class="btn btn--ghost btn--sm">Open dashboard ${icon('arrow-right', 'icon--sm')}</a>
          </div>
        </div>
      </section>

      <section class="settings-card" aria-labelledby="settings-notifications-title">
        <div class="settings-card__head">
          <p class="eyebrow">Reminders</p>
          <h2 class="settings-card__title" id="settings-notifications-title">Browser notifications</h2>
          <p class="settings-card__desc">A gentle nudge outside the app when a deadline is close.</p>
        </div>
        <div class="setting-row">
          <div class="setting-row__text">
            <span class="setting-row__icon">${icon('bell')}</span>
            <div>
              <p class="setting-row__title">Send due-soon reminders</p>
              <p class="setting-row__desc">Uses your browser’s native Notification API. No email reminders.</p>
            </div>
          </div>
          <button type="button" class="switch" id="notification-toggle" role="switch"
                  aria-checked="${notificationsOn}" aria-label="Browser notifications"
                  ${notificationSupported ? '' : 'disabled'}>
            <span class="switch__thumb"></span>
          </button>
        </div>
        <p class="notification-note">${icon('lock')}<span>${escapeHtml(notificationNote)}</span></p>
      </section>

      <section class="settings-card" aria-labelledby="settings-backup-title">
        <div class="settings-card__head">
          <p class="eyebrow">Backup &amp; samples</p>
          <h2 class="settings-card__title" id="settings-backup-title">Schedule files</h2>
          <p class="settings-card__desc">Move your task list between browsers, or explore a realistic semester.</p>
        </div>
        <div class="settings-stack">
          <div class="backup-row">
            <div>
              <p class="backup-row__title">Export Schedule</p>
              <p class="backup-row__desc">Download all tasks, notes, and links as one <code>.json</code> file.</p>
            </div>
            <button type="button" class="btn btn--secondary btn--sm" id="export-btn">${icon('download', 'icon--sm')}Export .json</button>
          </div>
          <div class="backup-row">
            <div>
              <p class="backup-row__title">Import Schedule</p>
              <p class="backup-row__desc">Replace current tasks from a DueLine backup. You will be asked first.</p>
            </div>
            <button type="button" class="btn btn--secondary btn--sm" id="import-btn">${icon('upload', 'icon--sm')}Import .json</button>
            <input type="file" id="import-file-input" accept=".json,application/json" hidden>
          </div>
          <div class="backup-row">
            <div>
              <p class="backup-row__title">Load Sample Data</p>
              <p class="backup-row__desc">10 realistic semester tasks — including two due within 48 hours and one overdue.</p>
            </div>
            <button type="button" class="btn btn--secondary btn--sm" id="load-sample-btn">${icon('refresh', 'icon--sm')}Load sample</button>
          </div>
        </div>
        <p class="backup-note">
          ${icon('folder')}
          <span>Tasks, notes, and links are saved to your DueLine account; uploaded materials live only in this browser’s <code>IndexedDB</code>. JSON backups do not include uploaded files, and imports replace your current task list.</span>
        </p>
      </section>

      <section class="settings-card settings-card--wide settings-card--danger" aria-labelledby="settings-reset-title">
        <div class="danger-row">
          <div>
            <h2 class="danger-row__title" id="settings-reset-title">Reset account data</h2>
            <p class="danger-row__desc">Delete every task saved to your DueLine account, clear reminder settings and all uploaded materials from this browser, then log you out. Your account stays so you can log back in. Export a backup first if you want to keep your schedule. This cannot be undone.</p>
          </div>
          <button type="button" class="btn btn--danger-ghost btn--sm" id="reset-profile-btn">${icon('trash', 'icon--sm')}Reset data</button>
        </div>
      </section>
    </div>
  `;

  $('settings-logout-btn').addEventListener('click', handleLogout);
  $('notification-toggle').addEventListener('click', handleNotificationToggle);
  $('export-btn').addEventListener('click', exportSchedule);
  $('import-btn').addEventListener('click', () => $('import-file-input').click());
  $('import-file-input').addEventListener('change', handleImportFile);
  $('load-sample-btn').addEventListener('click', handleLoadSampleClick);
  $('reset-profile-btn').addEventListener('click', handleResetProfile);
}

/* -------------------------------------------------------------------------- */
/* 12. Assignment Detail workspace                                            */
/* -------------------------------------------------------------------------- */

/** Revoke Blob URLs and invalidate any in-flight file refresh. */
function clearDetailFileUrls() {
  state.detailToken += 1;
  for (const url of state.fileObjectUrls.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore URLs the browser has already cleaned up.
    }
  }
  state.fileObjectUrls.clear();
  state.detailFiles = new Map();
}

/** Keep the subject autocomplete in the task dialog current. */
function updateSubjectSuggestions() {
  const subjects = [...new Set(getCachedTasks().map((task) => task.subject).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
  dom.subjectSuggestions.innerHTML = subjects
    .map((subject) => `<option value="${escapeHtml(subject)}"></option>`)
    .join('');
}

function shortenUrl(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, '');
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    return `${host}${path}${parsed.search}`;
  } catch {
    return url;
  }
}

function setSavedNoteStatus(statusEl, message = 'Saved to your account') {
  if (!statusEl) return;
  statusEl.className = 'save-status is-saved';
  statusEl.innerHTML = `${icon('check', 'icon--sm')}<span>${escapeHtml(message)}</span>`;
}

/** Called on every keystroke in the notes textarea; saves after a short pause. */
function queueNotesSave(taskId, value, statusEl) {
  state.pendingNotes = { taskId, value, statusEl };
  window.clearTimeout(state.noteTimer);
  if (statusEl) {
    statusEl.className = 'save-status is-dirty';
    statusEl.textContent = 'Saving…';
  }
  state.noteTimer = window.setTimeout(() => flushNotesSave(), 500);
}

/**
 * Write any pending notes immediately through the API. Saves are chained so an
 * older request can never finish after (and overwrite) a newer one. Returns a
 * promise that resolves to true when the latest save succeeded, so callers can
 * await it before switching views or changing the same task.
 */
function flushNotesSave() {
  if (state.noteTimer) {
    window.clearTimeout(state.noteTimer);
    state.noteTimer = null;
  }
  const pending = state.pendingNotes;
  state.pendingNotes = null;
  if (!pending) return state.notesChain;

  state.notesChain = state.notesChain.then(async () => {
    if (!state.profile) return false;
    try {
      const updated = await updateTask(pending.taskId, { notes: pending.value });
      if (updated && pending.statusEl?.isConnected) setSavedNoteStatus(pending.statusEl);
      return true;
    } catch (error) {
      if (handleAuthFailure(error)) return false;
      console.error('DueLine: could not save notes.', error);
      showToast('Notes could not be saved. Check your connection and try the Save notes button.', 'error');
      if (pending.statusEl?.isConnected) {
        pending.statusEl.className = 'save-status is-dirty';
        pending.statusEl.textContent = 'Not saved — try again';
      }
      return false;
    }
  });
  return state.notesChain;
}

function fileItemHtml(meta, objectUrl) {
  const name = escapeHtml(meta.name);
  return `
    <div class="file-item">
      <span class="file-item__badge" aria-hidden="true">${escapeHtml(extensionOf(meta.name))}</span>
      <div class="file-item__body">
        <p class="file-item__name" title="${name}">${name}</p>
        <p class="file-item__meta">${escapeHtml(formatBytes(meta.size))} · ${escapeHtml(fileTypeLabel(meta.type, meta.name))}</p>
        <div class="file-item__actions">
          <a class="file-action" href="${objectUrl}" target="_blank" rel="noopener">${icon('eye')}<span>View</span></a>
          <a class="file-action" href="${objectUrl}" download="${name}">${icon('download')}<span>Download</span></a>
          <button type="button" class="file-action file-action--danger" data-delete-file="${escapeHtml(meta.id)}" aria-label="Delete ${name}">
            ${icon('trash')}<span>Delete</span>
          </button>
        </div>
      </div>
    </div>
  `;
}

/**
 * Load file metadata from IndexedDB, turn each Blob into a temporary object URL,
 * and paint the Materials Corner list. `token` guards against stale async results.
 */
async function refreshDetailFiles(taskId, token) {
  const listEl = $('detail-file-list');
  if (!listEl) return;

  let files;
  try {
    files = await getFilesForTask(taskId);
  } catch (error) {
    console.error('DueLine: could not list uploaded files.', error);
    if (token === state.detailToken && listEl.isConnected) {
      listEl.innerHTML = `<p class="materials-empty">Could not load uploaded files. ${escapeHtml(error.message || '')}</p>`;
    }
    return;
  }
  if (token !== state.detailToken || !listEl.isConnected) return;

  for (const url of state.fileObjectUrls.values()) URL.revokeObjectURL(url);
  state.fileObjectUrls.clear();
  state.detailFiles = new Map(files.map((file) => [file.id, file]));

  if (files.length === 0) {
    listEl.innerHTML = '<p class="materials-empty">No files yet. Upload the brief, slides, notes, or your draft.</p>';
    return;
  }

  const items = [];
  for (const meta of files) {
    let record;
    try {
      record = await getFile(meta.id);
    } catch (error) {
      console.warn(`DueLine: could not read file "${meta.name}".`, error);
      continue;
    }
    // The user may have navigated away while this async loop was waiting.
    if (token !== state.detailToken) return;
    if (!record?.blob) continue;

    const objectUrl = URL.createObjectURL(record.blob);
    state.fileObjectUrls.set(meta.id, objectUrl);
    items.push(fileItemHtml(meta, objectUrl));
  }

  if (token !== state.detailToken) return;
  listEl.innerHTML = items.length > 0
    ? items.join('')
    : '<p class="materials-empty">No readable files yet. Try uploading again.</p>';
}

/** Validate and store dropped/selected files for one task, then refresh the list. */
async function handleMaterialUpload(taskId, fileList, token) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  let added = 0;
  const errors = [];

  // Pause the periodic live refresh until the upload and list refresh finish.
  state.busyJobs += 1;
  try {
    for (const file of files) {
      if (file.size > MAX_FILE_BYTES) {
        errors.push(`“${file.name}” is larger than 25 MB.`);
        continue;
      }
      try {
        await addFile(taskId, file);
        added += 1;
      } catch (error) {
        console.error('DueLine: upload failed.', error);
        errors.push(`“${file.name}”: ${error.message || 'upload failed'}`);
      }
    }
  } finally {
    state.busyJobs -= 1;
  }

  if (added > 0) showToast(`${plural(added, 'file')} uploaded to Materials Corner.`);
  if (errors.length > 0) showToast(errors[0], 'error');

  if (token === state.detailToken && state.currentRoute.name === 'task' && state.currentRoute.id === taskId) {
    await refreshDetailFiles(taskId, token);
  }
}

function renderDetailView(taskId) {
  const task = getCachedTaskById(taskId);

  if (!task) {
    dom.view.innerHTML = `
      <div class="detail">
        <div class="detail__topbar">
          <a class="back-link" href="#/dashboard">${icon('arrow-left')}Back to Dashboard</a>
        </div>
        <div class="detail-missing">
          <div class="empty-state">
            <span class="empty-state__icon">${icon('search')}</span>
            <h1 class="empty-state__title">Task not found</h1>
            <p class="empty-state__text">This deadline may have been deleted, or the link is out of date.</p>
            <a class="btn btn--primary" href="#/tasks">Browse all tasks</a>
          </div>
        </div>
      </div>
    `;
    return;
  }

  const now = new Date();
  const timeline = getTaskTimeline(task, now);
  const planDays = !task.completed && timeline.remainingMs > 0
    ? Math.ceil(timeline.remainingMs / DAY_MS)
    : 0;
  const milestones = generateMilestones(planDays);
  const priority = PRIORITIES.includes(task.priority) ? task.priority : 'medium';
  const compareDate = timeline.deadline;

  let planTitle;
  let planHint;
  if (task.completed) {
    planTitle = 'Completed — final steps for reference';
    planHint = 'This task is marked as done. Keep these steps in mind for the next deadline.';
  } else if (timeline.overdue) {
    planTitle = 'Deadline has passed — recovery steps';
    planHint = 'Submit what you have and talk to your teacher early. Then move on to the nearest active deadline.';
  } else if (planDays <= 1) {
    planTitle = 'Your plan for today';
    planHint = 'Less than a day is left. Keep it simple: finish the core, check it, submit it.';
  } else {
    planTitle = `Your ${planDays}-day plan`;
    planHint = 'Auto-split from the days remaining. Treat these as suggestions and adjust them to your pace.';
  }

  const milestonesHtml = milestones.map((milestone) => `
    <li class="milestone">
      <span class="milestone__day" aria-hidden="true">${milestone.day === 0 ? 'Now' : `D${milestone.day}`}</span>
      <div>
        <h3 class="milestone__title">${milestone.day === 0 ? '' : `Day ${milestone.day}: `}${escapeHtml(milestone.title)}</h3>
        <p class="milestone__detail">${escapeHtml(milestone.detail)}</p>
      </div>
    </li>
  `).join('');

  const linksHtml = (task.links || []).map((link) => `
    <div class="link-item">
      <span class="link-item__icon">${icon('link')}</span>
      <span class="link-item__body">
        <a class="link-item__label" href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.label)}</a>
        <span class="link-item__url">${escapeHtml(shortenUrl(link.url))}</span>
      </span>
      <button type="button" class="link-item__remove" data-remove-link="${escapeHtml(link.id)}" aria-label="Remove link ${escapeHtml(link.label)}">
        ${icon('close', 'icon--sm')}
      </button>
    </div>
  `).join('');

  const id = escapeHtml(task.id);
  const title = escapeHtml(task.title);

  dom.view.innerHTML = `
    <div class="detail">
      <div class="detail__topbar">
        <a class="back-link" href="#/dashboard">${icon('arrow-left')}Back to Dashboard</a>
        <div class="detail__top-actions">
          <button type="button" class="btn btn--sm ${task.completed ? 'btn--secondary' : 'btn--primary'}" data-action="toggle-done" data-id="${id}">
            ${icon(task.completed ? 'refresh' : 'check', 'icon--sm')}${task.completed ? 'Mark as active' : 'Mark as done'}
          </button>
          <button type="button" class="btn btn--sm btn--secondary" data-action="edit-task" data-id="${id}">
            ${icon('edit', 'icon--sm')}Edit details
          </button>
        </div>
      </div>

      <header class="detail-hero panel u-${timeline.urgency}${task.completed ? ' is-done' : ''}${timeline.overdue ? ' is-overdue' : ''}">
        <div class="detail-hero__meta">
          <span class="subject-chip">${escapeHtml(task.subject)}</span>
          <span class="tag">${escapeHtml(task.category)}</span>
          <span class="priority" title="${priorityLabel(priority)} priority">
            <i class="priority-dot priority-dot--${priority}" aria-hidden="true"></i>${priorityLabel(priority)} priority
          </span>
        </div>
        <h1 class="detail-hero__title">${title}</h1>
        <p class="detail-hero__due">
          Deadline
          <strong><time datetime="${escapeHtml(compareDate.toISOString())}">${escapeHtml(formatDateTime(compareDate))}</time></strong>
          <span class="detail-hero__status">
            <span class="status-dot" aria-hidden="true"></span>${escapeHtml(timeline.countdownLabel)}
          </span>
        </p>
        ${bigTimelineHtml(timeline)}
      </header>

      <div class="detail-grid">
        <div class="detail-main">
          <section class="panel notes-panel" aria-labelledby="detail-notes-title">
            <div class="panel__head">
              <div>
                <p class="eyebrow">Notes &amp; instructions</p>
                <h2 class="panel__title" id="detail-notes-title">What exactly is needed?</h2>
                <p class="panel__hint">Paste the brief, rubric, or your own checklist. Changes save automatically to your account.</p>
              </div>
            </div>
            <textarea id="detail-notes" class="notes-area" placeholder="Write the requirements, submission format, questions to ask, and anything you do not want to forget…" aria-label="Task notes and instructions">${escapeHtml(task.notes || '')}</textarea>
            <div class="notes-foot">
              <span class="save-status is-saved" id="detail-save-status" role="status">${icon('check', 'icon--sm')}<span>Saved to your account</span></span>
              <button type="button" class="btn btn--sm btn--secondary" id="save-notes-btn">Save notes</button>
            </div>
          </section>

          <section class="panel milestones-panel" aria-labelledby="detail-milestones-title">
            <div class="panel__head">
              <div>
                <p class="eyebrow">Auto-split suggestions</p>
                <h2 class="panel__title" id="detail-milestones-title">${escapeHtml(planTitle)}</h2>
                <p class="panel__hint">${escapeHtml(planHint)}</p>
              </div>
              <span class="mini-badge">${planDays > 0 ? `${plural(planDays, 'day')} left` : task.completed ? 'Completed' : 'Due now'}</span>
            </div>
            <ol class="milestone-list">${milestonesHtml}</ol>
          </section>
        </div>

        <aside class="detail-side">
          <section class="panel materials" id="materials-panel" aria-labelledby="detail-materials-title">
            <div class="materials__head">
              <div>
                <p class="eyebrow">Materials Corner</p>
                <h2 class="panel__title" id="detail-materials-title">Files &amp; links</h2>
              </div>
              <button type="button" class="btn btn--sm btn--primary materials__upload-btn" id="upload-file-btn">
                ${icon('plus', 'icon--sm')}Upload
              </button>
            </div>

            <input type="file" id="detail-file-input" multiple hidden
                   accept=".pdf,.ppt,.pptx,.doc,.docx,.xls,.xlsx,.txt,.md,.csv,.zip,image/*,application/pdf,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document">

            <div class="dropzone" id="materials-dropzone" tabindex="0" role="button" aria-label="Upload files for this assignment">
              ${icon('upload')}
              <span>Drop PDFs, slides, images or reference files here, or <strong>browse</strong>. Max 25 MB each.</span>
            </div>

            <div class="file-list" id="detail-file-list" aria-live="polite">
              <p class="materials-empty">Loading materials…</p>
            </div>

            <div class="material-section">
              <p class="material-section__title">${icon('link')}Reference links</p>
              <div class="link-list" id="detail-link-list">${linksHtml}</div>
              <form class="link-form" id="detail-link-form" novalidate>
                <div class="link-form__row">
                  <input id="detail-link-label" type="text" placeholder="Label (optional)" maxlength="60" aria-label="Link label" autocomplete="off">
                  <input id="detail-link-url" type="text" placeholder="https://…" aria-label="Reference URL" autocomplete="off" inputmode="url">
                </div>
                <p class="link-form__error" id="detail-link-error" role="alert" hidden></p>
                <button type="submit" class="btn btn--sm btn--secondary">${icon('plus', 'icon--sm')}Add link</button>
              </form>
            </div>
          </section>
        </aside>
      </div>
    </div>
  `;

  /* ----- Notes: debounced auto-save + blur/route-change flushing ----- */
  const notesEl = $('detail-notes');
  const saveStatusEl = $('detail-save-status');
  if (notesEl && saveStatusEl) {
    notesEl.addEventListener('input', () => queueNotesSave(task.id, notesEl.value, saveStatusEl));
    notesEl.addEventListener('blur', () => flushNotesSave());
  }
  $('save-notes-btn')?.addEventListener('click', async () => {
    if (!state.profile || !notesEl) return;
    // Queue the current textarea value explicitly so the button also retries a
    // save that failed while the server was unreachable.
    queueNotesSave(task.id, notesEl.value, saveStatusEl);
    const saved = await flushNotesSave();
    if (saved && saveStatusEl?.isConnected) {
      setSavedNoteStatus(saveStatusEl, 'Saved just now');
      showToast('Notes saved.');
    }
  });

  /* ----- Materials: upload, view, download, delete ----- */
  const token = state.detailToken;
  const fileInput = $('detail-file-input');
  const uploadBtn = $('upload-file-btn');
  const dropzone = $('materials-dropzone');
  const materialsPanel = $('materials-panel');
  const fileListEl = $('detail-file-list');

  const openFilePicker = () => fileInput?.click();

  uploadBtn?.addEventListener('click', openFilePicker);
  dropzone?.addEventListener('click', openFilePicker);
  dropzone?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openFilePicker();
    }
  });

  fileInput?.addEventListener('change', async () => {
    const files = [...(fileInput.files || [])];
    fileInput.value = ''; // allow selecting the same file again later
    await handleMaterialUpload(task.id, files, token);
  });

  ['dragenter', 'dragover'].forEach((eventName) => {
    dropzone?.addEventListener(eventName, (event) => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      dropzone.classList.add('is-dragging');
    });
  });
  ['dragleave', 'dragend'].forEach((eventName) => {
    dropzone?.addEventListener(eventName, (event) => {
      event.preventDefault();
      dropzone.classList.remove('is-dragging');
    });
  });
  dropzone?.addEventListener('drop', async (event) => {
    event.preventDefault();
    dropzone.classList.remove('is-dragging');
    await handleMaterialUpload(task.id, [...(event.dataTransfer?.files || [])], token);
  });

  // Dropping a file elsewhere in the panel should never make the browser navigate away.
  materialsPanel?.addEventListener('dragover', (event) => event.preventDefault());
  materialsPanel?.addEventListener('drop', (event) => event.preventDefault());

  fileListEl?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-delete-file]');
    if (!button) return;
    const fileId = button.dataset.deleteFile;
    const meta = state.detailFiles.get(fileId);
    if (!window.confirm(`Delete “${meta?.name || 'this file'}”? This cannot be undone.`)) return;

    try {
      await deleteFile(fileId);
      if (token === state.detailToken && state.currentRoute.name === 'task' && state.currentRoute.id === task.id) {
        showToast('File deleted.');
        await refreshDetailFiles(task.id, token);
      }
    } catch (error) {
      console.error('DueLine: could not delete file.', error);
      showToast(`Could not delete the file: ${error.message || 'unknown error'}`, 'error');
    }
  });

  refreshDetailFiles(task.id, token);

  /* ----- Reference links ----- */
  $('detail-link-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorEl = $('detail-link-error');
    const labelInput = $('detail-link-label');
    const urlInput = $('detail-link-url');
    const showLinkError = (message) => {
      errorEl.textContent = message;
      errorEl.hidden = false;
    };
    errorEl.hidden = true;

    const label = labelInput.value.trim();
    const rawUrl = urlInput.value.trim();
    if (!rawUrl) return showLinkError('Paste a reference URL first.');

    // Accept "example.com/notes" and turn it into "https://example.com/notes".
    let candidate = rawUrl;
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) candidate = `https://${candidate}`;

    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      return showLinkError('That does not look like a valid URL. Try https://example.com.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return showLinkError('Only http and https links are allowed.');
    }

    const newLink = {
      id: makeClientId('link'),
      label: label || parsed.hostname.replace(/^www\./, ''),
      url: parsed.href,
    };

    state.busyJobs += 1;
    try {
      // Save any half-typed notes first so this link update never races them.
      await flushNotesSave();
      if (!state.profile) return;

      const current = getCachedTaskById(task.id);
      if (!current) throw new Error('This task no longer exists.');

      const updated = await updateTask(task.id, { links: [...(current.links || []), newLink] });
      if (!updated) throw new Error('Task not found.');
      showToast('Reference link added.');
      renderRoute({ scroll: false });
    } catch (error) {
      if (!handleAuthFailure(error)) showLinkError(error.message || 'Could not save this link.');
    } finally {
      state.busyJobs -= 1;
    }
  });

  $('detail-link-list')?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-remove-link]');
    if (!button) return;
    const linkId = button.dataset.removeLink;
    const before = getCachedTaskById(task.id);
    if (!before) return;
    const link = (before.links || []).find((item) => item.id === linkId);
    if (!link) return;
    if (!window.confirm(`Remove the link “${link.label}”?`)) return;

    state.busyJobs += 1;
    try {
      await flushNotesSave();
      if (!state.profile) return;

      const current = getCachedTaskById(task.id);
      if (!current) throw new Error('This task no longer exists.');

      const updated = await updateTask(task.id, { links: (current.links || []).filter((item) => item.id !== linkId) });
      if (!updated) throw new Error('Task not found.');
      showToast('Reference link removed.');
      renderRoute({ scroll: false });
    } catch (error) {
      if (!handleAuthFailure(error)) showToast(error.message || 'Could not remove the link.', 'error');
    } finally {
      state.busyJobs -= 1;
    }
  });
}

/* -------------------------------------------------------------------------- */
/* 13. Add / edit task dialog                                                 */
/* -------------------------------------------------------------------------- */

function showTaskError(message) {
  dom.taskFormError.textContent = message;
  dom.taskFormError.hidden = false;
}

function hideTaskError() {
  dom.taskFormError.hidden = true;
  dom.taskFormError.textContent = '';
}

function closeTaskDialog() {
  if (dom.taskDialog.open) dom.taskDialog.close();
  else state.editingTaskId = null;
}

/** Close the dialog when leaving the app view without triggering anything else. */
function closeTaskDialogSilently() {
  if (dom.taskDialog?.open) dom.taskDialog.close();
  state.editingTaskId = null;
}

/**
 * Open the dialog for a new task (no ID) or an existing task (with ID).
 */
async function openTaskDialog(taskId = null) {
  if (!state.profile) return;

  // Save pending notes first so editing a task never works from stale data.
  await flushNotesSave();
  if (!state.profile) return;

  const task = taskId ? getCachedTaskById(taskId) : null;
  if (taskId && !task) {
    showToast('That task no longer exists.', 'error');
    return;
  }

  state.editingTaskId = task ? task.id : null;
  updateSubjectSuggestions();
  hideTaskError();

  if (task) {
    dom.taskDialogEyebrow.textContent = 'Update task';
    dom.taskDialogTitle.textContent = 'Edit details';
    dom.taskSaveBtn.textContent = 'Save changes';
    dom.taskDeleteBtn.hidden = false;

    dom.taskTitle.value = task.title;
    dom.taskSubject.value = task.subject;
    dom.taskCategory.value = task.category;
    dom.taskPriority.value = task.priority;
    dom.taskDeadline.value = toDateTimeLocalValue(new Date(task.deadline));
    dom.taskAnnounced.value = toDateTimeLocalValue(new Date(task.announcedAt));
    dom.taskNotes.value = task.notes || '';
  } else {
    const now = new Date();
    const defaultDeadline = new Date(now.getTime() + DAY_MS);

    dom.taskDialogEyebrow.textContent = 'New task';
    dom.taskDialogTitle.textContent = 'Add a deadline';
    dom.taskSaveBtn.textContent = 'Add task';
    dom.taskDeleteBtn.hidden = true;

    dom.taskTitle.value = '';
    dom.taskSubject.value = '';
    dom.taskCategory.value = 'Assignment';
    dom.taskPriority.value = 'medium';
    dom.taskDeadline.value = toDateTimeLocalValue(defaultDeadline);
    dom.taskAnnounced.value = toDateTimeLocalValue(now);
    dom.taskNotes.value = '';
  }

  dom.taskDialog.showModal();
  window.setTimeout(() => dom.taskTitle.focus(), 30);
}

async function handleTaskSubmit(event) {
  event.preventDefault();
  if (dom.taskSaveBtn.disabled) return;
  hideTaskError();

  const title = dom.taskTitle.value.trim();
  const subject = dom.taskSubject.value.trim();
  const deadlineValue = dom.taskDeadline.value;
  const announcedValue = dom.taskAnnounced.value;

  if (!title) return showTaskError('Give this task a short, clear title.');
  if (!subject) return showTaskError('Add the subject, for example “Data Structures”.');
  if (!deadlineValue) return showTaskError('Choose a deadline date and time.');

  const deadline = new Date(deadlineValue);
  if (!Number.isFinite(deadline.getTime())) return showTaskError('That deadline date is not valid.');

  const announced = announcedValue ? new Date(announcedValue) : new Date();
  if (!Number.isFinite(announced.getTime())) {
    return showTaskError('The “Announced on” date is not valid. Pick a date or clear the field.');
  }
  if (announced.getTime() >= deadline.getTime()) {
    return showTaskError('“Announced on” must be earlier than the deadline. Move it back by an hour or more.');
  }

  const payload = {
    title,
    subject,
    category: dom.taskCategory.value,
    priority: dom.taskPriority.value,
    deadline: deadline.toISOString(),
    announcedAt: announced.toISOString(),
    notes: dom.taskNotes.value,
  };

  const editId = state.editingTaskId;
  dom.taskSaveBtn.disabled = true;

  try {
    if (editId) {
      const updated = await updateTask(editId, payload);
      if (!updated) throw new Error('This task no longer exists.');
      closeTaskDialog();
      showToast('Task updated.');
    } else {
      await createTask(payload);
      closeTaskDialog();
      showToast('Task added to your schedule.');
    }
    renderRoute({ scroll: false });
  } catch (error) {
    if (!handleAuthFailure(error)) showTaskError(error.message || 'Could not save this task.');
  } finally {
    dom.taskSaveBtn.disabled = false;
  }
}

async function handleTaskDelete() {
  const id = state.editingTaskId;
  if (!id) return;
  const task = getCachedTaskById(id);
  if (!task) {
    closeTaskDialog();
    return;
  }

  const confirmed = window.confirm(
    `Delete “${task.title}”?\n\nIts uploaded files, reference links, and notes will also be removed. This cannot be undone.`
  );
  if (!confirmed) return;

  state.busyJobs += 1;
  try {
    await flushNotesSave();
    if (!state.profile) return;
    await deleteTask(id);
    closeTaskDialog();
    showToast('Task deleted.');

    if (state.currentRoute.name === 'task' && state.currentRoute.id === id) {
      window.history.replaceState(null, '', '#/dashboard');
      renderRoute({ scroll: true });
    } else {
      renderRoute({ scroll: false });
    }
  } catch (error) {
    if (!handleAuthFailure(error)) showTaskError(error.message || 'Could not delete this task.');
  } finally {
    state.busyJobs -= 1;
  }
}

/* -------------------------------------------------------------------------- */
/* 14. Notifications, backup, import/export, sample data, reset               */
/* -------------------------------------------------------------------------- */

async function handleNotificationToggle() {
  if (!('Notification' in window)) {
    showToast('This browser does not support desktop notifications.', 'error');
    return;
  }

  // Turning an active switch off.
  if (notificationsAreOn()) {
    state.settings = saveSettings({ notifications: false });
    showToast('Browser reminders turned off.');
    renderRoute({ scroll: false });
    return;
  }

  let permission;
  try {
    permission = Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
  } catch (error) {
    console.warn('DueLine: notification permission request failed.', error);
    permission = 'denied';
  }

  if (permission === 'granted') {
    state.settings = saveSettings({ notifications: true });
    showToast('Browser reminders are on.');
    renderRoute({ scroll: false });
    checkBrowserNotifications(); // send an immediate summary if something needs attention
  } else {
    state.settings = saveSettings({ notifications: false });
    showToast(
      permission === 'denied'
        ? 'Notifications are blocked for this page. Allow them in your browser settings and try again.'
        : 'Notification permission was not granted, so reminders stay off.',
      'error'
    );
    renderRoute({ scroll: false });
  }
}

function exportSchedule() {
  try {
    const tasks = getCachedTasks();
    const payload = {
      app: 'DueLine',
      version: 1,
      exportedAt: new Date().toISOString(),
      profile: state.profile
        ? { name: state.profile.name, semester: state.profile.semester, section: state.profile.section }
        : null,
      tasks,
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `dueline-schedule-${localDateKey(new Date())}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast(`Exported ${plural(tasks.length, 'task')}. Keep the .json file somewhere safe.`);
  } catch (error) {
    console.error('DueLine: export failed.', error);
    showToast(`Export failed: ${error.message || 'unknown error'}`, 'error');
  }
}

/** Delete stored files for tasks that no longer exist after a replace/import. */
async function cleanupOrphanedFiles(previousTasks, nextTasks) {
  const keepIds = new Set(nextTasks.map((task) => task.id));
  const removedIds = [...new Set(previousTasks.map((task) => task.id))].filter((id) => !keepIds.has(id));
  for (const id of removedIds) {
    try {
      await deleteFilesForTask(id);
    } catch (error) {
      console.warn(`DueLine: could not clean up files for removed task ${id}.`, error);
    }
  }
}

async function handleImportFile(event) {
  const input = event.target;
  const file = input.files?.[0];
  input.value = ''; // allow importing the same filename again
  if (!file) return;

  if (file.size > 5 * 1024 * 1024) {
    showToast('That backup is larger than 5 MB. Is it really a DueLine JSON export?', 'error');
    return;
  }

  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    showToast('Import failed: the file is not valid JSON.', 'error');
    return;
  }

  const rawTasks = Array.isArray(data) ? data : data?.tasks;
  if (!Array.isArray(rawTasks)) {
    showToast('Import failed: expected a DueLine backup with a “tasks” list.', 'error');
    return;
  }

  const previousTasks = [...getCachedTasks()];
  const confirmed = window.confirm(
    `Import ${plural(rawTasks.length, 'task')} from this backup?\n\nThis replaces your current ${plural(previousTasks.length, 'task')}. Uploaded files for surviving task IDs stay in place.`
  );
  if (!confirmed) return;

  state.busyJobs += 1;
  try {
    await flushNotesSave();
    if (!state.profile) return;
    const result = await replaceTasks(rawTasks);
    resetTaskFilters();
    resetCalendarState();
    await cleanupOrphanedFiles(previousTasks, result.tasks);
    const skippedText = result.skipped > 0 ? ` Skipped ${result.skipped} invalid ${result.skipped === 1 ? 'entry' : 'entries'}.` : '';
    showToast(`Imported ${plural(result.tasks.length, 'task')}.${skippedText}`);
    if (!state.profile) return;
    renderRoute({ scroll: false });
    checkBrowserNotifications();
  } catch (error) {
    if (handleAuthFailure(error)) return;
    console.error('DueLine: import failed.', error);
    showToast(`Import failed: ${error.message || 'unknown error'}`, 'error');
  } finally {
    state.busyJobs -= 1;
  }
}

async function handleLoadSampleClick() {
  const previousTasks = [...getCachedTasks()];
  if (previousTasks.length > 0) {
    const confirmed = window.confirm(
      `Replace your current ${plural(previousTasks.length, 'task')} with the 10-task sample schedule?\n\nYour profile stays as it is. Uploaded files for removed tasks will be deleted.`
    );
    if (!confirmed) return;
  }

  state.busyJobs += 1;
  try {
    await flushNotesSave();
    if (!state.profile) return;
    const result = await replaceTasks(buildSampleTasks(new Date()));
    resetTaskFilters();
    resetCalendarState();
    await cleanupOrphanedFiles(previousTasks, result.tasks);
    showToast('Sample schedule loaded: 10 tasks with a live 48-hour crunch window.');
    if (!state.profile) return;
    renderRoute({ scroll: false });
    checkBrowserNotifications();
  } catch (error) {
    if (handleAuthFailure(error)) return;
    console.error('DueLine: could not load sample data.', error);
    showToast(`Could not load sample data: ${error.message || 'unknown error'}`, 'error');
  } finally {
    state.busyJobs -= 1;
  }
}

async function handleResetProfile() {
  const confirmed = window.confirm(
    'Reset your account data?\n\nThis permanently deletes every task saved to your DueLine account, clears reminder settings and all uploaded materials from this browser, and logs you out. Your account stays so you can log back in. Export a backup first if you need one.'
  );
  if (!confirmed) return;

  // Stop any queued notes save and wait for one already in flight before the
  // tasks it targets are deleted.
  if (state.noteTimer) window.clearTimeout(state.noteTimer);
  state.noteTimer = null;
  state.pendingNotes = null;

  state.busyJobs += 1;
  try {
    await state.notesChain;
    await resetAllData();
  } catch (error) {
    if (handleAuthFailure(error)) return;
    console.error('DueLine: reset failed.', error);
    showToast(`Could not reset all data: ${error.message || 'unknown error'}`, 'error');
    renderRoute({ scroll: false });
    return;
  } finally {
    state.busyJobs -= 1;
  }

  state.profile = null;
  state.settings = { notifications: false };
  state.notifiedKeys.clear();
  resetTaskFilters();
  resetCalendarState();
  try {
    window.sessionStorage.removeItem(NOTIFIED_KEY);
  } catch {
    // Session storage is optional.
  }

  window.history.replaceState(null, '', '#/dashboard');
  openAuth('login');
  showToast('Your account tasks and local data were reset. Log in again to start fresh.');
}

/* -------------------------------------------------------------------------- */
/* 15. Realistic sample semester                                              */
/* -------------------------------------------------------------------------- */

/**
 * Build ten relative-to-now sample tasks so the demo never goes stale:
 *   • 2 tasks due within 48h (DSA +9h, Java lab exam +31h)
 *   • 1 overdue task (-5h) so the red alert state is visible
 *   • Those same 3 tasks sit within 36h of each other -> crunch window
 *   • 1 completed task, plus tasks spread across the coming weeks
 */
function buildSampleTasks(now = new Date()) {
  const base = now.getTime();
  const at = (hoursFromNow) => new Date(base + hoursFromNow * HOUR_MS).toISOString();
  const ago = (hours) => at(-hours);

  return [
    {
      id: 'sample-dsa-assignment-2',
      title: 'DSA Assignment 2 — AVL Trees & Hashing',
      subject: 'Data Structures',
      category: 'Assignment',
      priority: 'high',
      announcedAt: ago(168),
      deadline: at(9),
      notes: 'Submit both parts in one PDF named 23CS_DSA_A2.pdf.\n\n1. Insert 34, 12, 47, 8, 25, 60, 19 into an AVL tree. Show every rotation.\n2. Hash 21, 34, 45, 66, 77 into a table of size 11 using h(k) = k mod 11. Compare separate chaining with linear probing.\n3. Add a short time-complexity table for search, insert, and delete.',
      links: [
        { id: 'sample-link-1', label: 'AVL rotations — video refresher', url: 'https://www.youtube.com/results?search_query=avl+tree+rotations' },
        { id: 'sample-link-2', label: 'VisuAlgo — BST & AVL visualiser', url: 'https://visualgo.net/en/bst' },
        { id: 'sample-link-3', label: 'Starter repository', url: 'https://github.com/' },
      ],
      completed: false,
      completedAt: null,
      createdAt: ago(168),
    },
    {
      id: 'sample-java-lab-exam',
      title: 'Java Lab Exam — Collections & Exception Handling',
      subject: 'Java Programming',
      category: 'Lab Exam',
      priority: 'high',
      announcedAt: ago(96),
      deadline: at(31),
      notes: 'Lab exam in Lab 3 (2 hours, one computer per student).\n\nPrograms to revise:\n• ArrayList vs LinkedList\n• HashMap frequency count\n• Custom exception for invalid input\n• try-with-resources file reading\n\nBring your Java record and college ID. Upload output screenshots to the lab portal before you leave.',
      links: [
        { id: 'sample-link-4', label: 'Oracle — Collections tutorial', url: 'https://docs.oracle.com/javase/tutorial/collections/' },
      ],
      completed: false,
      completedAt: null,
      createdAt: ago(96),
    },
    {
      id: 'sample-dl-internal-1',
      title: 'Digital Logic — Internal Assessment 1',
      subject: 'Digital Logic',
      category: 'Internal',
      priority: 'medium',
      announcedAt: ago(240),
      deadline: at(-5),
      notes: 'Covers K-maps (up to 4 variables), multiplexers, and flip-flop conversions.\n\nRe-do the tutorial sheet problems and write truth tables neatly. Closed book, 45 minutes.\n\nThis one slipped past its deadline — submit the answer sheet at the faculty desk today.',
      links: [],
      completed: false,
      completedAt: null,
      createdAt: ago(240),
    },
    {
      id: 'sample-dl-assignment-2',
      title: 'Digital Logic Assignment 2 — Sequential Circuits',
      subject: 'Digital Logic',
      category: 'Assignment',
      priority: 'medium',
      announcedAt: ago(30),
      deadline: at(90),
      notes: 'Design and explain a 4-bit synchronous counter using JK flip-flops. Simplify the next-state equations with K-maps and include the timing diagram.\n\nHandwritten submission, stapled, with name and USN on the first page.',
      links: [],
      completed: false,
      completedAt: null,
      createdAt: ago(30),
    },
    {
      id: 'sample-math-internal-1',
      title: 'Discrete Mathematics — Internal Test 1',
      subject: 'Discrete Mathematics',
      category: 'Internal',
      priority: 'high',
      announcedAt: ago(40),
      deadline: at(140),
      notes: 'Syllabus: set theory, relations, functions, and mathematical induction.\n\nPractice the previous two years’ question papers. Show all steps for 6-mark proofs. Bring a non-programmable calculator.',
      links: [],
      completed: false,
      completedAt: null,
      createdAt: ago(40),
    },
    {
      id: 'sample-dsa-lab-exam',
      title: 'DSA Lab Exam — Trees & Graphs',
      subject: 'Data Structures',
      category: 'Lab Exam',
      priority: 'high',
      announcedAt: ago(72),
      deadline: at(219),
      notes: 'Lab exam on tree traversals and graph algorithms. Be ready to write BFS, DFS, and Dijkstra without looking at notes, then execute them on the given input file within the lab slot.',
      links: [],
      completed: false,
      completedAt: null,
      createdAt: ago(72),
    },
    {
      id: 'sample-java-mini-project',
      title: 'Java Mini Project — Phase 1',
      subject: 'Java Programming',
      category: 'Project',
      priority: 'medium',
      announcedAt: ago(24),
      deadline: at(296),
      notes: 'Phase 1 deliverable: problem statement, use-case diagram, class diagram, and a working console prototype for the Student Result Management System.\n\nCommit the code to your GitHub repo and upload the short design report (max 6 pages) as PDF.',
      links: [
        { id: 'sample-link-5', label: 'Project repository', url: 'https://github.com/' },
      ],
      completed: false,
      completedAt: null,
      createdAt: ago(24),
    },
    {
      id: 'sample-dl-lab-record',
      title: 'Digital Logic Lab Record',
      subject: 'Digital Logic',
      category: 'Other',
      priority: 'low',
      announcedAt: ago(48),
      deadline: at(432),
      notes: 'Complete experiments 1–8 with neat circuit diagrams, truth tables, and verified outputs. Get every page signed by the lab in-charge before the final lab.',
      links: [],
      completed: false,
      completedAt: null,
      createdAt: ago(48),
    },
    {
      id: 'sample-math-assignment-2',
      title: 'Discrete Mathematics — Assignment 2',
      subject: 'Discrete Mathematics',
      category: 'Assignment',
      priority: 'low',
      announcedAt: ago(12),
      deadline: at(576),
      notes: 'Solve the problem set on counting principles, recurrence relations, and graph colouring. Submit handwritten solutions with question numbers clearly marked. A group of two is allowed.',
      links: [],
      completed: false,
      completedAt: null,
      createdAt: ago(12),
    },
    {
      id: 'sample-java-assignment-1',
      title: 'Java Assignment 1 — OOP Banking System',
      subject: 'Java Programming',
      category: 'Assignment',
      priority: 'high',
      announcedAt: ago(288),
      deadline: at(-24),
      notes: 'Banking system with savings and current accounts, custom exceptions for insufficient balance, and file-based transaction history.\n\nSubmitted on time. Feedback: add JUnit tests in the next iteration.',
      links: [],
      completed: true,
      completedAt: ago(48),
      createdAt: ago(288),
    },
  ];
}

function resetCalendarState() {
  const now = new Date();
  state.calendarCursor = startOfMonth(now);
  state.calendarSelected = localDateKey(now);
}

/* -------------------------------------------------------------------------- */
/* 16. Global event wiring                                                    */
/* -------------------------------------------------------------------------- */

/* ----- "Done" confirmation dialog ----- */

function openDoneDialog(task) {
  state.doneTaskId = task.id;
  state.doneBusy = false;
  dom.doneTaskTitle.textContent = task.title;
  dom.doneConfirmBtn.disabled = false;
  dom.doneCancelBtn.disabled = false;
  dom.doneConfirmBtn.textContent = 'Confirm Done';
  if (!dom.doneDialog.open) dom.doneDialog.showModal();
}

function closeDoneDialogSilently() {
  state.doneTaskId = null;
  state.doneBusy = false;
  if (!dom.doneDialog) return;
  if (dom.doneDialog.open) dom.doneDialog.close();
  dom.doneConfirmBtn.disabled = false;
  dom.doneCancelBtn.disabled = false;
  dom.doneConfirmBtn.textContent = 'Confirm Done';
}

/**
 * Entry point for every Done / Undo button. Active tasks ask for confirmation
 * first; completed tasks go straight back to active with no prompt.
 */
function handleToggleDone(taskId) {
  const task = getCachedTaskById(taskId);
  if (!task) {
    showToast('That task no longer exists.', 'error');
    return;
  }

  if (!task.completed) {
    openDoneDialog(task);
    return;
  }

  updateTaskCompletion(taskId, false);
}

/** Send a completion change to the API and redraw the current view. */
async function updateTaskCompletion(taskId, completed) {
  state.busyJobs += 1;
  try {
    await flushNotesSave();
    if (!state.profile) return false;

    const updated = await updateTask(taskId, { completed });
    if (!updated) throw new Error('Task not found.');
    showToast(updated.completed ? `“${updated.title}” marked as done.` : `“${updated.title}” moved back to active.`);
    renderRoute({ scroll: false });
    return true;
  } catch (error) {
    if (handleAuthFailure(error)) return false;
    showToast(`Could not update the task: ${error.message || 'unknown error'}`, 'error');
    return false;
  } finally {
    state.busyJobs -= 1;
  }
}

/** Confirm Done: only now is the task actually marked as completed. */
async function handleDoneConfirm() {
  if (state.doneBusy) return;
  const taskId = state.doneTaskId;
  if (!taskId) {
    closeDoneDialogSilently();
    return;
  }

  state.doneBusy = true;
  dom.doneConfirmBtn.disabled = true;
  dom.doneCancelBtn.disabled = true;
  dom.doneConfirmBtn.textContent = 'Saving…';
  state.busyJobs += 1;
  try {
    await flushNotesSave();
    if (!state.profile) {
      closeDoneDialogSilently();
      return;
    }

    const updated = await updateTask(taskId, { completed: true });
    if (!updated) throw new Error('This task no longer exists.');
    closeDoneDialogSilently();
    showToast(`“${updated.title}” marked as done.`);
    renderRoute({ scroll: false });
  } catch (error) {
    if (handleAuthFailure(error)) {
      closeDoneDialogSilently();
      return;
    }
    state.doneBusy = false;
    dom.doneConfirmBtn.disabled = false;
    dom.doneCancelBtn.disabled = false;
    dom.doneConfirmBtn.textContent = 'Confirm Done';
    showToast(`Could not update the task: ${error.message || 'unknown error'}`, 'error');
  } finally {
    state.busyJobs -= 1;
  }
}

/**
 * One delegated click handler covers task buttons rendered in any view:
 * add-task, open-task, toggle-done, edit-task, and clear-filters.
 */
function handleDocumentClick(event) {
  const target = event.target.closest('[data-action]');
  if (!target) return;

  const action = target.dataset.action;
  const id = target.dataset.id;

  switch (action) {
    case 'add-task':
      event.preventDefault();
      openTaskDialog();
      break;
    case 'toggle-done':
      if (id) handleToggleDone(id);
      break;
    case 'open-task':
      if (id) navigate(`#/task/${encodeURIComponent(id)}`);
      break;
    case 'edit-task':
      if (id) openTaskDialog(id);
      break;
    case 'clear-filters':
      resetTaskFilters();
      if (state.currentRoute.name === 'tasks') renderRoute({ scroll: false });
      break;
    default:
      break;
  }
}

function bindEvents() {
  // Auth screen: tabs + form
  dom.welcomeForm.addEventListener('submit', handleAuthSubmit);
  dom.authTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      if (!state.authBusy) setAuthMode(tab.dataset.authTab);
    });
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (state.authBusy) return;
      event.preventDefault();
      const next = state.authMode === 'login' ? 'signup' : 'login';
      setAuthMode(next, { focus: false });
      dom.authTabs.find((item) => item.dataset.authTab === next)?.focus();
    });
  });

  // Sidebar Log out
  dom.sidebarLogout.addEventListener('click', handleLogout);

  // Hash-based SPA navigation (back/forward buttons and direct links work too)
  window.addEventListener('hashchange', handleHashChange);

  // Sidebar / mobile drawer
  dom.mobileMenuBtn.addEventListener('click', toggleSidebar);
  dom.mobileAddBtn.addEventListener('click', () => openTaskDialog());
  dom.sidebarBackdrop.addEventListener('click', closeSidebar);
  dom.sidebar.addEventListener('click', (event) => {
    if (event.target.closest('a')) closeSidebar();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && dom.sidebar.classList.contains('is-open')) closeSidebar();
  });
  window.addEventListener('resize', () => {
    if (window.innerWidth > 1024) closeSidebar();
  });

  // Global alert banner and delegated task actions
  dom.alertBanner.addEventListener('click', handleAlertAction);
  document.addEventListener('click', handleDocumentClick);

  // Add/edit task dialog
  dom.taskForm.addEventListener('submit', handleTaskSubmit);
  dom.taskDialogClose.addEventListener('click', closeTaskDialog);
  dom.taskCancelBtn.addEventListener('click', closeTaskDialog);
  dom.taskDeleteBtn.addEventListener('click', handleTaskDelete);
  dom.taskDialog.addEventListener('click', (event) => {
    // A click whose target is the <dialog> itself landed on the backdrop.
    if (event.target === dom.taskDialog) closeTaskDialog();
  });
  dom.taskDialog.addEventListener('close', () => {
    state.editingTaskId = null;
    hideTaskError();
  });

  // Confirm "Done" dialog: Cancel / backdrop / Esc dismiss; only Confirm saves.
  dom.doneConfirmBtn.addEventListener('click', handleDoneConfirm);
  dom.doneCancelBtn.addEventListener('click', () => {
    if (!state.doneBusy) closeDoneDialogSilently();
  });
  dom.doneDialog.addEventListener('cancel', (event) => {
    // Keep the dialog open while the completion request is in flight.
    if (state.doneBusy) event.preventDefault();
    else closeDoneDialogSilently();
  });
  dom.doneDialog.addEventListener('click', (event) => {
    if (event.target === dom.doneDialog && !state.doneBusy) closeDoneDialogSilently();
  });
  dom.doneDialog.addEventListener('close', () => {
    state.doneTaskId = null;
    state.doneBusy = false;
    dom.doneConfirmBtn.disabled = false;
    dom.doneCancelBtn.disabled = false;
    dom.doneConfirmBtn.textContent = 'Confirm Done';
  });

  // If the deadline is moved before the announced time, pull "announced" back automatically.
  dom.taskDeadline.addEventListener('change', () => {
    const deadline = new Date(dom.taskDeadline.value);
    const announced = new Date(dom.taskAnnounced.value);
    if (
      Number.isFinite(deadline.getTime()) &&
      Number.isFinite(announced.getTime()) &&
      announced.getTime() >= deadline.getTime()
    ) {
      dom.taskAnnounced.value = toDateTimeLocalValue(new Date(deadline.getTime() - HOUR_MS));
    }
  });

  // Never lose half-typed notes when the tab closes or becomes hidden.
  window.addEventListener('beforeunload', () => flushNotesSave());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushNotesSave();
    else {
      // Coming back to the tab: catch the countdowns up at once, then check reminders.
      liveRefresh();
      checkBrowserNotifications();
    }
  });
}

/* -------------------------------------------------------------------------- */
/* 17. Boot                                                                   */
/* -------------------------------------------------------------------------- */

/** Validate a saved JWT on load, then enter the app — or show the login screen. */
async function restoreSession() {
  if (!getAuthToken()) {
    openAuth('login');
    return;
  }

  openAuth('login', { loading: true });
  try {
    const profile = await getCurrentUser();
    await getTasks(); // fill the in-memory cache before the first render
    enterApp(profile);
  } catch (error) {
    logoutUser();
    state.profile = null;
    const expired = error.status === 401;
    openAuth('login', {
      message: expired
        ? 'Your session has expired. Please log in again.'
        : error.message || 'Could not reach the DueLine server. Please check that the backend is running and try again.',
    });
  }
}

function boot() {
  bindEvents();
  state.settings = getSettings();
  resetCalendarState();

  // Reminder check every minute while the tab is open (safe to run even on the auth screen).
  window.setInterval(checkBrowserNotifications, 60_000);

  // Live countdowns: refresh whatever view is open every 30 seconds.
  // liveRefresh() skips itself while the auth screen or a dialog is up.
  window.setInterval(liveRefresh, LIVE_TICK_MS);

  restoreSession();
}

boot();
