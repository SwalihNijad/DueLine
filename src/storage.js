/**
 * storage.js — DueLine's data layer.
 *
 * Three stores, each with one clear job:
 *   • Backend API (Express + MongoDB) -> account and tasks. Task calls send the
 *     saved JWT as `Authorization: Bearer <token>`.
 *   • localStorage                   -> ONLY the JWT token, plus the small UI
 *     settings object (notification switch). The user profile is never stored
 *     here; it always comes from the API.
 *   • IndexedDB                      -> uploaded files (Blobs). They stay on this
 *     device because large PDFs and images do not belong in MongoDB or a JSON
 *     backup.
 *
 * The rest of the app never touches fetch, storage keys, or IndexedDB directly;
 * it calls the functions exported here. That keeps persistence in one file.
 *
 * API base URL
 * ------------
 * Defaults to http://localhost:5000/api. To point at another server without
 * editing this file, either set `window.DUELINE_API_BASE_URL` before app.js
 * loads, or run this once in the browser console and reload:
 *   localStorage.setItem('dueline.apiBaseUrl', 'https://your-api.example.com/api');
 */

import { CATEGORIES, PRIORITIES } from './scheduler.js';

const KEYS = {
  token: 'dueline.token.v1',
  settings: 'dueline.settings.v1',
  apiOverride: 'dueline.apiBaseUrl',
  legacyProfile: 'dueline.profile.v1',
  legacyTasks: 'dueline.tasks.v1',
};

const DB_NAME = 'dueline-materials';
const DB_VERSION = 1;
const STORE_NAME = 'files';

/** Reject files larger than 25 MB so one upload cannot fill the browser quota. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

const DEFAULT_SETTINGS = { notifications: false };
const DEFAULT_API_BASE_URL = 'http://localhost:5000/api';

/** Resolve the API base URL once when this module loads. */
function resolveApiBaseUrl() {
  let override = '';
  try {
    override = globalThis.localStorage?.getItem(KEYS.apiOverride) || '';
  } catch {
    // localStorage can be unavailable in private modes; fall back to the default.
  }
  const raw = override || globalThis.DUELINE_API_BASE_URL || DEFAULT_API_BASE_URL;
  return String(raw).replace(/\/+$/, '');
}

/** Configurable API root, e.g. http://localhost:5000/api (no trailing slash). */
export const API_BASE_URL = resolveApiBaseUrl();

/* -------------------------------------------------------------------------- */
/* In-memory cache                                                            */
/* -------------------------------------------------------------------------- */

// The UI renders synchronously from this cache; getTasks() refreshes it from
// the API. Mutations below update it as soon as the server confirms a change.
let taskCache = [];
let tasksLoaded = false;
let currentUser = null;

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

