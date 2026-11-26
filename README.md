# Daily Habit Tracker

A focused, single-card habit tracker designed to live cleanly in a pinned browser tab—combining accountable streaks with a realistic Mini fallback for tough days.

## Features

- **Single-card layout**: Today's date, stacked green/amber progress bar, 7-day history dots, evening accountability countdown, quick-add bar with optional Mini fallback, and your daily checklist underneath.
- **Two-tier checkoffs (Option A)**:
  - **Full Win (1-click check)**: Highlights in green, crosses off the habit, awards `100%` (1 pt) progress, and increments your streak.
  - **Mini Save (specific easier fallback)**: Define a custom easier fallback per habit (e.g., *"Read 10 pages"* → *"Read 2 pages"*). Tapping **Mini** highlights the habit in amber, keeps your streak alive, and counts as `50%` (0.5 pt) on the daily progress bar—capped at **2 Mini Saves in a row** so a full win is required on day 3.
- **7-day history dots**: Compact strip showing the last 7 days (solid green = Perfect Day, amber = Saved Day, partial split = in progress, hollow = none).
- **Evening countdown & at-risk cues**: After 8:00 PM local time, pending habits trigger a live countdown to midnight, highlight active streaks at risk, and update the pinned tab icon/title until you finish.
- **Automatic saving & midnight reset**: Persists automatically in `localStorage` and resets daily checkmarks at midnight while keeping streaks and 7-day history intact.

## Running Locally

Open `index.html` directly in your browser, or serve the folder with any static server:

```bash
python3 -m http.server 8095
```

Then visit `http://localhost:8095`.
