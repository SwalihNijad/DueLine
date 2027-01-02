# DueLine

**Semester deadlines, without the panic.**

DueLine is a calm semester deadline tracker for college students. It turns every assignment, lab exam, internal assessment, and project into a visible runway from the day it was announced to its deadline.

---

## 1. Problem Statement

College deadlines rarely arrive one at a time. Assignments, lab records, internal tests, and projects can all land in the same week, and students usually notice only when the nearest deadline is already overdue.

Most to-do apps show a flat list with a date. DueLine is built around three questions a student actually asks:

1. **How much time is already gone?** Every task gets a timeline bar from announced date to deadline.
2. **Is a pile-up coming?** Any two active deadlines within 48 hours of each other form a *crunch window* and are flagged automatically.
3. **What should I do first?** Each task gets a simple day-by-day milestone plan based on the days remaining.

---

## 2. Approach / Explanation

- **Accounts and sync:** Users sign up or log in with email and password. The backend hashes passwords with bcrypt and issues a JWT; tasks are stored in MongoDB and scoped to the logged-in user.
- **Scheduling logic:** Pure functions in `src/scheduler.js` calculate progress, countdown labels, urgency bands (critical within 48 hours, warning within 4 days, safe beyond 4 days), crunch windows, and milestone plans. This file has no DOM or network code and is covered by unit tests.
- **Views:** A vanilla JavaScript SPA renders a Dashboard, All Tasks list, Timeline, Calendar, Subjects view, task workspace, and Settings page. All views read from the same task list and keep countdowns updated live.
- **Task workspace:** Each task has auto-saving notes, an auto-generated plan, reference links, and a Materials Corner for file attachments (stored locally in the browser's IndexedDB).
- **Done confirmation:** Clicking **Done** on an active task opens a confirmation dialog before the task is marked completed; Undo works immediately.
- **Auth screen:** A split-screen Log In / Sign Up page with a show/hide password toggle, inline validation, and clear error messages.
- **Settings:** Account summary, browser notification toggle, JSON export/import, logout, and reset account data.

### Project structure

```text
DueLine/
├── index.html              # App shell, auth screen, icon sprite, dialogs
├── style.css               # Design tokens, layout, components, responsive rules
├── src/
│   ├── scheduler.js        # Pure scheduling logic
│   ├── storage.js          # API client, auth helpers, IndexedDB file storage
│   └── app.js              # State, routing, rendering, events
├── tests/
│   └── scheduler.test.js   # Unit tests for scheduler.js
├── server/
│   ├── index.js            # Express app and /api routes
│   ├── models/             # User and Task schemas
│   ├── routes/             # Auth and task endpoints
│   ├── middleware/         # JWT verification and async error wrapper
│   ├── .env.example        # Environment variable template
│   └── package.json        # Backend dependencies
├── .github/workflows/ci.yml
├── .gitignore
├── package.json
└── README.md
```

---

## 3. Tech Stack Used

| Layer | Technology |
| --- | --- |
| Frontend | HTML5, CSS3, vanilla JavaScript (ES modules) |
| Backend | Node.js, Express.js |
| Database | MongoDB Atlas / MongoDB with Mongoose |
| Authentication | bcryptjs password hashing, JSON Web Tokens (jsonwebtoken) |
| Local file storage | Browser IndexedDB |
| Testing | Node.js built-in test runner (`node:test`) |
| Dev tooling | nodemon, dotenv, cors |
| Deployment-ready config | `.env` for secrets, `.gitignore` to exclude `.env` and `node_modules` |

No frontend framework, bundler, or build step is used.

---

## 4. Screenshots / Output


### Log In

![DueLine Log In screen](server/screenshots/login.png)

### Sign Up

![DueLine Sign Up screen](server/screenshots/signup.png)

### Dashboard

![DueLine Dashboard](server/screenshots/dashboard.png)

### Task Workspace

![DueLine Task Workspace](server/screenshots/task-detail.png)

### Settings

![DueLine Settings](server/screenshots/settings.png)

**Backend startup output**

```text
MongoDB connected.
DueLine API listening on http://localhost:5000
Health check: http://localhost:5000/api/health
```

**Health endpoint output** (`GET http://localhost:5000/api/health`)

```json
{
  "status": "ok",
  "service": "dueline-api",
  "database": "connected",
  "time": "2027-01-02T10:00:00.000Z"
}
```

**Test output** (`node --test`)

```text
# tests 5
# pass 5
# fail 0
```

---

## 5. Instructions to Run It

### Prerequisites

- Node.js 20 or newer
- A MongoDB connection string: either a free MongoDB Atlas M0 cluster or a local MongoDB server

### Step 1: Set up the database

1. Sign in at <https://cloud.mongodb.com> and create a free **M0** cluster (or open an existing one).
2. Under **Database Access**, create a database user with a username and password.
3. Under **Network Access**, add your current IP address (or `0.0.0.0/0` for local development).
4. Click **Connect → Drivers → Node.js** and copy the connection string.
5. Replace `<password>` with your database user's password and add the database name `dueline` before the `?`:

```text
mongodb+srv://USERNAME:PASSWORD@cluster0.xxxxx.mongodb.net/dueline?retryWrites=true&w=majority
```

For a local MongoDB server, use:

```text
mongodb://127.0.0.1:27017/dueline
```

### Step 2: Start the backend

From the project root:

```bash
cd server
npm install
```

Create `server/.env` (copy `server/.env.example`) and fill in:

```env
MONGO_URI=your_mongodb_connection_string
JWT_SECRET=your_long_random_secret
PORT=5000
```

Generate a JWT secret with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Then start the API:

```bash
npm run dev
```

or:

```bash
npm start
```

Check that it is running at <http://localhost:5000/api/health> — it should show `"database": "connected"`.

### Step 3: Serve the frontend

Open a second terminal in the project root:

```bash
npm start
```

or, without installing anything:

```bash
python -m http.server 8080
```

Open the printed address (for example <http://localhost:3000> or <http://localhost:8080>). The frontend uses `http://localhost:5000/api` by default. There is nothing to build.

### Step 4: Use the app

1. Open the app and go to **Sign Up**.
2. Enter your name, semester, section, email, and a password (at least 6 characters).
3. Add a task with a title, subject, category, priority, and deadline.
4. Explore the Dashboard, All Tasks, Timeline, Calendar, Subjects, and Settings views.

### Step 5: Run the tests

From the project root:

```bash
node --test
```

or:

```bash
npm test
```

All five tests should pass. They test `src/scheduler.js`, which powers countdowns, urgency colours, crunch alerts, milestone plans, and urgent-task lists across every view:

- **`getTaskTimeline`** — progress percentage, countdown labels, the exact 48-hour critical boundary, the 4-day warning boundary, overdue formatting, and completed tasks.
- **`detectCrunchWindows`** — close-pair detection, custom window sizes, chained deadlines, empty lists, and invalid window values.
- **`generateMilestones`** — plans for 0, 1, 2–7, and 8+ days, plus decimal and invalid inputs.
- **`getUrgentTasks`** — overdue and due-soon sorting, the 48-hour boundary, completed-task filtering, and bad dates.

These parts matter because a boundary mistake would show the wrong colour, alert, or study plan on the dashboard, cards, timeline, calendar, and task workspace. The GitHub Actions workflow in `.github/workflows/ci.yml` runs `node --test` on Node 20 for every push and pull request; the latest run passes in the repository's **Actions** tab.