/** Create a reasonably unique ID without needing any library. */
function makeId(prefix) {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `${prefix}_${uuid}`;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Parse JSON from localStorage, returning `fallback` for missing/corrupt data. */
function readJson(key, fallback) {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch (error) {
    console.warn(`DueLine: could not read "${key}" from localStorage.`, error);
    return fallback;
  }
}

/** Write JSON to localStorage and turn quota/security errors into readable ones. */
function writeJson(key, value) {
  try {
    globalThis.localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.error(`DueLine: could not write "${key}" to localStorage.`, error);
    throw new Error('Browser storage is unavailable or full. Please free some space and try again.');
  }
}

function isValidDateValue(value) {
  if (typeof value !== 'string' && typeof value !== 'number' && !(value instanceof Date)) return false;
  return Number.isFinite(new Date(value).getTime());
}

function toIsoDate(value, fallback) {
  return isValidDateValue(value) ? new Date(value).toISOString() : fallback;
}

/* -------------------------------------------------------------------------- */
/* JWT token (localStorage)                                                   */
/* -------------------------------------------------------------------------- */

/** Return the saved JWT, or null when nobody is logged in. */
export function getAuthToken() {
  try {
    const token = globalThis.localStorage?.getItem(KEYS.token);
    return typeof token === 'string' && token.trim() ? token : null;
  } catch {
    return null;
  }
}

/** True when a JWT is present. The server still decides whether it is valid. */
export function isLoggedIn() {
  return Boolean(getAuthToken());
}

function storeAuthToken(token) {
  try {
    globalThis.localStorage.setItem(KEYS.token, token);
  } catch (error) {
    console.error('DueLine: could not save the login token.', error);
    throw new Error('Browser storage is unavailable, so your login could not be remembered. Please enable site storage and try again.');
  }
}

function removeAuthToken() {
  try {
    globalThis.localStorage?.removeItem(KEYS.token);
  } catch (error) {
    console.warn('DueLine: could not clear the login token.', error);
  }
}

/* -------------------------------------------------------------------------- */
/* API client                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Call the DueLine API and return parsed JSON.
 * Errors carry `status` (HTTP code, or 0 when the server cannot be reached) so
 * the UI can tell "session expired" (401) apart from other failures.
 */
async function apiRequest(path, { method = 'GET', body, auth = true } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  if (auth) {
    const token = getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (cause) {
    const error = new Error(`Could not reach the DueLine server at ${API_BASE_URL}. Check that the backend is running and try again.`);
    error.status = 0;
    error.cause = cause;
    throw error;
  }

  // Read as text first so an empty 204/500 body cannot crash JSON parsing.
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    const message = (data && (data.message || data.error)) || `Request failed with status ${response.status}.`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }

  return data;
}

/* -------------------------------------------------------------------------- */
/* Auth helpers                                                               */
/* -------------------------------------------------------------------------- */

/** Save the token + profile returned by register/login. */
function acceptAuthResponse(data) {
  if (!data || typeof data.token !== 'string' || !data.token) {
    throw new Error('The server did not return a login token. Please try again.');
  }
  if (!data.user || typeof data.user !== 'object') {
    throw new Error('The server did not return your profile. Please try again.');
  }
  storeAuthToken(data.token);
  currentUser = data.user;
  return { token: data.token, user: data.user };
}

/** Create an account and log in. Returns { token, user }. */
export async function registerUser({ name, email, password, semester, section } = {}) {
  const data = await apiRequest('/auth/register', {
    method: 'POST',
    auth: false,
    body: { name, email, password, semester, section },
  });
  return acceptAuthResponse(data);
}

/** Log in with email + password. Returns { token, user }. */
export async function loginUser({ email, password } = {}) {
  const data = await apiRequest('/auth/login', {
    method: 'POST',
    auth: false,
    body: { email, password },
  });
  return acceptAuthResponse(data);
}

/** Ask the API who the saved token belongs to. Returns the user profile. */
export async function getCurrentUser() {
  if (!getAuthToken()) {
    const error = new Error('Please log in to continue.');
    error.status = 401;
    throw error;
  }
  const data = await apiRequest('/auth/me');
  const user = data?.user || data;
  if (!user || !user.id) throw new Error('The server returned an invalid user profile.');
  currentUser = user;
  return user;
}

/**
 * Forget the token and the local task cache. This is synchronous and never
 * throws, so it is safe to call from error handlers. Uploaded files stay in
 * IndexedDB (use Reset or deleteTask to remove them).
 */
export function logoutUser() {
  removeAuthToken();
  currentUser = null;
  taskCache = [];
  tasksLoaded = false;
}

/** The last profile fetched from the API, or null. Not persisted. */
export function getCurrentUserCache() {
  return currentUser;
}

/* -------------------------------------------------------------------------- */
/* Task validation / normalisation                                            */
/* -------------------------------------------------------------------------- */

/**
 * Keep only safe, well-formed reference links (http/https only).
 * This prevents imported backups or API data from injecting `javascript:` links.
 */
function sanitizeLinks(links) {
  if (!Array.isArray(links)) return [];
  const clean = [];
  for (const link of links) {
    if (!link || typeof link !== 'object') continue;
    const rawUrl = String(link.url ?? '').trim();
    if (!rawUrl) continue;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      const label = String(link.label ?? '').trim() || parsed.hostname.replace(/^www\./, '');
      clean.push({
        id: typeof link.id === 'string' && link.id.trim() ? link.id.trim() : makeId('link'),
        label,
        url: parsed.href,
      });
    } catch {
      // Not a valid URL: silently skip it.
    }
  }
  return clean;
}

