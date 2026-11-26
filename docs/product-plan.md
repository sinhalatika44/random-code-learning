# Product Plan — Daily Habit Tracker

## 1. Vision & Daily-Life Philosophy

A calm, focused **single-card habit tracker** meant to stay pinned in a browser tab:
- Check it in the morning to see your 3–5 daily goals.
- Tap items off throughout the day and watch your progress bar fill up.
- Pair **accountability & streaks** with an **easier fallback** so one rough day never breaks your momentum.

---

## 2. Core Features & Rules

### Single-Card Layout
- **Top header:** Greeting, today's date, daily score badge (`5.5 / 7 · 79%`), and a live stacked progress bar.
- **Quick-add bar:** Type a new habit plus an optional **specific easier Mini fallback** (e.g., *"Read 10 pages"* → *"Read 2 pages"*).
- **Habit ideas drawer:** One-click starter ideas across 4 categories (*Health & wellness*, *Learning & focus*, *Home & personal admin*, *Digital wellness*), each pre-paired with a sensible fallback.
- **Checklist:** Clean rows with one-click checkoff, streak pill badge, Mini fallback action, inline fallback editing, and remove with 5-second **Undo**.

### Two-Tier Checkoffs (Option A: Strict & Fair)
| Mode | Visual | Daily Progress | Streak Effect | Accountability Rule |
| --- | --- | --- | --- | --- |
| **Full Win** (tap circle) | Emerald green + strikethrough | `+1.0` (`100%`) | `+1 day` | Resets consecutive Mini counter |
| **Mini Save** (tap `⚡ Mini`) | Warm amber + bolt icon | `+0.5` (`50%`) | Keeps streak alive (`+1 day`) | **Max 2 Mini Saves in a row**; day 3 requires a Full Win |
| **Pending** | Clean white card | `0` | Preserves yesterday's streak until midnight | Highlights as `· risk` after 8:00 PM |

- Clicking the main circle on a Mini-saved habit **upgrades** it to a Full Win anytime that day.

### Accountability Signals
- **Last 7 Days Strip:** Seven dots ending on today:
  - **Solid green (`✓`):** Perfect Day (100% Full Wins)
  - **Amber (`⚡`):** Saved Day (all habits closed, at least one Mini Save)
  - **Split green:** Partial progress logged
  - **Hollow:** No habits logged
- **Evening Countdown (after 8:00 PM local time):**
  - Displays a live countdown to midnight (`2h 19m left`) whenever habits are still pending.
  - Highlights habits with active streaks from yesterday as `· risk`.
  - Updates the pinned browser tab icon (amber clock) and title (`⏳ 1 left · Daily Habits`) until all habits are closed.
- **Automatic Midnight Reset:**
  - Uses local calendar dates (`YYYY-MM-DD`).
  - Automatically clears yesterday's checkmarks when a new day starts—even if the tab stayed open overnight—while keeping all streaks and historical logs intact.

---

## 3. Build Phases & Status

| Phase | Goal | Status |
| --- | --- | --- |
| **Phase 1 — Frontend MVP** | Single-card UI, one-click green checkoffs, progress bar, quick add/remove + Undo, Habit Ideas, streaks, midnight reset, `localStorage` saving | **Done** |
| **Phase 2 — Accountable & Gamified Fallback** | Option A Mini Saves (`50%` credit, max 2 in a row), specific fallback per habit (+ inline edit), stacked green/amber bar, 7-day history dots, evening countdown + pinned tab cues | **Done** |
| **Phase 3 — Local Backend & SQLite Database** | Node.js HTTP REST API (`server.js`), SQLite relational database (`db.js` → `data/habits.db`), automatic `localStorage` → SQLite migration, automated test suite (`npm test`) | **Done** |
| **Phase 4 — Online Hosting & Multi-Device Sync** | Deploy online + add login/cloud database so your laptop and mobile phone share the exact same live habits & history | **Planned Next** |

### Future Ideas Backlog (Post-Phase 4)
- **Full History Calendar View** (expandable monthly view of past weeks/months inside the card)
- **Personal Best Streak per Habit** (remembers your all-time record even after a reset)
- **Streak Shield** (earn 1 automatic safety shield after 5 consecutive Full Wins)
- **Optional Evening Browser Notification** (single opt-in 9:00 PM reminder if habits remain open)
- **User Accounts / Sign-in** (keep your habits private when hosted online)
