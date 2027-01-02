# DueLine

**Semester deadlines, without the panic.**

DueLine is a calm semester deadline tracker for college students. It turns every assignment, lab exam, internal assessment, and project into a visible runway — *announced → today → deadline* — and warns you before several deadlines pile up into a crunch.

- **Frontend:** plain **HTML5, CSS3, and vanilla JavaScript (ES modules)**. No frameworks, no build step, no external fonts.
- **Backend:** a small **Node.js + Express + MongoDB** API in [`server/`](server/) for accounts and synced tasks.
- **Attachments:** uploaded files (PDFs, slides, images) still live only in this browser's **IndexedDB**.

---

## 1. The problem

College deadlines rarely arrive one at a time. A lab record, two assignments, and an internal test can all land in the same week, and the default reaction is to notice only when the nearest one is already overdue.

Most to-do apps show a flat list with a date. DueLine is built around three questions a student actually asks:

1. **How much of the runway is already gone?** Every task gets a timeline bar from the day it was announced to its deadline.
2. **Is a pile-up coming?** Any two active deadlines within 48 hours of each other form a *crunch window* and are flagged automatically.
3. **What do I do first?** Each task gets an auto-split, day-by-day milestone plan based on the days remaining.

Accounts and tasks are saved to your own DueLine account on the server, so the same schedule follows you to any browser you log in from. Uploaded materials stay on the device where you added them.

---

## 2. Features