/**
 * Build a clean task object from user input, optionally merging it over an
 * existing task. Unknown fields are dropped so stored data stays predictable.
 *
 * This uses the frontend's field names (`announcedAt`, `deadline`); the API
 * uses `announcedDate` and `dueDate`. See taskFromApi() and toApiPayload().
 */
function normalizeTask(input, existing = null, nowIso = new Date().toISOString()) {
  if (!input || typeof input !== 'object') throw new Error('Task data must be an object.');

  const source = input;
  const previous = existing || {};

  const title = String(source.title ?? previous.title ?? '').trim();
  if (!title) throw new Error('A task needs a title.');

  if (!isValidDateValue(source.deadline ?? previous.deadline)) {
    throw new Error('A task needs a valid deadline.');
  }
  const deadline = new Date(source.deadline ?? previous.deadline).toISOString();

  const announcedSource = source.announcedAt ?? previous.announcedAt;
  const announcedAt = isValidDateValue(announcedSource)
    ? new Date(announcedSource).toISOString()
    : nowIso;

  const category = CATEGORIES.includes(source.category)
    ? source.category
    : CATEGORIES.includes(previous.category)
      ? previous.category
      : 'Other';

  const priority = PRIORITIES.includes(source.priority)
    ? source.priority
    : PRIORITIES.includes(previous.priority)
      ? previous.priority
      : 'medium';

  const subject = String(source.subject ?? previous.subject ?? '').trim() || 'General';
  const notes = String(source.notes ?? previous.notes ?? '');
  const links = source.links !== undefined ? sanitizeLinks(source.links) : sanitizeLinks(previous.links);

  const completed = source.completed !== undefined
    ? Boolean(source.completed)
    : Boolean(previous.completed);

  let completedAt = null;
  if (completed) {
    if (isValidDateValue(source.completedAt)) completedAt = new Date(source.completedAt).toISOString();
    else if (previous.completed && isValidDateValue(previous.completedAt)) completedAt = previous.completedAt;
    else completedAt = nowIso;
  }

  return {
    id: previous.id || (typeof source.id === 'string' && source.id.trim() ? source.id.trim() : makeId('task')),
    title,
    subject,
    category,
    priority,
    announcedAt,
    deadline,
    notes,
    links,
    completed,
    completedAt,
    createdAt: previous.createdAt || toIsoDate(source.createdAt, nowIso),
    updatedAt: nowIso,
  };
}

/* -------------------------------------------------------------------------- */
/* API <-> frontend task mapping                                              */
/* -------------------------------------------------------------------------- */

/** Convert an API task (announcedDate/dueDate) into the frontend shape. */
function taskFromApi(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Task data from the server is not an object.');

  const id = String(raw.id ?? raw._id ?? '').trim();
  if (!id) throw new Error('A task from the server is missing its id.');

  const createdAt = toIsoDate(raw.createdAt, new Date().toISOString());
  const updatedAt = toIsoDate(raw.updatedAt, createdAt);

  return normalizeTask(
    {
      ...raw,
      id,
      announcedAt: raw.announcedAt ?? raw.announcedDate,
      deadline: raw.deadline ?? raw.dueDate,
    },
    { id, createdAt },
    updatedAt
  );
}

/** Convert a frontend task into the fields the API expects. */
function toApiPayload(task) {
  return {
    title: task.title,
    subject: task.subject,
    category: task.category,
    priority: task.priority,
    announcedDate: task.announcedAt,
    dueDate: task.deadline,
    completed: task.completed,
    notes: task.notes,
    links: (task.links || []).map((link) => ({ label: link.label, url: link.url })),
  };
}

/**
 * Build a PUT body containing only the fields in `patch`. Partial updates keep
 * a notes autosave from overwriting a simultaneous link or completion change.
 */
function toApiPatchPayload(merged, patch) {
  const has = (key) => Object.prototype.hasOwnProperty.call(patch, key);
  const body = {};
  if (has('title')) body.title = merged.title;
  if (has('subject')) body.subject = merged.subject;
  if (has('category')) body.category = merged.category;
  if (has('priority')) body.priority = merged.priority;
  if (has('announcedAt')) body.announcedDate = merged.announcedAt;
  if (has('deadline')) body.dueDate = merged.deadline;
  if (has('completed')) body.completed = merged.completed;
  if (has('notes')) body.notes = merged.notes;
  if (has('links')) body.links = merged.links.map((link) => ({ label: link.label, url: link.url }));
  return body;
}

