const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const MAX_CONSECUTIVE_MINIS = 2;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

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

function normalizePhone(rawPhone) {
  if (typeof rawPhone !== "string") return "";
  const trimmed = rawPhone.trim();
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return "";
  return hasPlus ? `+${digits}` : digits;
}

function maskPhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length <= 4) return phone;
  return `••••${digits.slice(-4)}`;
}

function isValidPin(rawPin) {
  return typeof rawPin === "string" && /^\d{4}$/.test(rawPin.trim());
}

function hashPin(pin, saltHex = crypto.randomBytes(16).toString("hex")) {
  const derived = crypto.scryptSync(pin, saltHex, 32).toString("hex");
  return { salt: saltHex, hash: derived };
}

function verifyPin(pin, saltHex, expectedHashHex) {
  const { hash } = hashPin(pin, saltHex);
  const actualBuf = Buffer.from(hash, "hex");
  const expectedBuf = Buffer.from(expectedHashHex, "hex");
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function hashSessionToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function formatPublicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    maskedPhone: maskPhone(row.phone),
    createdAt: row.created_at,
  };
}

/**
 * Opens (or creates) the SQLite database file and initializes tables:
 * 1. `users`      — user profile (name, phone, hashed 4-digit PIN).
 * 2. `sessions`   — active sign-in sessions (hashed cookie token).
 * 3. `habits`     — each habit belongs to one `user_id`.
 * 4. `habit_logs` — daily 'full' or 'mini' checkoffs per habit.
 */
