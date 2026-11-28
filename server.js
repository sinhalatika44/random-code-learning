const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { createDatabase, normalizePhone } = require("./db");

const SESSION_COOKIE_NAME = "habit_session";
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days
const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 5 * 60 * 1000; // 5 minutes

const STATIC_FILES = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/styles.css": { file: "styles.css", type: "text/css; charset=utf-8" },
  "/app.js": { file: "app.js", type: "application/javascript; charset=utf-8" },
};

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (typeof cookieHeader !== "string" || !cookieHeader) return cookies;
  cookieHeader.split(";").forEach((part) => {
    const idx = part.indexOf("=");
    if (idx === -1) return;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  });
  return cookies;
}

function buildSessionCookie(token, req, clear = false) {
  const isHttps =
    req.headers["x-forwarded-proto"] === "https" ||
    Boolean(req.socket && req.socket.encrypted);
  const parts = [
    `${SESSION_COOKIE_NAME}=${clear ? "" : encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${clear ? 0 : SESSION_MAX_AGE_SECONDS}`,
  ];
  if (isHttps) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function createAppServer(store, staticDir = __dirname) {
  const failedAttempts = new Map();

  function isRateLimited(phoneKey) {
    if (!phoneKey) return false;
    const entry = failedAttempts.get(phoneKey);
    if (!entry) return false;
    if (Date.now() - entry.firstAt > LOGIN_WINDOW_MS) {
      failedAttempts.delete(phoneKey);
      return false;
    }
    return entry.count >= MAX_LOGIN_ATTEMPTS;
  }

  function recordFailedAttempt(phoneKey) {
    if (!phoneKey) return;
    const now = Date.now();
    const entry = failedAttempts.get(phoneKey);
    if (!entry || now - entry.firstAt > LOGIN_WINDOW_MS) {
      failedAttempts.set(phoneKey, { count: 1, firstAt: now });
    } else {
      entry.count += 1;
    }
  }

  function clearFailedAttempts(phoneKey) {
    if (phoneKey) failedAttempts.delete(phoneKey);
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const pathname = url.pathname;
      const method = req.method || "GET";
      const cookies = parseCookies(req.headers.cookie);
      const sessionToken = cookies[SESSION_COOKIE_NAME] || "";

      // --- Health Route ---

      if (pathname === "/api/health" && method === "GET") {
        return sendJson(res, 200, {
          ok: true,
          storage: store.storageType,
          auth: "phone-pin",
        });
      }

      // --- Auth Routes ---

      if (pathname === "/api/auth/me" && method === "GET") {
        const user = await store.getUserBySessionToken(sessionToken);
        return sendJson(res, 200, {
          user,
          storage: store.storageType,
        });
      }

      if (pathname === "/api/auth/signup" && method === "POST") {
        const body = await readJsonBody(req);
        const result = await store.signupUser({
          name: body.name,
          phone: body.phone,
          pin: body.pin,
          todayKey: body.todayKey,
        });
        if (result.error) {
          return sendJson(res, result.statusCode, { error: result.error });
        }
        return sendJson(
          res,
          201,
          { user: result.user, storage: store.storageType },
          { "Set-Cookie": buildSessionCookie(result.sessionToken, req) }
        );
      }

      if (pathname === "/api/auth/login" && method === "POST") {
        const body = await readJsonBody(req);
        const phoneKey = normalizePhone(body.phone);

        if (isRateLimited(phoneKey)) {
          return sendJson(res, 429, {
            error: "Too many wrong PIN attempts. Please wait 5 minutes and try again.",
          });
        }

        const result = await store.loginUser({
          phone: body.phone,
          pin: body.pin,
        });

        if (result.error) {
          // Only rate-limit wrong PINs on real existing accounts (401), not missing accounts (404)
          if (result.statusCode === 401) {
            recordFailedAttempt(phoneKey);
          }
          return sendJson(res, result.statusCode, { error: result.error });
        }

        clearFailedAttempts(phoneKey);
        return sendJson(
          res,
          200,
          { user: result.user, storage: store.storageType },
          { "Set-Cookie": buildSessionCookie(result.sessionToken, req) }
        );
      }

      if (pathname === "/api/auth/logout" && method === "POST") {
        await store.deleteSession(sessionToken);
        return sendJson(
          res,
          200,
          { ok: true },
          { "Set-Cookie": buildSessionCookie("", req, true) }
        );
      }

      // --- Protected User-Scoped Habit Routes ---

      if (pathname.startsWith("/api/habits")) {
        const currentUser = await store.getUserBySessionToken(sessionToken);
        if (!currentUser) {
          return sendJson(res, 401, {
            error: "Please sign in with your phone number and PIN first.",
          });
        }

        const userId = currentUser.id;

        if (pathname === "/api/habits" && method === "GET") {
          return sendJson(res, 200, {
            user: currentUser,
            storage: store.storageType,
            habits: await store.listHabits(userId),
          });
        }

        if (pathname === "/api/habits" && method === "POST") {
          const body = await readJsonBody(req);
          const result = await store.createHabit(userId, {
            name: body.name,
            fallback: body.fallback,
            createdAt: body.createdAt,
          });
          if (result.error) {
            return sendJson(res, result.statusCode, { error: result.error });
          }
          return sendJson(res, 201, { habit: result.habit });
        }

        if (pathname === "/api/habits/restore" && method === "POST") {
          const body = await readJsonBody(req);
          const result = await store.restoreHabit(userId, body.habit);
          if (result.error) {
            return sendJson(res, result.statusCode, { error: result.error });
          }
          return sendJson(res, 201, { habit: result.habit });
        }

        const logMatch = pathname.match(
          /^\/api\/habits\/([^/]+)\/logs\/(\d{4}-\d{2}-\d{2})$/
        );
        if (logMatch && method === "PUT") {
          const habitId = decodeURIComponent(logMatch[1]);
          const logDate = logMatch[2];
          const body = await readJsonBody(req);
          const result = await store.setHabitLog(
            userId,
            habitId,
            logDate,
            body.status
          );
          if (result.error) {
            return sendJson(res, result.statusCode, {
              error: result.error,
              blocked: Boolean(result.blocked),
            });
          }
          return sendJson(res, 200, { habit: result.habit });
        }

        const habitMatch = pathname.match(/^\/api\/habits\/([^/]+)$/);
        if (habitMatch) {
          const habitId = decodeURIComponent(habitMatch[1]);

          if (method === "PATCH") {
            const body = await readJsonBody(req);
            const result = await store.updateHabitFallback(
              userId,
              habitId,
              body.fallback
            );
            if (result.error) {
              return sendJson(res, result.statusCode, { error: result.error });
            }
            return sendJson(res, 200, { habit: result.habit });
          }

          if (method === "DELETE") {
            const result = await store.deleteHabit(userId, habitId);
            if (result.error) {
              return sendJson(res, result.statusCode, { error: result.error });
            }
            return sendJson(res, 200, { deleted: result.deleted });
          }
        }
      }

      // --- Protected User-Scoped To-Do Routes ---

      if (pathname.startsWith("/api/todos")) {
        const currentUser = await store.getUserBySessionToken(sessionToken);
        if (!currentUser) {
          return sendJson(res, 401, {
            error: "Please sign in with your phone number and PIN first.",
          });
        }

        const userId = currentUser.id;

        if (pathname === "/api/todos" && method === "GET") {
          return sendJson(res, 200, {
            todos: await store.listTodos(userId),
          });
        }

        if (pathname === "/api/todos" && method === "POST") {
          const body = await readJsonBody(req);
          const result = await store.createTodo(userId, {
            title: body.title,
            priority: Boolean(body.priority),
            dueDate: body.dueDate || "",
            createdAt: body.createdAt,
          });
          if (result.error) {
            return sendJson(res, result.statusCode, { error: result.error });
          }
          return sendJson(res, 201, { todo: result.todo });
        }

        if (pathname === "/api/todos/restore" && method === "POST") {
          const body = await readJsonBody(req);
          const result = await store.restoreTodo(userId, body.todo);
          if (result.error) {
            return sendJson(res, result.statusCode, { error: result.error });
          }
          return sendJson(res, 201, { todo: result.todo });
        }

        if (pathname === "/api/todos/completed" && method === "DELETE") {
          const result = await store.clearCompletedTodos(userId);
          return sendJson(res, 200, { cleared: result.cleared });
        }

        const todoMatch = pathname.match(/^\/api\/todos\/([^/]+)$/);
        if (todoMatch) {
          const todoId = decodeURIComponent(todoMatch[1]);

          if (method === "PATCH") {
            const body = await readJsonBody(req);
            const result = await store.updateTodo(userId, todoId, body);
            if (result.error) {
              return sendJson(res, result.statusCode, { error: result.error });
            }
            return sendJson(res, 200, { todo: result.todo });
          }

          if (method === "DELETE") {
            const result = await store.deleteTodo(userId, todoId);
            if (result.error) {
              return sendJson(res, result.statusCode, { error: result.error });
            }
            return sendJson(res, 200, { deleted: result.deleted });
          }
        }
      }

      if (pathname.startsWith("/api/")) {
        return sendJson(res, 404, { error: "API route not found." });
      }

      // --- Static Frontend Files ---

      const staticEntry = STATIC_FILES[pathname];
      if (staticEntry && (method === "GET" || method === "HEAD")) {
        const filePath = path.join(staticDir, staticEntry.file);
        const content = fs.readFileSync(filePath);
        res.writeHead(200, { "Content-Type": staticEntry.type });
        if (method === "HEAD") {
          res.end();
        } else {
          res.end(content);
        }
        return;
      }

      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
    } catch (err) {
      console.error("Server error:", err);
      const status = err.message === "Invalid JSON body" ? 400 : 500;
      sendJson(res, status, { error: err.message || "Internal server error" });
    }
  });
}

async function startServer() {
  const PORT = Number(process.env.PORT) || 8095;
  const HOST = process.env.HOST || "0.0.0.0";
  const dbPath =
    process.env.DB_PATH || path.join(__dirname, "data", "habits.db");
  const store = await createDatabase({
    databaseUrl: process.env.DATABASE_URL,
    dbPath,
  });
  const server = createAppServer(store, __dirname);

  server.listen(PORT, HOST, () => {
    console.log(`Daily Habit Tracker running at http://localhost:${PORT}`);
    console.log(`Storage: ${store.storageType} (${store.location})`);
  });

  process.on("SIGINT", async () => {
    await store.close();
    server.close(() => process.exit(0));
  });
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error("Failed to start server:", err);
    process.exit(1);
  });
}

module.exports = { createAppServer };
