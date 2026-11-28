const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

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

function toPgPlaceholders(sql) {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

/**
 * Creates a SQLite adapter (used locally when DATABASE_URL is not set).
 */
function createSqliteAdapter(dbPath) {
  const { DatabaseSync } = require("node:sqlite");
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON;");

  const adapter = {
    type: "sqlite",
    location: dbPath,
    async queryAll(sql, params = []) {
      return db.prepare(sql).all(...params);
    },
    async queryOne(sql, params = []) {
      return db.prepare(sql).get(...params) || null;
    },
    async execute(sql, params = []) {
      const info = db.prepare(sql).run(...params);
      return { changes: Number(info.changes || 0) };
    },
    async execRaw(sql) {
      db.exec(sql);
    },
    async transaction(fn) {
      db.exec("BEGIN");
      try {
        const result = await fn(adapter);
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    async close() {
      db.close();
    },
  };

  return adapter;
}

/**
 * Creates a PostgreSQL adapter (used in production on Render when DATABASE_URL is set).
 */
function createPostgresAdapter(connectionString) {
  const { Pool } = require("pg");
  const isLocal =
    connectionString.includes("localhost") ||
    connectionString.includes("127.0.0.1");

  const pool = new Pool({
    connectionString,
    ssl: isLocal ? false : { rejectUnauthorized: false },
  });

  function wrapRunner(runner) {
    return {
      type: "postgres",
      async queryAll(sql, params = []) {
        const res = await runner.query(toPgPlaceholders(sql), params);
        return res.rows;
      },
      async queryOne(sql, params = []) {
        const res = await runner.query(toPgPlaceholders(sql), params);
        return res.rows[0] || null;
      },
      async execute(sql, params = []) {
        const res = await runner.query(toPgPlaceholders(sql), params);
        return { changes: Number(res.rowCount || 0) };
      },
      async execRaw(sql) {
        await runner.query(sql);
      },
    };
  }

  const root = wrapRunner(pool);
  return {
    ...root,
    location: "PostgreSQL (DATABASE_URL)",
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn(wrapRunner(client));
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

/**
 * Opens either PostgreSQL (if `databaseUrl` is set) or local SQLite (`dbPath`),
 * creates all tables automatically, and exposes async user/habit/todo methods.
 */
async function createDatabase(options = {}) {
  const opts =
    typeof options === "string" ? { dbPath: options } : options || {};
  const databaseUrl =
    opts.databaseUrl !== undefined ? opts.databaseUrl : process.env.DATABASE_URL;
  const dbPath =
    opts.dbPath || path.join(__dirname, "data", "habits.db");

  const db =
    databaseUrl && databaseUrl.trim()
      ? createPostgresAdapter(databaseUrl.trim())
      : createSqliteAdapter(dbPath);

  await db.execRaw(`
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
      expires_at BIGINT NOT NULL,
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

  // Backward-compatible migration for older local SQLite files
  if (db.type === "sqlite") {
    const habitCols = await db.queryAll("PRAGMA table_info(habits)");
    if (!habitCols.some((c) => c.name === "user_id")) {
      await db.execRaw("ALTER TABLE habits ADD COLUMN user_id TEXT;");
    }
  }

  // --- User & Session Methods ---

  async function createSession(userId, runner = db) {
    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = hashSessionToken(token);
    const expiresAt = Date.now() + SESSION_TTL_MS;

    await runner.execute("DELETE FROM sessions WHERE expires_at <= ?", [
      Date.now(),
    ]);
    await runner.execute(
      "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
      [tokenHash, userId, expiresAt]
    );

    return { token, expiresAt };
  }

  async function getUserBySessionToken(token) {
    if (typeof token !== "string" || !token.trim()) return null;
    const tokenHash = hashSessionToken(token.trim());
    const row = await db.queryOne(
      `SELECT u.id, u.name, u.phone, u.created_at, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
      [tokenHash]
    );

    if (!row) return null;
    if (Number(row.expires_at) <= Date.now()) {
      await db.execute("DELETE FROM sessions WHERE token_hash = ?", [tokenHash]);
      return null;
    }

    return formatPublicUser(row);
  }

  async function deleteSession(token) {
    if (typeof token !== "string" || !token.trim()) return;
    const tokenHash = hashSessionToken(token.trim());
    await db.execute("DELETE FROM sessions WHERE token_hash = ?", [tokenHash]);
  }

  async function signupUser({ name, phone, pin, todayKey = getLocalDateKey() }) {
    const cleanName = typeof name === "string" ? name.trim() : "";
    if (!cleanName) {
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

    const existing = await db.queryOne("SELECT id FROM users WHERE phone = ?", [
      cleanPhone,
    ]);
    if (existing) {
      return {
        error: "This phone number already has an account. Please tap Sign In instead.",
        statusCode: 409,
      };
    }

    const userCountRow = await db.queryOne("SELECT COUNT(*) AS cnt FROM users");
    const isFirstUser = Number(userCountRow.cnt) === 0;

    const userId = crypto.randomUUID();
    const { salt, hash } = hashPin(cleanPin);
    const createdAt = isValidDateKey(todayKey) ? todayKey : getLocalDateKey();

    await db.transaction(async (tx) => {
      await tx.execute(
        "INSERT INTO users (id, name, phone, pin_salt, pin_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [userId, cleanName, cleanPhone, salt, hash, createdAt]
      );

      const legacyRow = await tx.queryOne(
        "SELECT COUNT(*) AS cnt FROM habits WHERE user_id IS NULL"
      );
      if (isFirstUser && Number(legacyRow.cnt) > 0) {
        await tx.execute(
          "UPDATE habits SET user_id = ? WHERE user_id IS NULL",
          [userId]
        );
      } else {
        for (let idx = 0; idx < DEFAULT_HABITS.length; idx += 1) {
          const item = DEFAULT_HABITS[idx];
          await tx.execute(
            "INSERT INTO habits (id, user_id, name, fallback, created_at, position) VALUES (?, ?, ?, ?, ?, ?)",
            [
              crypto.randomUUID(),
              userId,
              item.name,
              item.fallback,
              createdAt,
              idx,
            ]
          );
        }
      }
    });

    const userRow = await db.queryOne(
      "SELECT id, name, phone, created_at FROM users WHERE id = ?",
      [userId]
    );
    const session = await createSession(userId);

    return {
      user: formatPublicUser(userRow),
      sessionToken: session.token,
      statusCode: 201,
    };
  }

  async function loginUser({ phone, pin }) {
    const cleanPhone = normalizePhone(phone);
    const cleanPin = typeof pin === "string" ? pin.trim() : "";

    if (!cleanPhone || !isValidPin(cleanPin)) {
      return {
        error: "Enter your phone number and 4-digit PIN.",
        statusCode: 400,
      };
    }

    const userRow = await db.queryOne(
      "SELECT id, name, phone, pin_salt, pin_hash, created_at FROM users WHERE phone = ?",
      [cleanPhone]
    );

    if (!userRow) {
      return {
        error:
          "No account found for this phone number — tap New Account above to create one.",
        statusCode: 404,
      };
    }

    if (!verifyPin(cleanPin, userRow.pin_salt, userRow.pin_hash)) {
      return {
        error: "Wrong 4-digit PIN. Please try again.",
        statusCode: 401,
      };
    }

    const session = await createSession(userRow.id);
    return {
      user: formatPublicUser(userRow),
      sessionToken: session.token,
      statusCode: 200,
    };
  }

  // --- User-Scoped Habit Methods ---

  async function getNextPosition(userId) {
    const row = await db.queryOne(
      "SELECT COALESCE(MAX(position), -1) + 1 AS next_pos FROM habits WHERE user_id = ?",
      [userId]
    );
    return row ? Number(row.next_pos) : 0;
  }

  async function listHabits(userId) {
    const habitRows = await db.queryAll(
      "SELECT id, name, fallback, created_at FROM habits WHERE user_id = ? ORDER BY position ASC, created_at ASC",
      [userId]
    );

    if (habitRows.length === 0) return [];

    const logRows = await db.queryAll(
      `SELECT l.habit_id, l.log_date, l.status
       FROM habit_logs l
       JOIN habits h ON h.id = l.habit_id
       WHERE h.user_id = ?
       ORDER BY l.log_date ASC`,
      [userId]
    );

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

  async function getHabitById(userId, id) {
    const row = await db.queryOne(
      "SELECT id, name, fallback, created_at FROM habits WHERE id = ? AND user_id = ?",
      [id, userId]
    );
    if (!row) return null;

    const logRows = await db.queryAll(
      "SELECT log_date, status FROM habit_logs WHERE habit_id = ? ORDER BY log_date ASC",
      [id]
    );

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

  async function findByNameCaseInsensitive(userId, name) {
    return db.queryOne(
      "SELECT id FROM habits WHERE user_id = ? AND LOWER(TRIM(name)) = LOWER(TRIM(?))",
      [userId, name]
    );
  }

  async function createHabit(
    userId,
    { id, name, fallback = "", createdAt = getLocalDateKey() }
  ) {
    const cleanName = typeof name === "string" ? name.trim() : "";
    if (!cleanName) {
      return { error: "Habit name is required.", statusCode: 400 };
    }
    if (cleanName.length > 80) {
      return {
        error: "Habit name must be 80 characters or fewer.",
        statusCode: 400,
      };
    }
    if (await findByNameCaseInsensitive(userId, cleanName)) {
      return {
        error: `"${cleanName}" is already on your list.`,
        statusCode: 409,
      };
    }

    const cleanFallback =
      typeof fallback === "string" ? fallback.trim().slice(0, 60) : "";
    const habitId =
      typeof id === "string" && id.trim() ? id.trim() : crypto.randomUUID();
    const safeCreatedAt = isValidDateKey(createdAt)
      ? createdAt
      : getLocalDateKey();
    const nextPos = await getNextPosition(userId);

    await db.execute(
      "INSERT INTO habits (id, user_id, name, fallback, created_at, position) VALUES (?, ?, ?, ?, ?, ?)",
      [habitId, userId, cleanName, cleanFallback, safeCreatedAt, nextPos]
    );

    return { habit: await getHabitById(userId, habitId), statusCode: 201 };
  }

  async function updateHabitFallback(userId, id, fallback) {
    const existing = await getHabitById(userId, id);
    if (!existing) {
      return { error: "Habit not found.", statusCode: 404 };
    }
    const cleanFallback =
      typeof fallback === "string" ? fallback.trim().slice(0, 60) : "";

    await db.execute(
      "UPDATE habits SET fallback = ? WHERE id = ? AND user_id = ?",
      [cleanFallback, id, userId]
    );
    return { habit: await getHabitById(userId, id), statusCode: 200 };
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

  async function setHabitLog(userId, habitId, logDate, targetStatus) {
    if (!isValidDateKey(logDate)) {
      return {
        error: "Invalid date format (expected YYYY-MM-DD).",
        statusCode: 400,
      };
    }

    const habit = await getHabitById(userId, habitId);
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

    if (
      targetStatus === null ||
      targetStatus === "" ||
      currentStatus === targetStatus
    ) {
      await db.execute(
        "DELETE FROM habit_logs WHERE habit_id = ? AND log_date = ?",
        [habitId, logDate]
      );
    } else if (targetStatus === "full" || targetStatus === "mini") {
      await db.execute(
        `INSERT INTO habit_logs (habit_id, log_date, status)
         VALUES (?, ?, ?)
         ON CONFLICT (habit_id, log_date) DO UPDATE SET status = EXCLUDED.status`,
        [habitId, logDate, targetStatus]
      );
    } else {
      return {
        error: "Status must be 'full', 'mini', or null.",
        statusCode: 400,
      };
    }

    return {
      habit: await getHabitById(userId, habitId),
      blocked: false,
      statusCode: 200,
    };
  }

  async function deleteHabit(userId, id) {
    const existing = await getHabitById(userId, id);
    if (!existing) {
      return { error: "Habit not found.", statusCode: 404 };
    }
    await db.execute("DELETE FROM habits WHERE id = ? AND user_id = ?", [
      id,
      userId,
    ]);
    return { deleted: existing, statusCode: 200 };
  }

  async function restoreHabit(userId, habitPayload) {
    if (
      !habitPayload ||
      typeof habitPayload.name !== "string" ||
      !habitPayload.name.trim()
    ) {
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

    const ownerRow = await db.queryOne(
      "SELECT user_id FROM habits WHERE id = ?",
      [habitId]
    );
    const safeId =
      ownerRow && ownerRow.user_id !== userId ? crypto.randomUUID() : habitId;
    const nextPos = await getNextPosition(userId);

    await db.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO habits (id, user_id, name, fallback, created_at, position)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           fallback = EXCLUDED.fallback,
           position = EXCLUDED.position`,
        [safeId, userId, cleanName, cleanFallback, createdAt, nextPos]
      );

      if (habitPayload.history && typeof habitPayload.history === "object") {
        for (const [dateKey, status] of Object.entries(habitPayload.history)) {
          if (
            isValidDateKey(dateKey) &&
            (status === "full" || status === "mini")
          ) {
            await tx.execute(
              `INSERT INTO habit_logs (habit_id, log_date, status)
               VALUES (?, ?, ?)
               ON CONFLICT (habit_id, log_date) DO UPDATE SET status = EXCLUDED.status`,
              [safeId, dateKey, status]
            );
          }
        }
      }
    });

    return { habit: await getHabitById(userId, safeId), statusCode: 201 };
  }

  // --- User-Scoped To-Do Methods ---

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

  async function getNextTodoPosition(userId) {
    const row = await db.queryOne(
      "SELECT COALESCE(MAX(position), -1) + 1 AS next_pos FROM todos WHERE user_id = ?",
      [userId]
    );
    return row ? Number(row.next_pos) : 0;
  }

  async function listTodos(userId) {
    const rows = await db.queryAll(
      `SELECT id, title, done, priority, due_date, created_at
       FROM todos
       WHERE user_id = ?
       ORDER BY done ASC, priority DESC, position DESC, created_at DESC`,
      [userId]
    );
    return rows.map(formatTodoRow);
  }

  async function getTodoById(userId, id) {
    const row = await db.queryOne(
      "SELECT id, title, done, priority, due_date, created_at FROM todos WHERE id = ? AND user_id = ?",
      [id, userId]
    );
    return formatTodoRow(row);
  }

  async function createTodo(
    userId,
    { id, title, priority = false, dueDate = "", createdAt = getLocalDateKey() }
  ) {
    const cleanTitle = typeof title === "string" ? title.trim() : "";
    if (!cleanTitle) {
      return { error: "To-do text is required.", statusCode: 400 };
    }
    if (cleanTitle.length > 120) {
      return {
        error: "To-do must be 120 characters or fewer.",
        statusCode: 400,
      };
    }

    const safeDueDate = isValidDateKey(dueDate) ? dueDate : "";
    const safeCreatedAt = isValidDateKey(createdAt)
      ? createdAt
      : getLocalDateKey();
    const todoId =
      typeof id === "string" && id.trim() ? id.trim() : crypto.randomUUID();
    const nextPos = await getNextTodoPosition(userId);

    await db.execute(
      "INSERT INTO todos (id, user_id, title, done, priority, due_date, created_at, position) VALUES (?, ?, ?, 0, ?, ?, ?, ?)",
      [
        todoId,
        userId,
        cleanTitle,
        priority ? 1 : 0,
        safeDueDate,
        safeCreatedAt,
        nextPos,
      ]
    );

    return { todo: await getTodoById(userId, todoId), statusCode: 201 };
  }

  async function updateTodo(userId, id, updates = {}) {
    const existing = await getTodoById(userId, id);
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
      typeof updates.priority === "boolean"
        ? updates.priority
        : existing.priority;
    const nextDueDate =
      updates.dueDate === ""
        ? ""
        : isValidDateKey(updates.dueDate)
        ? updates.dueDate
        : existing.dueDate;

    await db.execute(
      "UPDATE todos SET title = ?, done = ?, priority = ?, due_date = ? WHERE id = ? AND user_id = ?",
      [
        nextTitle,
        nextDone ? 1 : 0,
        nextPriority ? 1 : 0,
        nextDueDate,
        id,
        userId,
      ]
    );

    return { todo: await getTodoById(userId, id), statusCode: 200 };
  }

  async function deleteTodo(userId, id) {
    const existing = await getTodoById(userId, id);
    if (!existing) {
      return { error: "To-do not found.", statusCode: 404 };
    }
    await db.execute("DELETE FROM todos WHERE id = ? AND user_id = ?", [
      id,
      userId,
    ]);
    return { deleted: existing, statusCode: 200 };
  }

  async function clearCompletedTodos(userId) {
    const result = await db.execute(
      "DELETE FROM todos WHERE user_id = ? AND done = 1",
      [userId]
    );
    return { cleared: result.changes, statusCode: 200 };
  }

  async function restoreTodo(userId, todoPayload) {
    if (
      !todoPayload ||
      typeof todoPayload.title !== "string" ||
      !todoPayload.title.trim()
    ) {
      return { error: "Invalid to-do payload.", statusCode: 400 };
    }

    const todoId =
      typeof todoPayload.id === "string" && todoPayload.id.trim()
        ? todoPayload.id.trim()
        : crypto.randomUUID();
    const ownerRow = await db.queryOne(
      "SELECT user_id FROM todos WHERE id = ?",
      [todoId]
    );
    const safeId =
      ownerRow && ownerRow.user_id !== userId ? crypto.randomUUID() : todoId;
    const safeDueDate = isValidDateKey(todoPayload.dueDate)
      ? todoPayload.dueDate
      : "";
    const safeCreatedAt = isValidDateKey(todoPayload.createdAt)
      ? todoPayload.createdAt
      : getLocalDateKey();
    const nextPos = await getNextTodoPosition(userId);

    await db.execute(
      `INSERT INTO todos (id, user_id, title, done, priority, due_date, created_at, position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         title = EXCLUDED.title,
         done = EXCLUDED.done,
         priority = EXCLUDED.priority,
         due_date = EXCLUDED.due_date`,
      [
        safeId,
        userId,
        todoPayload.title.trim().slice(0, 120),
        todoPayload.done ? 1 : 0,
        todoPayload.priority ? 1 : 0,
        safeDueDate,
        safeCreatedAt,
        nextPos,
      ]
    );

    return { todo: await getTodoById(userId, safeId), statusCode: 201 };
  }

  async function close() {
    await db.close();
  }

  return {
    storageType: db.type,
    location: db.location,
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