function unwrapTask(data) {
  return data && typeof data === 'object' && data.task ? data.task : data;
}

/* -------------------------------------------------------------------------- */
/* Task CRUD (backend API, cached in memory)                                  */
/* -------------------------------------------------------------------------- */

/**
 * Fetch every task for the logged-in user from the API and refresh the cache.
 * Other views read the cache synchronously through getCachedTasks().
 * @returns {Promise<object[]>}
 */
export async function getTasks() {
  const data = await apiRequest('/tasks');
  const rawTasks = Array.isArray(data) ? data : data?.tasks;
  if (!Array.isArray(rawTasks)) throw new Error('The server returned an unexpected task list.');

  const tasks = [];
  for (const raw of rawTasks) {
    try {
      tasks.push(taskFromApi(raw));
    } catch (error) {
      console.warn('DueLine: skipped a task the server returned in an unreadable shape.', error);
    }
  }

  taskCache = tasks;
  tasksLoaded = true;
  return taskCache;
}

/** Last fetched task list (newest first). Never triggers a network request. */
export function getCachedTasks() {
  return taskCache;
}

/** Find one task in the local cache, or null. Never triggers a network request. */
export function getCachedTaskById(id) {
  return taskCache.find((task) => task.id === id) || null;
}

/** True once getTasks() has succeeded for the current login. */
export function areTasksLoaded() {
  return tasksLoaded;
}

/**
 * Create a task through the API.
 * Accepts { title, subject, category, priority, deadline, announcedAt?, notes?, links? }.
 * @returns {Promise<object>} the saved task (with the server-generated id)
 */
export async function createTask(input) {
  const nowIso = new Date().toISOString();
  const prepared = normalizeTask(input, null, nowIso);
  const data = await apiRequest('/tasks', { method: 'POST', body: toApiPayload(prepared) });
  const saved = taskFromApi(unwrapTask(data));

  taskCache = [saved, ...taskCache.filter((task) => task.id !== saved.id)];
  tasksLoaded = true;
  return saved;
}

/**
 * Partially update a task through the API. Only supplied fields change.
 * Resolves to the updated task, or null when it no longer exists (404).
 */