function createDatabase(dbPath = path.join(__dirname, "data", "habits.db")) {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      pin_salt TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS habits (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      name TEXT NOT NULL,
      fallback TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS habit_logs (
      habit_id TEXT NOT NULL,
      log_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('full', 'mini')),
      PRIMARY KEY (habit_id, log_date),
      FOREIGN KEY (habit_id) REFERENCES habits(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS todos (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      priority INTEGER NOT NULL DEFAULT 0,
      due_date TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  // Backward-compatible migration: add user_id column if upgrading an older habits table
  const habitCols = db.prepare("PRAGMA table_info(habits)").all();
  const hasUserIdCol = habitCols.some((c) => c.name === "user_id");
  if (!hasUserIdCol) {
    db.exec("ALTER TABLE habits ADD COLUMN user_id TEXT;");
  }

  // --- User & Session Methods ---

  function createSession(userId) {
    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = hashSessionToken(token);
    const expiresAt = Date.now() + SESSION_TTL_MS;

    // Clean up expired sessions occasionally
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now());
    db.prepare(
      "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)"
    ).run(tokenHash, userId, expiresAt);

    return { token, expiresAt };
  }

  function getUserBySessionToken(token) {
    if (typeof token !== "string" || !token.trim()) return null;
    const tokenHash = hashSessionToken(token.trim());
    const row = db
      .prepare(
        `SELECT u.id, u.name, u.phone, u.created_at, s.expires_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`
      )
      .get(tokenHash);

    if (!row) return null;
    if (Number(row.expires_at) <= Date.now()) {
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
      return null;
    }

    return formatPublicUser(row);
  }

  function deleteSession(token) {
    if (typeof token !== "string" || !token.trim()) return;
    const tokenHash = hashSessionToken(token.trim());
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
  }

  function signupUser({ name, phone, pin, todayKey = getLocalDateKey() }) {
    const cleanName = typeof name === "string" ? name.trim() : "";
    if (!cleanName || cleanName.length < 1) {
      return { error: "Please enter your name.", statusCode: 400 };
    }
    if (cleanName.length > 50) {
      return { error: "Name must be 50 characters or fewer.", statusCode: 400 };
    }

    const cleanPhone = normalizePhone(phone);
    if (!cleanPhone) {
      return {
        error: "Please enter a valid phone number (7 to 15 digits).",
        statusCode: 400,
      };
    }

    const cleanPin = typeof pin === "string" ? pin.trim() : "";
    if (!isValidPin(cleanPin)) {
      return {
        error: "PIN must be exactly 4 numbers (e.g., 1234).",
        statusCode: 400,
      };
    }

    const existing = db
      .prepare("SELECT id FROM users WHERE phone = ?")
      .get(cleanPhone);
    if (existing) {
      return {
        error: "This phone number already has an account. Please sign in instead.",
        statusCode: 409,
      };
    }

    const userCountRow = db.prepare("SELECT COUNT(*) AS cnt FROM users").get();
    const isFirstUser = Number(userCountRow.cnt) === 0;

    const userId = crypto.randomUUID();
    const { salt, hash } = hashPin(cleanPin);
    const createdAt = isValidDateKey(todayKey) ? todayKey : getLocalDateKey();

    db.exec("BEGIN");
    try {
      db.prepare(
        "INSERT INTO users (id, name, phone, pin_salt, pin_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(userId, cleanName, cleanPhone, salt, hash, createdAt);

      // If this is the very first account on an upgraded DB with unowned habits, claim them
      const legacyRow = db
        .prepare("SELECT COUNT(*) AS cnt FROM habits WHERE user_id IS NULL")
        .get();
      if (isFirstUser && Number(legacyRow.cnt) > 0) {
        db.prepare("UPDATE habits SET user_id = ? WHERE user_id IS NULL").run(
          userId
        );
      } else {
        // Brand-new profile gets its own fresh starter habits
        const insertHabit = db.prepare(
          "INSERT INTO habits (id, user_id, name, fallback, created_at, position) VALUES (?, ?, ?, ?, ?, ?)"
        );
        DEFAULT_HABITS.forEach((item, idx) => {
          insertHabit.run(
            crypto.randomUUID(),
            userId,
            item.name,
            item.fallback,
            createdAt,
            idx
          );
        });
      }

      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    const userRow = db
      .prepare("SELECT id, name, phone, created_at FROM users WHERE id = ?")
      .get(userId);
    const session = createSession(userId);

    return {
      user: formatPublicUser(userRow),
      sessionToken: session.token,
      statusCode: 201,
    };
  }

  function loginUser({ phone, pin }) {
    const cleanPhone = normalizePhone(phone);
    const cleanPin = typeof pin === "string" ? pin.trim() : "";

    if (!cleanPhone || !isValidPin(cleanPin)) {
      return {
        error: "Enter your phone number and 4-digit PIN.",
        statusCode: 400,
      };
    }

    const userRow = db
      .prepare(
        "SELECT id, name, phone, pin_salt, pin_hash, created_at FROM users WHERE phone = ?"
      )
      .get(cleanPhone);

    if (!userRow || !verifyPin(cleanPin, userRow.pin_salt, userRow.pin_hash)) {
      return {
        error: "Wrong phone number or 4-digit PIN.",
        statusCode: 401,
      };
    }

    const session = createSession(userRow.id);
    return {
      user: formatPublicUser(userRow),
      sessionToken: session.token,
      statusCode: 200,
    };
  }

  // --- User-Scoped Habit Methods (strictly isolated by userId) ---

  function getNextPosition(userId) {
    const row = db
      .prepare(
        "SELECT COALESCE(MAX(position), -1) + 1 AS nextPos FROM habits WHERE user_id = ?"
      )
      .get(userId);
    return row ? Number(row.nextPos) : 0;
  }

  function listHabits(userId) {
    const habitRows = db
      .prepare(
        "SELECT id, name, fallback, created_at FROM habits WHERE user_id = ? ORDER BY position ASC, created_at ASC"
      )
      .all(userId);

    if (habitRows.length === 0) return [];

    const logRows = db
      .prepare(
        `SELECT l.habit_id, l.log_date, l.status
         FROM habit_logs l
         JOIN habits h ON h.id = l.habit_id
         WHERE h.user_id = ?
         ORDER BY l.log_date ASC`
      )
      .all(userId);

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

  function getHabitById(userId, id) {
    const row = db
      .prepare(
        "SELECT id, name, fallback, created_at FROM habits WHERE id = ? AND user_id = ?"
      )
      .get(id, userId);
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

  function findByNameCaseInsensitive(userId, name) {
    return db
      .prepare(
        "SELECT id FROM habits WHERE user_id = ? AND LOWER(TRIM(name)) = LOWER(TRIM(?))"
      )
      .get(userId, name);
  }

  function createHabit(
    userId,
    { id, name, fallback = "", createdAt = getLocalDateKey() }
  ) {
    const cleanName = typeof name === "string" ? name.trim() : "";
    if (!cleanName) {
      return { error: "Habit name is required.", statusCode: 400 };
    }
    if (cleanName.length > 80) {
      return { error: "Habit name must be 80 characters or fewer.", statusCode: 400 };
    }
    if (findByNameCaseInsensitive(userId, cleanName)) {
      return { error: `"${cleanName}" is already on your list.`, statusCode: 409 };
    }

    const cleanFallback =
      typeof fallback === "string" ? fallback.trim().slice(0, 60) : "";
    const habitId = typeof id === "string" && id.trim() ? id.trim() : crypto.randomUUID();
    const safeCreatedAt = isValidDateKey(createdAt) ? createdAt : getLocalDateKey();

    db.prepare(
      "INSERT INTO habits (id, user_id, name, fallback, created_at, position) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(habitId, userId, cleanName, cleanFallback, safeCreatedAt, getNextPosition(userId));

    return { habit: getHabitById(userId, habitId), statusCode: 201 };
  }

  function updateHabitFallback(userId, id, fallback) {
    const existing = getHabitById(userId, id);
    if (!existing) {
      return { error: "Habit not found.", statusCode: 404 };
    }
    const cleanFallback =
      typeof fallback === "string" ? fallback.trim().slice(0, 60) : "";

    db.prepare("UPDATE habits SET fallback = ? WHERE id = ? AND user_id = ?").run(
      cleanFallback,
      id,
      userId
    );
    return { habit: getHabitById(userId, id), statusCode: 200 };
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

  function setHabitLog(userId, habitId, logDate, targetStatus) {
    if (!isValidDateKey(logDate)) {
      return { error: "Invalid date format (expected YYYY-MM-DD).", statusCode: 400 };
    }

    const habit = getHabitById(userId, habitId);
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

    return { habit: getHabitById(userId, habitId), blocked: false, statusCode: 200 };
  }

  function deleteHabit(userId, id) {
    const existing = getHabitById(userId, id);
    if (!existing) {
      return { error: "Habit not found.", statusCode: 404 };
    }
    db.prepare("DELETE FROM habits WHERE id = ? AND user_id = ?").run(id, userId);
    return { deleted: existing, statusCode: 200 };
  }

  function restoreHabit(userId, habitPayload) {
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

    // Prevent overwriting another user's habit ID
    const ownerRow = db
      .prepare("SELECT user_id FROM habits WHERE id = ?")
      .get(habitId);
    const safeId = ownerRow && ownerRow.user_id !== userId ? crypto.randomUUID() : habitId;

    db.exec("BEGIN");
    try {
      db.prepare(
        "INSERT OR REPLACE INTO habits (id, user_id, name, fallback, created_at, position) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(safeId, userId, cleanName, cleanFallback, createdAt, getNextPosition(userId));

      if (habitPayload.history && typeof habitPayload.history === "object") {
        const insertLog = db.prepare(
          "INSERT OR REPLACE INTO habit_logs (habit_id, log_date, status) VALUES (?, ?, ?)"
        );
        for (const [dateKey, status] of Object.entries(habitPayload.history)) {
          if (isValidDateKey(dateKey) && (status === "full" || status === "mini")) {
            insertLog.run(safeId, dateKey, status);
          }
        }
      }

      db.exec("COMMIT");
      return { habit: getHabitById(userId, safeId), statusCode: 201 };
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  // --- User-Scoped To-Do Methods (strictly isolated by userId) ---

  function formatTodoRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      title: row.title,
      done: Boolean(row.done),
      priority: Boolean(row.priority),
      dueDate: row.due_date || "",
      createdAt: row.created_at,
    };
  }

  function getNextTodoPosition(userId) {
    const row = db
      .prepare(
        "SELECT COALESCE(MAX(position), -1) + 1 AS nextPos FROM todos WHERE user_id = ?"
      )
      .get(userId);
    return row ? Number(row.nextPos) : 0;
  }

  function listTodos(userId) {
    const rows = db
      .prepare(
        `SELECT id, title, done, priority, due_date, created_at
         FROM todos
         WHERE user_id = ?
         ORDER BY done ASC, priority DESC, position DESC, created_at DESC`
      )
      .all(userId);
    return rows.map(formatTodoRow);
  }

  function getTodoById(userId, id) {
    const row = db
      .prepare(
        "SELECT id, title, done, priority, due_date, created_at FROM todos WHERE id = ? AND user_id = ?"
      )
      .get(id, userId);
    return formatTodoRow(row);
  }

  function createTodo(
    userId,
    { id, title, priority = false, dueDate = "", createdAt = getLocalDateKey() }
  ) {
    const cleanTitle = typeof title === "string" ? title.trim() : "";
    if (!cleanTitle) {
      return { error: "To-do text is required.", statusCode: 400 };
    }
    if (cleanTitle.length > 120) {
      return { error: "To-do must be 120 characters or fewer.", statusCode: 400 };
    }

    const safeDueDate = isValidDateKey(dueDate) ? dueDate : "";
    const safeCreatedAt = isValidDateKey(createdAt) ? createdAt : getLocalDateKey();
    const todoId = typeof id === "string" && id.trim() ? id.trim() : crypto.randomUUID();

    db.prepare(
      "INSERT INTO todos (id, user_id, title, done, priority, due_date, created_at, position) VALUES (?, ?, ?, 0, ?, ?, ?, ?)"
    ).run(
      todoId,
      userId,
      cleanTitle,
      priority ? 1 : 0,
      safeDueDate,
      safeCreatedAt,
      getNextTodoPosition(userId)
    );

    return { todo: getTodoById(userId, todoId), statusCode: 201 };
  }

  function updateTodo(userId, id, updates = {}) {
    const existing = getTodoById(userId, id);
    if (!existing) {
      return { error: "To-do not found.", statusCode: 404 };
    }

    const nextTitle =
      typeof updates.title === "string" && updates.title.trim()
        ? updates.title.trim().slice(0, 120)
        : existing.title;
    const nextDone =
      typeof updates.done === "boolean" ? updates.done : existing.done;
    const nextPriority =
      typeof updates.priority === "boolean" ? updates.priority : existing.priority;
    const nextDueDate =
      updates.dueDate === ""
        ? ""
        : isValidDateKey(updates.dueDate)
        ? updates.dueDate
        : existing.dueDate;

    db.prepare(
      "UPDATE todos SET title = ?, done = ?, priority = ?, due_date = ? WHERE id = ? AND user_id = ?"
    ).run(
      nextTitle,
      nextDone ? 1 : 0,
      nextPriority ? 1 : 0,
      nextDueDate,
      id,
      userId
    );

    return { todo: getTodoById(userId, id), statusCode: 200 };
  }

  function deleteTodo(userId, id) {
    const existing = getTodoById(userId, id);
    if (!existing) {
      return { error: "To-do not found.", statusCode: 404 };
    }
    db.prepare("DELETE FROM todos WHERE id = ? AND user_id = ?").run(id, userId);
    return { deleted: existing, statusCode: 200 };
  }

  function clearCompletedTodos(userId) {
    const result = db
      .prepare("DELETE FROM todos WHERE user_id = ? AND done = 1")
      .run(userId);
    return { cleared: Number(result.changes || 0), statusCode: 200 };
  }

  function restoreTodo(userId, todoPayload) {
    if (!todoPayload || typeof todoPayload.title !== "string" || !todoPayload.title.trim()) {
      return { error: "Invalid to-do payload.", statusCode: 400 };
    }

    const todoId =
      typeof todoPayload.id === "string" && todoPayload.id.trim()
        ? todoPayload.id.trim()
        : crypto.randomUUID();
    const ownerRow = db
      .prepare("SELECT user_id FROM todos WHERE id = ?")
      .get(todoId);
    const safeId = ownerRow && ownerRow.user_id !== userId ? crypto.randomUUID() : todoId;
    const safeDueDate = isValidDateKey(todoPayload.dueDate) ? todoPayload.dueDate : "";
    const safeCreatedAt = isValidDateKey(todoPayload.createdAt)
      ? todoPayload.createdAt
      : getLocalDateKey();

    db.prepare(
      "INSERT OR REPLACE INTO todos (id, user_id, title, done, priority, due_date, created_at, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(
      safeId,
      userId,
      todoPayload.title.trim().slice(0, 120),
      todoPayload.done ? 1 : 0,
      todoPayload.priority ? 1 : 0,
      safeDueDate,
      safeCreatedAt,
      getNextTodoPosition(userId)
    );

    return { todo: getTodoById(userId, safeId), statusCode: 201 };
  }

  function close() {
    db.close();
  }

  return {
    dbPath,
    signupUser,
    loginUser,
    getUserBySessionToken,
    deleteSession,
    listHabits,
    getHabitById,
    createHabit,
    updateHabitFallback,
    setHabitLog,
    deleteHabit,
    restoreHabit,
    listTodos,
    getTodoById,
    createTodo,
    updateTodo,
    deleteTodo,
    clearCompletedTodos,
    restoreTodo,
    close,
  };
}

module.exports = {
  createDatabase,
  DEFAULT_HABITS,
  MAX_CONSECUTIVE_MINIS,
  normalizePhone,
  isValidPin,
};