| Area | What it does |
| --- | --- |
| **Log In / Sign Up** | Full-screen split layout: a minimal brand panel on the left and a clean tabbed form on the right (stacks on mobile). The password field has a show/hide eye toggle. Accounts use email + password; passwords are hashed with bcrypt on the server and sessions use a JWT. Inline errors cover invalid credentials, duplicate emails, and a server that is not reachable. |
| **Dashboard** | Global alert banner (overdue / due within 48h / crunch), four stat cards (Active Tasks, Due in 48h, Crunch Days, Completed), and active tasks grouped into **This Week**, **Next Week**, **Later This Month**, plus **Beyond This Month** when needed. |
| **All Tasks** | Live search (title, subject, category, notes), filters for category and status, and three sort orders: Soonest Deadline, Highest Priority, Recently Added. |
| **Timeline** | Stacked horizontal bars for every active task, showing elapsed time, time remaining, a *Today* marker, and the urgency colour. |
| **Calendar** | Month grid with coloured deadline dots (up to three per day, plus a `+N` overflow). Click any date to see the deadlines due that day. Month navigation and a *Today* button. |
| **Subjects** | Active tasks grouped by subject, fullest subject first, with a relative workload bar and badges for urgent tasks and crunch membership. |
| **Assignment workspace** | Click **View** on any task: full timeline, metadata, auto-saving notes, an auto-generated day-by-day plan, and **Materials Corner**. |
| **Materials Corner** | Top-right of the workspace. Upload files by click or drag-and-drop (stored in this browser's IndexedDB, max 25 MB each), then view, download, or delete them. Reference links can be added and removed; only `http` / `https` URLs are accepted. |
| **Task cards** | Title, subject, category, priority dot, live countdown, mini timeline, urgency colour, **Done / Undo**, and **View**. Marking an active task done opens a short confirmation dialog first; Undo still works with one click. |
| **Settings & backup** | Account summary with **Log out**, browser notification switch, JSON export, JSON import, and **Reset account data** (deletes all tasks on the server, clears local data, and logs out). |
| **Reminders** | In-app alert banner on every view, plus optional native browser notifications (one summary per check, de-duplicated for the session). |
| **Responsive layout** | Dark sidebar on desktop; slide-in navigation drawer with backdrop on tablet and phone; tested from 360 px upward. |
| **Accessibility** | Semantic landmarks, labelled controls, native `<dialog>` with focus trapping, keyboard-operable dropzone, ARIA live regions, visible focus rings, and reduced-motion support. |

---

## 3. How the scheduling logic works

All pure scheduling rules live in `src/scheduler.js` — no DOM, no storage, no network, easy to unit test.

### `getTaskTimeline(task, now)`

Returns the numbers every view renders:

- `progressPercent` — elapsed ÷ total, clamped to 0–100 and rounded to one decimal.
- `remainingMs` — negative once overdue.
- `overdue` — `true` only for incomplete tasks past their deadline.
- `urgency`:
  - `done` — completed task,
  - `critical` (red) — overdue or **48 hours or less** remaining,
  - `warning` (amber) — **more than 48 hours and up to 4 days** (96 hours) remaining,
  - `safe` (green) — **more than 4 days** remaining.
- `countdownLabel` — e.g. `4d 6h left`, `18h 30m left`, `45m left`, `Overdue by 5h 3m`, or `Completed`.
- Plus `totalMs`, `elapsedMs`, `daysLeft`, `hoursLeft`, `minutesLeft`, `overdueDays`, `overdueHours`, `overdueMinutes`, and parsed `announcedAt` / `deadline` dates.

### `detectCrunchWindows(tasks, windowHours = 48)`

Looks at every pair of **incomplete** tasks with valid deadlines. If two deadlines are at most `windowHours` apart, **both** tasks are flagged. A chain of deadlines (0h, 40h, 80h) flags all three, because each end is paired through the middle. Overdue tasks are included when they pair with another task. Returns a `Set` of task IDs.

### `generateMilestones(daysLeft)`

Turns a number of days into a suggested plan:

| Days left | Plan |
| --- | --- |
| 0 or less (overdue, due today, or invalid input) | 1 step: *Deadline reached* (submit / talk to the teacher). |
| 1 | 2 steps for day 1: finish the core and submit. |
| 2–7 | One step per day, day 1 through the deadline day, ending with *Final review & submission*. |
| 8 or more | 7 evenly spaced phases across the remaining days, always strictly increasing and ending on the deadline day. |

The workspace calculates days left as `Math.ceil(remainingMs / DAY_MS)` (completed tasks use 0 days, shown as reference steps).

### Other exports

`getUrgentTasks(tasks, now, windowHours = 48)`, `formatCountdown(ms)`, `clamp(value, min, max)`, and the constants `MINUTE_MS`, `HOUR_MS`, `DAY_MS`, `URGENT_HOURS`, `WARNING_HOURS`, `CATEGORIES`, and `PRIORITIES`.

---

## 4. Project structure

```
DueLine/
├── index.html                  # App shell, auth screen, icon sprite, dialogs
├── style.css                   # Design tokens, layout, components, responsive rules
├── src/
│   ├── scheduler.js            # Pure scheduling logic (no DOM, no storage, no network)
│   ├── storage.js              # API client + auth helpers + IndexedDB file storage
│   └── app.js                  # State, routing, rendering, events, browser APIs
├── tests/
│   └── scheduler.test.js       # Unit tests for scheduler.js (node:test)
├── server/
│   ├── package.json            # express, mongoose, cors, dotenv, bcryptjs, jsonwebtoken
│   ├── .env.example            # Copy to server/.env and fill in real secrets
│   ├── index.js                # Express app, CORS, JSON parser, /api routes, error handler
│   ├── models/
│   │   ├── User.js             # name, email, passwordHash, semester, section
│   │   └── Task.js             # userId, title, subject, category, priority, dates, notes, links
│   ├── middleware/
│   │   ├── auth.js             # Verifies Bearer JWT and sets req.userId
│   │   └── asyncHandler.js     # Forwards rejected promises to the error handler
│   └── routes/
│       ├── auth.js             # POST /register, POST /login, GET /me
│       └── tasks.js            # GET /, POST /, PUT /:id, DELETE /:id (user-scoped)
├── .github/
│   └── workflows/
│       └── ci.yml              # Runs `node --test` on Node 20 for pushes / PRs
├── .gitignore                  # Ignores node_modules/ and .env files
├── package.json                # "type": "module", test + static serve scripts
└── README.md
```

### What each file owns

- **`src/scheduler.js`** — timeline maths, urgency bands, crunch detection, milestone generation, urgent-task filtering. It has no imports and never touches `window`, `document`, or the network.
- **`src/storage.js`** — the only file that talks to the API, `localStorage`, and `IndexedDB`. It keeps the JWT under `dueline.token.v1`, stores the small UI settings object under `dueline.settings.v1`, and keeps an in-memory task cache so views can render synchronously while every create/update/delete goes through the API. It maps API fields (`announcedDate`, `dueDate`, `_id`) to the frontend shape (`announcedAt`, `deadline`, `id`). Uploaded files live in the `dueline-materials` IndexedDB database (`files` store, indexed by `taskId`).
- **`src/app.js`** — everything visual: a small `state` object, the auth gate, hash routing (`#/dashboard`, `#/tasks`, `#/timeline`, `#/calendar`, `#/subjects`, `#/settings`, `#/task/<id>`), one render function per view, the add/edit dialog, the Done confirmation dialog, notes auto-save, file uploads, links, notifications, and import/export.
- **`index.html`** — the static shell: an inline SVG symbol sprite (no icon fonts or CDNs), the split-screen auth section, sidebar, alert banner, `#view` container, native `<dialog>` elements for the task form and Done confirmation, and the toast region.
- **`style.css`** — CSS custom properties for colour, type, and spacing. Urgency colours are applied through `.u-safe`, `.u-warning`, `.u-critical`, and `.u-done` classes that set `--u`, `--u-bg`, and `--u-line` for their children.
- **`server/`** — the Express + MongoDB API. Passwords are hashed with `bcryptjs`; `GET /api/auth/me` and every `/api/tasks` route require `Authorization: Bearer <token>`. Every task query includes `userId: req.userId`, so one account can never read, change, or delete another account's tasks.

---

## 5. Running it locally

You need **Node.js 20 or newer** (developed on Node 22) and a MongoDB database — either a free **MongoDB Atlas M0** cluster (no local install needed) or a local MongoDB server.

### 5.1 Start the backend (`server/`)

```bash
cd server
npm install
```

Create `server/.env` by copying `server/.env.example`, then fill in real values:

```env
MONGO_URI=mongodb+srv://dueline_user:YOUR_PASSWORD@cluster0.abcde.mongodb.net/dueline?retryWrites=true&w=majority
JWT_SECRET=replace-with-a-long-random-string
PORT=5000
```

- **`MONGO_URI`** — connection string for your database. `server/.env` is git-ignored; never commit it.
- **`JWT_SECRET`** — a long random string used to sign login tokens. Generate one with:
  ```bash
  node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
  ```
- **`PORT`** — port for the API (default `5000`).

Then start the API:

```bash
npm run dev     # nodemon, restarts on file changes
# or
npm start       # plain node index.js
```

Check it is alive at <http://localhost:5000/api/health>. It should return JSON like `{ "status": "ok", "database": "connected", ... }`.

#### Getting a free MongoDB Atlas M0 cluster

1. Sign up / log in at [mongodb.com/cloud/atlas](https://www.mongodb.com/cloud/atlas) and create a **free M0** cluster.
2. Under **Database Access**, add a database user (username + password). Use this user in `MONGO_URI`.
3. Under **Network Access**, add your current IP address — or `0.0.0.0/0` for a quick local demo (less restrictive; fine for a class project, tighten it for anything real).
4. Click **Connect → Drivers** on the cluster and copy the Node.js connection string. Replace `<password>` with your user's password and add a database name such as `dueline` before the `?`:
   `mongodb+srv://dueline_user:YOUR_PASSWORD@cluster0.abcde.mongodb.net/dueline?retryWrites=true&w=majority`
5. Paste it into `server/.env` as `MONGO_URI` and start the backend as shown above.

> Prefer a local database? Install MongoDB Community Server, run `mongod`, and set `MONGO_URI=mongodb://127.0.0.1:27017/dueline`.

### 5.2 Serve the frontend

Because the app uses **ES modules**, browsers require it to be served over `http://` (opening `index.html` directly from disk with `file://` will not work). From the project root, in a **second terminal**:

```bash
# Option A: Node (no install; downloads `serve` on first run)
npm start

# Option B: Python
python -m http.server 8080
```

Open the printed address (for example <http://localhost:3000> or <http://localhost:8080>). There is nothing to build.

- On first visit you will see the **Log In / Sign Up** screen. Switch to **Sign Up**, create an account with your name, semester, section, email, and a password of at least 6 characters, and you are in.
- Your tasks and profile come from the API; your JWT stays in `localStorage` so reloading keeps you logged in until it expires (7 days) or you log out.
- The frontend calls `http://localhost:5000/api` by default. To point it at another API host without editing code, either set `window.DUELINE_API_BASE_URL` before `src/app.js` loads, or run this once in the browser console and reload:
  ```js
  localStorage.setItem('dueline.apiBaseUrl', 'https://your-api.example.com/api');
  ```

### Browser notes

- Desktop notifications need a secure context (`http://localhost` counts as secure) and your permission. The switch in **Settings** asks the browser for permission and shows a clear message if it is blocked.
- Notifications are checked when you enter the app, when you switch the reminder on, every minute while a tab is open, and when the tab becomes visible again. Notifications require an open tab.
- Uploaded files stay in this device's IndexedDB — they are not uploaded to the server or synced to other devices. Logging out does not delete them; **Reset account data** or deleting the task does.
- If the backend is not running, the auth screen shows a clear inline message instead of failing silently. If a session expires while you are using the app, the next request returns you to the login screen with an explanation.

---

## 6. API reference

All responses are JSON. Protected routes expect `Authorization: Bearer <token>`.

| Method | Endpoint | Auth | Body / notes | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/health` | No | — | `{ status, service, database, time }` |
| `POST` | `/api/auth/register` | No | `{ name, email, password, semester, section }` | `201` `{ token, user }` |
| `POST` | `/api/auth/login` | No | `{ email, password }` | `200` `{ token, user }` |
| `GET` | `/api/auth/me` | Yes | — | `200` `{ user }` |
| `GET` | `/api/tasks` | Yes | Only the logged-in user's tasks | `200` `{ tasks: [...] }` |
| `POST` | `/api/tasks` | Yes | `{ title, subject, category?, priority?, announcedDate?, dueDate, completed?, notes?, links? }` | `201` `{ task }` |
| `PUT` | `/api/tasks/:id` | Yes | Any subset of the task fields (partial update) | `200` `{ task }` |
| `DELETE` | `/api/tasks/:id` | Yes | — | `200` `{ ok: true, id }` |

- **Passwords** are hashed with `bcryptjs` before saving; the hash is never returned. `email` is stored lowercase and unique.
- **JWT** payload is `{ sub: <user _id> }` and expires after 7 days. The middleware verifies it, checks the user still exists, and sets `req.userId`.
- **Task ownership:** every task read/write/delete includes `userId: req.userId`. Requesting another user's task ID returns `404`.
- **Errors** look like `{ "message": "Invalid email or password." }` with an appropriate status (`400` validation, `401` auth, `404` missing, `409` duplicate email, `500` server).
- **Links** are stored as `{ label, url }` and only `http` / `https` URLs are kept. Categories are `Assignment`, `Lab Exam`, `Internal`, `Project`, `Other`; priorities are `high`, `medium`, `low`.
- The API uses `announcedDate` and `dueDate`; `src/storage.js` maps them to the frontend's `announcedAt` and `deadline` so the views and scheduler are unchanged.

---

## 7. Running the tests

Requires **Node.js 20 or newer** (developed on Node 22). There are no root dependencies to install.

```bash
node --test        # or: npm test
```

The GitHub Actions workflow in `.github/workflows/ci.yml` runs the same `node --test` command on every push and pull request.

### What the five tests check

1. **`getTaskTimeline` maths and urgency bands** — progress percentage, the exact 48-hour *critical* boundary, *warning* and *safe* bands, `2d 12h left` / `18h 30m left` labels, overdue overrun formatting (hours and minutes), progress clamped before *announced* and after the deadline, and completed tasks always reporting `done` / `Completed`.
2. **Boundaries and bad input** — exactly 4 days (96 hours) remaining counts as *warning*, and invalid dates or a `null` task throw a `TypeError`.
3. **`detectCrunchWindows`** — only active tasks in a close pair are flagged, the default 48-hour window vs. a custom 72-hour window, chain pairing (0h / 40h / 80h), no pairs means an empty set, and a non-positive window throws a `RangeError`.
4. **`generateMilestones`** — 0, negative, and invalid inputs produce the single *Deadline reached* step; 1 day gives two steps; every length from 2 to 7 gives one strictly increasing step per day ending in *Final review*; 8, 10, 14, 30, and 100 days give seven strictly increasing phases ending on the deadline day; decimal inputs are floored.
5. **`getUrgentTasks`** — returns active tasks that are overdue or inside the window, soonest first, uses the exact 48-hour boundary, supports a tighter 12-hour window, ignores completed tasks and bad dates, and handles an empty list.

The backend can be checked by hand with any HTTP client against `/api/health`, `/api/auth/register`, `/api/auth/login`, and the `/api/tasks` routes using the token returned at login.

---

## 8. Data, backup, and privacy

- **Where data lives:**
  - Profile, tasks, notes, links, and completion state → MongoDB via the DueLine API, scoped to your account.
  - JWT (the login token) and the browser-notification switch → `localStorage` on this device.
  - Uploaded files → `IndexedDB` on this device only.
- **Export** downloads `dueline-schedule-YYYY-MM-DD.json` containing:
  ```json
  { "app": "DueLine", "version": 1, "exportedAt": "…", "profile": { … }, "tasks": [ … ] }
  ```
- **Import** accepts that file (or a plain array of tasks), validates every entry, skips invalid ones and reports how many were skipped, and replaces your current task list in your account. Uploaded files for tasks that no longer exist are removed from IndexedDB.
- **Uploaded files are not included in JSON exports.** A backup carries tasks, notes, links, and completion state only — files stay in this browser's IndexedDB (the app says so in Settings).
- **Reset account data** deletes every task in your account through the API, clears the JWT, reminder setting, session reminder keys, and all IndexedDB files, then returns to the login screen. Your account itself is kept so you can log back in. It asks for confirmation first.

---

## 9. Design and code notes

- **Auth screen:** a full-viewport, edge-to-edge two-column split with no outer card. The left panel holds only the DueLine wordmark and one tagline; the right panel centers the Log In / Sign Up tabs and form with generous whitespace. On narrow screens the brand becomes a compact header above the form.
- **Done confirmation:** clicking **Done** on an active task (on a card or in the detail workspace) opens a native `<dialog>` titled **Mark task as completed?** with the task title, **Cancel**, and **Confirm Done**. Nothing is sent to the API until **Confirm Done** is pressed; **Undo** / **Mark as active** still works immediately with no confirmation.
- **Palette:** dark ink sidebar (`#18201c`), warm paper background (`#f2f2ee`), white cards, serif display headings, and a sans-serif body. Green, amber, and red are reserved for urgency so colour always means something.
- **Urgency tokens:** every component (task card, timeline row, day panel, subject row, workspace hero) reads `var(--u)`, `var(--u-bg)`, and `var(--u-line)` from a single `u-*` class, so colours stay consistent everywhere.
- **XSS safety:** all user-provided text is escaped before it is placed into `innerHTML` (the Done dialog sets the task title with `textContent`), the DOM never builds a `<script>` from data, and links are restricted to `http` / `https` in the UI, in storage, and in the API.
- **Hash routing:** views are plain functions that render into `#view`; back/forward buttons, refresh, and direct links (including `#/task/<id>`) all work without a server rewrite.
- **Notes auto-save:** typing debounces for 500 ms; saves are chained so an older request cannot overwrite a newer one. Pending notes are flushed before route changes, link edits, completion changes, logout, and unload. Inline status shows *Saving…*, *Saved to your account*, or *Not saved — try again*.
- **Live countdowns:** the open view re-renders from the real clock every 30 seconds and immediately when the tab becomes visible again, so countdown labels, urgency colours, stats, alert banner, week groups, and calendar dots never go stale. That refresh skips itself while you are typing in a field, while the task dialog, Done dialog, or mobile drawer is open, during uploads/imports/deletes, and in hidden tabs.
- **Service worker / offline:** there is intentionally no offline cache. If the API is unreachable, mutations show an inline or toast error rather than pretending to save.
- **Known scope limits:** no email verification, password reset, or profile editing endpoint; no recurring tasks; uploaded files do not sync between devices and are capped at 25 MB each; notifications require an open tab as described above.

---

## 10. Author

Built as a Semester 3 project. The code is commented throughout so a second-year engineering student can read it top to bottom and extend it — start with `src/scheduler.js`, then `tests/scheduler.test.js`, then `src/storage.js`, then `src/app.js`, and finally the files in `server/`. The backend and frontend are separate: `src/scheduler.js`, `tests/scheduler.test.js`, and `.github/workflows/ci.yml` do not depend on the server.
