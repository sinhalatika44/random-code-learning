# Daily Habit Tracker (Full-Stack: Frontend + Node.js + SQLite)

A focused, single-card habit tracker designed to live cleanly in a pinned browser tab—now powered by a real **Node.js backend** and **SQLite database** so your habits and daily history are saved permanently on disk.

## How the 3 Layers Work Together

```
Browser (Frontend)         Node.js Backend (API)        SQLite Database
index.html + app.js   -->  server.js (/api/habits)  --> db.js -> data/habits.db
```

1. **Frontend (`index.html`, `styles.css`, `app.js`)**: What you see and click in the browser. When you add or check off a habit, `app.js` sends a `fetch()` request to the backend.
2. **Backend API (`server.js`)**: Receives those requests (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`), enforces rules (like max 2 Mini Saves in a row), and tells the database what to save or read.
3. **Database (`db.js` → `data/habits.db`)**: A real SQLite database file with two tables:
   - `habits` — stores each habit's name and custom Mini fallback.
   - `habit_logs` — stores one row per habit per day (`full` or `mini`).

## Features

- **Single-card layout**: Today's date, stacked green/amber progress bar, 7-day history dots, evening accountability countdown, quick-add bar with optional Mini fallback, and your daily checklist underneath.
- **Two-tier checkoffs (Option A)**:
  - **Full Win (1-click check)**: Highlights green, awards `100%` (1 pt) progress, and increments your streak.
  - **Mini Save (specific easier fallback)**: Define a custom easier fallback per habit (e.g., *"Read 10 pages"* → *"Read 2 pages"*). Tapping **Mini** highlights amber, keeps your streak alive, and counts as `50%` (0.5 pt)—capped at **2 Mini Saves in a row** on both frontend and backend.
- **7-day history dots**: Compact strip showing the last 7 days (green check = Perfect Day, amber bolt = Saved Day, split green = Partial, hollow = none).
- **Evening countdown**: After 8:00 PM local time, pending habits trigger a live countdown to midnight and highlight active streaks at risk.
- **Automatic migration**: When you first connect to the SQLite backend, any habits previously saved in your browser's `localStorage` automatically import into `data/habits.db`.

## Documentation

See the [`docs/`](./docs/README.md) folder for the full project plan and guides:
- [Product Plan & Roadmap](./docs/product-plan.md)
- [Beginner Architecture Guide](./docs/architecture.md)
- [Mobile & Cloud Deployment Roadmap](./docs/deployment-roadmap.md)

## Running Locally

Requires Node.js 22.5+ (no `npm install` needed—uses Node's built-in HTTP server and SQLite driver!):

```bash
npm start
```

Then open `http://localhost:8095`.

### Running Tests

```bash
npm test
```

## REST API Endpoints

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Check server & SQLite status |
| `GET` | `/api/habits` | Load all habits + daily history |
| `POST` | `/api/habits` | Create a new habit (+ fallback) |
| `PATCH` | `/api/habits/:id` | Edit a habit's Mini fallback |
| `PUT` | `/api/habits/:id/logs/:date` | Set/toggle a day's log (`full` / `mini`) |
| `DELETE` | `/api/habits/:id` | Delete a habit (and its logs) |
| `POST` | `/api/habits/restore` | Restore a deleted habit (Undo) |
