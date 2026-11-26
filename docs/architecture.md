# Beginner Architecture Guide

This guide explains how every file in `habit-tracker/` fits together in plain English.

---

## 1. The Big Picture (3 Layers)

```mermaid
flowchart LR
  User["You (Browser Tab)"] --> Frontend["Frontend\nindex.html + styles.css + app.js"]
  Frontend -- "HTTP fetch() JSON\n(/api/habits...)" --> Backend["Backend API\nserver.js (Node.js)"]
  Backend -- "SQL Queries" --> DB["SQLite Database\ndb.js -> data/habits.db"]
```

1. **Frontend (runs in your browser):** Draws the single card, handles clicks, and sends requests to the backend.
2. **Backend API (runs in Node.js on your machine):** Listens on port `8095`, validates rules (like no duplicate names and max 2 Mini Saves in a row), and reads/writes the database.
3. **Database (a real file on disk at `data/habits.db`):** Permanently stores your habits and every day's completion history so clearing browser data won't wipe your progress.

---

## 2. File-by-File Map

| File | Layer | What It Does |
| --- | --- | --- |
| `index.html` | Frontend | Structure of the single card (header, countdown banner, progress bar, 7-day dots, input form, checklist). |
| `styles.css` | Frontend | Visual styling, colors (emerald green for Full Wins, warm amber for Mini Saves), animations, and mobile responsiveness. |
| `app.js` | Frontend | UI logic, streak/progress math, evening countdown timer, and `fetch()` calls to `/api/habits`. Falls back to `localStorage` if opened statically without Node. |
| `server.js` | Backend | Node.js web server that serves the static frontend files AND handles all `/api/*` JSON routes. |
| `db.js` | Database | Opens `data/habits.db`, creates SQL tables, and runs parameterized SQL queries (`SELECT`, `INSERT`, `UPDATE`, `DELETE`). |
| `test.js` | Testing | Automated tests verifying pure logic, REST API endpoints, the 2-Mini rule, Undo restore, and real SQLite disk persistence. |
| `package.json` | Project | Defines `npm start` (runs the server) and `npm test` (runs the test suite). |
| `data/habits.db` | Data (local) | Your actual SQLite database file (ignored by `.gitignore` so personal habit data is never pushed to GitHub). |

---

## 3. Database Schema (SQLite Tables)

We store data in two main relational tables inside `data/habits.db`:

### `habits` table
Stores the list of habits you track.

| Column | Type | Example |
| --- | --- | --- |
| `id` | `TEXT` (Primary Key) | `"65cb49cb-..."` |
| `name` | `TEXT` | `"Read 10 pages"` |
| `fallback` | `TEXT` | `"Read 2 pages"` |
| `created_at` | `TEXT` | `"2026-11-26"` |
| `position` | `INTEGER` | `2` |

### `habit_logs` table
Stores one row per habit per day you completed it.

| Column | Type | Example |
| --- | --- | --- |
| `habit_id` | `TEXT` (Foreign Key → `habits.id`) | `"65cb49cb-..."` |
| `log_date` | `TEXT` (`YYYY-MM-DD`) | `"2026-11-26"` |
| `status` | `TEXT` (`'full'` or `'mini'`) | `"full"` |

- Primary key is `(habit_id, log_date)` so a habit can never be logged twice on the same day.
- `ON DELETE CASCADE` automatically deletes a habit's logs when the habit itself is deleted.

---

## 4. REST API Endpoints

| Method | URL | Request Body | What Happens |
| --- | --- | --- | --- |
| `GET` | `/api/health` | — | Checks if the server & SQLite database are running |
| `GET` | `/api/habits` | — | Returns all habits with their full `history` map |
| `POST` | `/api/habits` | `{ name, fallback, createdAt }` | Adds a new habit to SQLite |
| `PATCH` | `/api/habits/:id` | `{ fallback }` | Updates a habit's custom Mini fallback |
| `PUT` | `/api/habits/:id/logs/:date` | `{ status: "full" \| "mini" \| null }` | Logs or toggles a day's checkoff (returns `409` if 2 Mini Saves were already used in a row) |
| `DELETE` | `/api/habits/:id` | — | Deletes a habit and its logs |
| `POST` | `/api/habits/restore` | `{ habit }` | Re-inserts a deleted habit + its logs (powers Undo) |
| `POST` | `/api/habits/import` | `{ habits }` | One-time migration from browser `localStorage` into an empty database |
| `POST` | `/api/habits/seed` | `{ todayKey }` | Seeds the 4 starter habits on a brand-new empty database |

---

## 5. Everyday Commands

```bash
# Start the full-stack app at http://localhost:8095
npm start

# Run all automated backend, API, and SQLite tests
npm test
```
