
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

export const MAX_FILE_BYTES = 25 * 1024 * 1024;

const DEFAULT_SETTINGS = { notifications: false };
const DEFAULT_API_BASE_URL = 'http://localhost:5000/api';

function resolveApiBaseUrl() {
  let override = '';
  try {
    override = globalThis.localStorage?.getItem(KEYS.apiOverride) || '';
  } catch {
  }
  const raw = override || globalThis.DUELINE_API_BASE_URL || DEFAULT_API_BASE_URL;
  return String(raw).replace(/\/+$/, '');
}

export const API_BASE_URL = resolveApiBaseUrl();


let taskCache = [];
let tasksLoaded = false;
let currentUser = null;


function makeId(prefix) {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `${prefix}_${uuid}`;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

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


export function getAuthToken() {
  try {
    const token = globalThis.localStorage?.getItem(KEYS.token);
    return typeof token === 'string' && token.trim() ? token : null;
  } catch {
    return null;
  }
}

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

export async function registerUser({ name, email, password, semester, section } = {}) {
  const data = await apiRequest('/auth/register', {
    method: 'POST',
    auth: false,
    body: { name, email, password, semester, section },
  });
  return acceptAuthResponse(data);
}

export async function loginUser({ email, password } = {}) {
  const data = await apiRequest('/auth/login', {
    method: 'POST',
    auth: false,
    body: { email, password },
  });
  return acceptAuthResponse(data);
}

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

export function logoutUser() {
  removeAuthToken();
  currentUser = null;
  taskCache = [];
  tasksLoaded = false;
}

export function getCurrentUserCache() {
  return currentUser;
}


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
    }
  }
  return clean;
}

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

export function getCachedTasks() {
  return taskCache;
}

export function getCachedTaskById(id) {
  return taskCache.find((task) => task.id === id) || null;
}

export function areTasksLoaded() {
  return tasksLoaded;
}

export async function createTask(input) {
  const nowIso = new Date().toISOString();
  const prepared = normalizeTask(input, null, nowIso);
  const data = await apiRequest('/tasks', { method: 'POST', body: toApiPayload(prepared) });
  const saved = taskFromApi(unwrapTask(data));

  taskCache = [saved, ...taskCache.filter((task) => task.id !== saved.id)];
  tasksLoaded = true;
  return saved;
}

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

export async function deleteTask(id) {
  let existed = true;
  try {
    await apiRequest(`/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch (error) {
    if (error.status === 404) existed = false;
    else throw error;
  }

  taskCache = taskCache.filter((task) => task.id !== id);

  try {
    await deleteFilesForTask(id);
  } catch (error) {
    console.warn('DueLine: task deleted, but its IndexedDB files could not be removed.', error);
  }
  return existed;
}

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

export async function replaceTasks(rawTasks) {
  const { tasks: prepared, skipped } = prepareTasks(rawTasks);
  const previous = [...taskCache];
  const created = [];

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


export async function resetAllData() {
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


let databasePromise = null;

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
        store.createIndex('taskId', 'taskId', { unique: false });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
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

export async function getFilesForTask(taskId) {
  const rows = await runTransaction('readonly', (store) => store.index('taskId').getAll(taskId));
  return (rows || [])
    .map(toFileMeta)
    .sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
}

export async function getFile(id) {
  const record = await runTransaction('readonly', (store) => store.get(id));
  return record || null;
}

export async function deleteFile(id) {
  await runTransaction('readwrite', (store) => store.delete(id));
}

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

export async function clearFiles() {
  await runTransaction('readwrite', (store) => store.clear());
}
