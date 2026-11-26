const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const MAX_CONSECUTIVE_MINIS = 2;

const DEFAULT_HABITS = [
  { name: "Drink 8 glasses of water", fallback: "Drink 4 glasses" },
  { name: "Take a 15-minute walk", fallback: "5-minute walk" },
  { name: "Read 10 pages", fallback: "Read 2 pages" },
  { name: "10-minute evening tidy", fallback: "2-minute tidy" },
];

function isValidDateKey(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function getLocalDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function shiftDateKey(dateKey, deltaDays) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const shifted = new Date(year, month - 1, day + deltaDays);
  return getLocalDateKey(shifted);
}

/**
 * Opens (or creates) the SQLite database file and initializes our two tables:
 * 1. `habits`     — stores each habit's name, custom Mini fallback, and order.
 * 2. `habit_logs` — stores one row per (habit, date) with status 'full' or 'mini'.
 */
function createDatabase(dbPath = path.join(__dirname, "data", "habits.db")) {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS habits (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      fallback TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS habit_logs (
      habit_id TEXT NOT NULL,
      log_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('full', 'mini')),
      PRIMARY KEY (habit_id, log_date),
      FOREIGN KEY (habit_id) REFERENCES habits(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  function isInitialized() {
    const row = db
      .prepare("SELECT value FROM app_meta WHERE key = 'initialized'")
      .get();
    return Boolean(row);
  }

  function markInitialized() {
    db.prepare(
      "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('initialized', '1')"
    ).run();
  }

  function getNextPosition() {
    const row = db
      .prepare("SELECT COALESCE(MAX(position), -1) + 1 AS nextPos FROM habits")
      .get();
    return row ? Number(row.nextPos) : 0;
  }

  function listHabits() {
    const habitRows = db
      .prepare(
        "SELECT id, name, fallback, created_at FROM habits ORDER BY position ASC, created_at ASC"
      )
      .all();

    const logRows = db
      .prepare(
        "SELECT habit_id, log_date, status FROM habit_logs ORDER BY log_date ASC"
      )
      .all();

    const logsByHabit = new Map();
    for (const log of logRows) {
      if (!logsByHabit.has(log.habit_id)) {
        logsByHabit.set(log.habit_id, {});
      }
      logsByHabit.get(log.habit_id)[log.log_date] = log.status;
    }

    return habitRows.map((row) => ({
      id: row.id,
      name: row.name,
      fallback: row.fallback || "",
      createdAt: row.created_at,
      history: logsByHabit.get(row.id) || {},
    }));
  }

  function getHabitById(id) {
    const row = db
      .prepare("SELECT id, name, fallback, created_at FROM habits WHERE id = ?")
      .get(id);
    if (!row) return null;

    const logRows = db
      .prepare(
        "SELECT log_date, status FROM habit_logs WHERE habit_id = ? ORDER BY log_date ASC"
      )
      .all(id);

    const history = {};
    for (const log of logRows) {
      history[log.log_date] = log.status;
    }

    return {
      id: row.id,
      name: row.name,
      fallback: row.fallback || "",
      createdAt: row.created_at,
      history,
    };
  }

  function findByNameCaseInsensitive(name) {
    return db
      .prepare("SELECT id FROM habits WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))")
      .get(name);
  }

  function createHabit({ id, name, fallback = "", createdAt = getLocalDateKey() }) {
    const cleanName = typeof name === "string" ? name.trim() : "";
    if (!cleanName) {
      return { error: "Habit name is required.", statusCode: 400 };
    }
    if (cleanName.length > 80) {
      return { error: "Habit name must be 80 characters or fewer.", statusCode: 400 };
    }
    if (findByNameCaseInsensitive(cleanName)) {
      return { error: `"${cleanName}" is already on your list.`, statusCode: 409 };
    }

    const cleanFallback =
      typeof fallback === "string" ? fallback.trim().slice(0, 60) : "";
    const habitId = typeof id === "string" && id.trim() ? id.trim() : crypto.randomUUID();
    const safeCreatedAt = isValidDateKey(createdAt) ? createdAt : getLocalDateKey();

    db.prepare(
      "INSERT INTO habits (id, name, fallback, created_at, position) VALUES (?, ?, ?, ?, ?)"
    ).run(habitId, cleanName, cleanFallback, safeCreatedAt, getNextPosition());

    markInitialized();
    return { habit: getHabitById(habitId), statusCode: 201 };
  }

  function updateHabitFallback(id, fallback) {
    const existing = getHabitById(id);
    if (!existing) {
      return { error: "Habit not found.", statusCode: 404 };
    }
    const cleanFallback =
      typeof fallback === "string" ? fallback.trim().slice(0, 60) : "";

    db.prepare("UPDATE habits SET fallback = ? WHERE id = ?").run(cleanFallback, id);
    return { habit: getHabitById(id), statusCode: 200 };
  }

  function getConsecutiveMinisBefore(history, dateKey) {
    let count = 0;
    let cursor = shiftDateKey(dateKey, -1);
    while (history[cursor] === "mini") {
      count += 1;
      cursor = shiftDateKey(cursor, -1);
    }
    return count;
  }

  /**
   * Sets or toggles a habit's completion status for a specific YYYY-MM-DD date.
   * Enforces Option A on the backend: max 2 Mini Saves in a row.
   */
  function setHabitLog(habitId, logDate, targetStatus) {
    if (!isValidDateKey(logDate)) {
      return { error: "Invalid date format (expected YYYY-MM-DD).", statusCode: 400 };
    }

    const habit = getHabitById(habitId);
    if (!habit) {
      return { error: "Habit not found.", statusCode: 404 };
    }

    const currentStatus = habit.history[logDate] || null;

    if (targetStatus === "mini" && currentStatus !== "mini") {
      const minisBefore = getConsecutiveMinisBefore(habit.history, logDate);
      if (minisBefore >= MAX_CONSECUTIVE_MINIS) {
        return {
          error:
            "2 Mini Saves used in a row—complete the full habit today to keep your streak!",
          blocked: true,
          statusCode: 409,
        };
      }
    }

    if (targetStatus === null || targetStatus === "" || currentStatus === targetStatus) {
      db.prepare(
        "DELETE FROM habit_logs WHERE habit_id = ? AND log_date = ?"
      ).run(habitId, logDate);
    } else if (targetStatus === "full" || targetStatus === "mini") {
      db.prepare(
        "INSERT OR REPLACE INTO habit_logs (habit_id, log_date, status) VALUES (?, ?, ?)"
      ).run(habitId, logDate, targetStatus);
    } else {
      return { error: "Status must be 'full', 'mini', or null.", statusCode: 400 };
    }

    return { habit: getHabitById(habitId), blocked: false, statusCode: 200 };
  }

  function deleteHabit(id) {
    const existing = getHabitById(id);
    if (!existing) {
      return { error: "Habit not found.", statusCode: 404 };
    }
    db.prepare("DELETE FROM habits WHERE id = ?").run(id);
    return { deleted: existing, statusCode: 200 };
  }

  /**
   * Restores a deleted habit along with all of its historical logs (for Undo).
   */
  function restoreHabit(habitPayload) {
    if (!habitPayload || typeof habitPayload.name !== "string" || !habitPayload.name.trim()) {
      return { error: "Invalid habit payload.", statusCode: 400 };
    }

    const habitId =
      typeof habitPayload.id === "string" && habitPayload.id.trim()
        ? habitPayload.id.trim()
        : crypto.randomUUID();
    const cleanName = habitPayload.name.trim().slice(0, 80);
    const cleanFallback =
      typeof habitPayload.fallback === "string"
        ? habitPayload.fallback.trim().slice(0, 60)
        : "";
    const createdAt = isValidDateKey(habitPayload.createdAt)
      ? habitPayload.createdAt
      : getLocalDateKey();

    db.exec("BEGIN");
    try {
      db.prepare(
        "INSERT OR REPLACE INTO habits (id, name, fallback, created_at, position) VALUES (?, ?, ?, ?, ?)"
      ).run(habitId, cleanName, cleanFallback, createdAt, getNextPosition());

      if (habitPayload.history && typeof habitPayload.history === "object") {
        const insertLog = db.prepare(
          "INSERT OR REPLACE INTO habit_logs (habit_id, log_date, status) VALUES (?, ?, ?)"
        );
        for (const [dateKey, status] of Object.entries(habitPayload.history)) {
          if (isValidDateKey(dateKey) && (status === "full" || status === "mini")) {
            insertLog.run(habitId, dateKey, status);
          }
        }
      }

      markInitialized();
      db.exec("COMMIT");
      return { habit: getHabitById(habitId), statusCode: 201 };
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  /**
   * One-time import from browser localStorage into a brand-new SQLite database
   * so existing habits and streaks migrate seamlessly.
   */
  function importFromLocalStorage(habits) {
    if (isInitialized() || listHabits().length > 0) {
      return { imported: false, habits: listHabits() };
    }
    if (!Array.isArray(habits) || habits.length === 0) {
      return { imported: false, habits: listHabits() };
    }

    db.exec("BEGIN");
    try {
      const insertHabit = db.prepare(
        "INSERT OR IGNORE INTO habits (id, name, fallback, created_at, position) VALUES (?, ?, ?, ?, ?)"
      );
      const insertLog = db.prepare(
        "INSERT OR REPLACE INTO habit_logs (habit_id, log_date, status) VALUES (?, ?, ?)"
      );

      habits.forEach((h, idx) => {
        if (!h || typeof h.name !== "string" || !h.name.trim()) return;
        const id =
          typeof h.id === "string" && h.id.trim() ? h.id.trim() : crypto.randomUUID();
        const name = h.name.trim().slice(0, 80);
        const fallback =
          typeof h.fallback === "string" ? h.fallback.trim().slice(0, 60) : "";
        const createdAt = isValidDateKey(h.createdAt) ? h.createdAt : getLocalDateKey();

        insertHabit.run(id, name, fallback, createdAt, idx);

        if (h.history && typeof h.history === "object") {
          for (const [dateKey, status] of Object.entries(h.history)) {
            if (isValidDateKey(dateKey) && (status === "full" || status === "mini")) {
              insertLog.run(id, dateKey, status);
            }
          }
        }
      });

      markInitialized();
      db.exec("COMMIT");
      return { imported: true, habits: listHabits() };
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  function seedDefaultsIfUninitialized(todayKey = getLocalDateKey()) {
    if (isInitialized() || listHabits().length > 0) {
      return listHabits();
    }
    DEFAULT_HABITS.forEach((item) => {
      createHabit({ name: item.name, fallback: item.fallback, createdAt: todayKey });
    });
    return listHabits();
  }

  function close() {
    db.close();
  }

  return {
    dbPath,
    isInitialized,
    listHabits,
    getHabitById,
    createHabit,
    updateHabitFallback,
    setHabitLog,
    deleteHabit,
    restoreHabit,
    importFromLocalStorage,
    seedDefaultsIfUninitialized,
    close,
  };
}

module.exports = {
  createDatabase,
  DEFAULT_HABITS,
  MAX_CONSECUTIVE_MINIS,
};