export async function updateTask(id, patch) {
  const existing = taskCache.find((task) => task.id === id);
  if (!existing) return null;

  const nowIso = new Date().toISOString();
  const merged = normalizeTask({ ...existing, ...patch }, existing, nowIso);

  let data;
  try {
    data = await apiRequest(`/tasks/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: toApiPatchPayload(merged, patch || {}),
    });
  } catch (error) {
    if (error.status === 404) {
      taskCache = taskCache.filter((task) => task.id !== id);
      return null;
    }
    throw error;
  }

  const updated = taskFromApi(unwrapTask(data));
  const index = taskCache.findIndex((task) => task.id === id);
  if (index !== -1) {
    taskCache = [...taskCache.slice(0, index), updated, ...taskCache.slice(index + 1)];
  }
  return updated;
}

/**
 * Delete a task through the API and remove its IndexedDB files.
 * Resolves to true when it existed, false when the server already had no such task.
 */
export async function deleteTask(id) {
  let existed = true;
  try {
    await apiRequest(`/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch (error) {
    if (error.status === 404) existed = false;
    else throw error;
  }

  taskCache = taskCache.filter((task) => task.id !== id);

  // File cleanup should never stop the task itself from being deleted.
  try {
    await deleteFilesForTask(id);
  } catch (error) {
    console.warn('DueLine: task deleted, but its IndexedDB files could not be removed.', error);
  }
  return existed;
}

/**
 * Validate a batch of raw tasks (used by import and sample data).
 * Invalid entries are skipped; duplicate IDs receive a fresh ID.
 * @returns {{ tasks: object[], skipped: number }}
 */
function prepareTasks(rawTasks) {
  if (!Array.isArray(rawTasks)) throw new Error('Task backup must be an array.');
  const nowIso = new Date().toISOString();
  const seenIds = new Set();
  const tasks = [];
  let skipped = 0;

  for (const raw of rawTasks) {
    try {
      const incomingId = typeof raw?.id === 'string' && raw.id.trim() ? raw.id.trim() : makeId('task');
      const createdAt = toIsoDate(raw?.createdAt, nowIso);
      const prepared = normalizeTask(
        { ...raw, id: incomingId, createdAt },
        { id: incomingId, createdAt },
        nowIso
      );
      if (seenIds.has(prepared.id)) prepared.id = makeId('task');
      seenIds.add(prepared.id);
      tasks.push(prepared);
    } catch {
      skipped += 1;
    }
  }

  return { tasks, skipped };
}

/**
 * Replace the user's whole task list (JSON import and Load Sample Data).
 *
 * The API only exposes single-task endpoints, so this creates all new tasks
 * first (rolling them back if one fails), then deletes the previous tasks, and
 * finally re-reads the list so the cache matches the server exactly.
 * @returns {Promise<{ tasks: object[], skipped: number }>}
 */
export async function replaceTasks(rawTasks) {
  const { tasks: prepared, skipped } = prepareTasks(rawTasks);
  const previous = [...taskCache];
  const created = [];

  // Create phase: if anything fails, remove what we already created so the
  // student's old list is still intact.
  try {
    for (const task of prepared) {
      const data = await apiRequest('/tasks', { method: 'POST', body: toApiPayload(task) });
      created.push(taskFromApi(unwrapTask(data)));
    }
  } catch (error) {
    for (const task of created) {
      try {
        await apiRequest(`/tasks/${encodeURIComponent(task.id)}`, { method: 'DELETE' });
      } catch {
        console.warn(`DueLine: could not roll back task ${task.id} after a failed replace.`);
      }
    }
    throw error;
  }

  // Delete phase: every task that was in the old list goes away.
  let removalFailures = 0;
  for (const oldTask of previous) {
    try {
      await apiRequest(`/tasks/${encodeURIComponent(oldTask.id)}`, { method: 'DELETE' });
    } catch (error) {
      if (error.status !== 404) {
        removalFailures += 1;
        console.warn(`DueLine: old task ${oldTask.id} was not removed.`, error);
      }
    }
  }

  // Sync the cache with what the server actually holds now.
  try {
    await getTasks();
  } catch (error) {
    taskCache = [...created].reverse();
    tasksLoaded = true;
    console.warn('DueLine: could not refresh tasks after replacing them.', error);
  }

  if (removalFailures > 0) {
    throw new Error('The new tasks were saved, but some old tasks could not be removed. Refresh to see your list and try again.');
  }
  return { tasks: taskCache, skipped };
}

/* -------------------------------------------------------------------------- */
/* Settings (localStorage)                                                    */
/* -------------------------------------------------------------------------- */

export function getSettings() {
  const stored = readJson(KEYS.settings, {});
  return {
    notifications: Boolean(stored?.notifications),
  };
}

export function saveSettings(patch) {
  const next = { ...getSettings(), ...(patch || {}) };
  const clean = { notifications: Boolean(next.notifications) };
  writeJson(KEYS.settings, clean);
  return clean;
}

export function clearSettings() {
  try {
    globalThis.localStorage?.removeItem(KEYS.settings);
  } catch (error) {
    console.warn('DueLine: could not clear settings.', error);
  }
}

/* -------------------------------------------------------------------------- */
/* Reset (account tasks + this device)                                        */
/* -------------------------------------------------------------------------- */

/**
 * Delete every task saved to the account through the API, then clear the JWT,
 * reminder settings, legacy local data, and all uploaded files on this device.
 * The account itself is kept, so the student can log in again.
 *
 * If any task deletion fails, the error is thrown and the token/settings/files
 * stay in place; tasks already deleted are removed from the cache too.
 */
export async function resetAllData() {
  // Start from the server's list, not a possibly stale cache.
  const tasks = await getTasks();

  for (const task of tasks) {
    try {
      await apiRequest(`/tasks/${encodeURIComponent(task.id)}`, { method: 'DELETE' });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    taskCache = taskCache.filter((cached) => cached.id !== task.id);
  }

  taskCache = [];
  tasksLoaded = false;
  currentUser = null;
  removeAuthToken();

  for (const key of [KEYS.settings, KEYS.legacyProfile, KEYS.legacyTasks]) {
    try {
      globalThis.localStorage?.removeItem(key);
    } catch (error) {
      console.warn(`DueLine: could not remove "${key}".`, error);
    }
  }

  try {
    await clearFiles();
  } catch (error) {
    console.warn('DueLine: could not clear IndexedDB files.', error);
  }
}

/* -------------------------------------------------------------------------- */
/* Uploaded materials (IndexedDB — always local to this device)               */
/* -------------------------------------------------------------------------- */

let databasePromise = null;

/** Open (and cache) the IndexedDB database that stores uploaded files. */
function openDatabase() {
  if (!globalThis.indexedDB) {
    return Promise.reject(new Error('This browser does not support IndexedDB, so file uploads are unavailable.'));
  }
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        // Index lets us quickly find every file that belongs to one task.
        store.createIndex('taskId', 'taskId', { unique: false });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      // If another tab upgrades the database, close this connection cleanly.
      db.onversionchange = () => {
        db.close();
        databasePromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      databasePromise = null;
      reject(request.error || new Error('Could not open the materials database.'));
    };
  });

  return databasePromise;
}

/**
 * Run one IndexedDB transaction and resolve when it commits.
 * `operation(store)` must return the IDBRequest whose result we want back.
 */
async function runTransaction(mode, operation) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    let request;
    let tx;

    try {
      tx = db.transaction(STORE_NAME, mode);
      request = operation(tx.objectStore(STORE_NAME));
    } catch (error) {
      reject(error);
      return;
    }

    tx.oncomplete = () => resolve(request ? request.result : undefined);
    tx.onerror = () => reject(tx.error || new Error('A materials database transaction failed.'));
    tx.onabort = () => reject(tx.error || new Error('A materials database transaction was aborted.'));
  });
}

/** Convert a stored record into metadata (without the heavy Blob). */
function toFileMeta(record) {
  return {
    id: record.id,
    taskId: record.taskId,
    name: record.name,
    type: record.type,
    size: record.size,
    uploadedAt: record.uploadedAt,
  };
}

/**
 * Save an uploaded File/Blob for a task in IndexedDB.
 * @returns {Promise<object>} file metadata (id, name, type, size, uploadedAt)
 */
export async function addFile(taskId, file) {
  if (!taskId) throw new Error('Files must belong to a task.');
  if (!(file instanceof Blob)) throw new Error('Please choose a valid file to upload.');
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`"${file.name || 'File'}" is larger than 25 MB. Please upload a smaller file.`);
  }

  const record = {
    id: makeId('file'),
    taskId,
    name: String(file.name || 'Untitled file'),
    type: String(file.type || 'application/octet-stream'),
    size: Number(file.size || 0),
    uploadedAt: new Date().toISOString(),
    blob: file,
  };

  await runTransaction('readwrite', (store) => store.put(record));
  return toFileMeta(record);
}

/** List the files attached to one task (newest first), without their Blobs. */
export async function getFilesForTask(taskId) {
  const rows = await runTransaction('readonly', (store) => store.index('taskId').getAll(taskId));
  return (rows || [])
    .map(toFileMeta)
    .sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
}

/** Fetch one complete file record, including its Blob, for viewing/downloading. */
export async function getFile(id) {
  const record = await runTransaction('readonly', (store) => store.get(id));
  return record || null;
}

/** Delete a single uploaded file. */
export async function deleteFile(id) {
  await runTransaction('readwrite', (store) => store.delete(id));
}

/** Delete every file attached to a task (used by deleteTask and reset). */
export async function deleteFilesForTask(taskId) {
  await runTransaction('readwrite', (store) => {
    const index = store.index('taskId');
    const keysRequest = index.getAllKeys(taskId);
    keysRequest.onsuccess = () => {
      for (const key of keysRequest.result) store.delete(key);
    };
    return keysRequest;
  });
}

/** Remove every uploaded file from IndexedDB. */
export async function clearFiles() {
  await runTransaction('readwrite', (store) => store.clear());
}
