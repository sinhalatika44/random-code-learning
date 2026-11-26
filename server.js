const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { createDatabase } = require("./db");

const STATIC_FILES = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/styles.css": { file: "styles.css", type: "text/css; charset=utf-8" },
  "/app.js": { file: "app.js", type: "application/javascript; charset=utf-8" },
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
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

/**
 * Creates the HTTP server that serves both:
 * - Static frontend files (index.html, styles.css, app.js)
 * - JSON REST API routes (/api/habits...) backed by SQLite
 */
function createAppServer(store, staticDir = __dirname) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const pathname = url.pathname;
      const method = req.method || "GET";

      // --- API Routes ---

      if (pathname === "/api/health" && method === "GET") {
        return sendJson(res, 200, {
          ok: true,
          storage: "sqlite",
          initialized: store.isInitialized(),
        });
      }

      if (pathname === "/api/habits" && method === "GET") {
        return sendJson(res, 200, {
          initialized: store.isInitialized(),
          habits: store.listHabits(),
        });
      }

      if (pathname === "/api/habits" && method === "POST") {
        const body = await readJsonBody(req);
        const result = store.createHabit({
          name: body.name,
          fallback: body.fallback,
          createdAt: body.createdAt,
        });
        if (result.error) {
          return sendJson(res, result.statusCode, { error: result.error });
        }
        return sendJson(res, 201, { habit: result.habit });
      }

      if (pathname === "/api/habits/seed" && method === "POST") {
        const body = await readJsonBody(req);
        const habits = store.seedDefaultsIfUninitialized(body.todayKey);
        return sendJson(res, 200, { habits });
      }

      if (pathname === "/api/habits/import" && method === "POST") {
        const body = await readJsonBody(req);
        const result = store.importFromLocalStorage(body.habits);
        return sendJson(res, 200, result);
      }

      if (pathname === "/api/habits/restore" && method === "POST") {
        const body = await readJsonBody(req);
        const result = store.restoreHabit(body.habit);
        if (result.error) {
          return sendJson(res, result.statusCode, { error: result.error });
        }
        return sendJson(res, 201, { habit: result.habit });
      }

      // PUT /api/habits/:id/logs/:date
      const logMatch = pathname.match(/^\/api\/habits\/([^/]+)\/logs\/(\d{4}-\d{2}-\d{2})$/);
      if (logMatch && method === "PUT") {
        const habitId = decodeURIComponent(logMatch[1]);
        const logDate = logMatch[2];
        const body = await readJsonBody(req);
        const result = store.setHabitLog(habitId, logDate, body.status);
        if (result.error) {
          return sendJson(res, result.statusCode, {
            error: result.error,
            blocked: Boolean(result.blocked),
          });
        }
        return sendJson(res, 200, { habit: result.habit });
      }

      // PATCH or DELETE /api/habits/:id
      const habitMatch = pathname.match(/^\/api\/habits\/([^/]+)$/);
      if (habitMatch) {
        const habitId = decodeURIComponent(habitMatch[1]);

        if (method === "PATCH") {
          const body = await readJsonBody(req);
          const result = store.updateHabitFallback(habitId, body.fallback);
          if (result.error) {
            return sendJson(res, result.statusCode, { error: result.error });
          }
          return sendJson(res, 200, { habit: result.habit });
        }

        if (method === "DELETE") {
          const result = store.deleteHabit(habitId);
          if (result.error) {
            return sendJson(res, result.statusCode, { error: result.error });
          }
          return sendJson(res, 200, { deleted: result.deleted });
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
      const status = err.message === "Invalid JSON body" ? 400 : 500;
      sendJson(res, status, { error: err.message || "Internal server error" });
    }
  });
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 8095;
  const HOST = process.env.HOST || "0.0.0.0";
  const dbPath = process.env.DB_PATH || path.join(__dirname, "data", "habits.db");
  const store = createDatabase(dbPath);
  const server = createAppServer(store, __dirname);

  server.listen(PORT, HOST, () => {
    console.log(`Daily Habit Tracker running at http://localhost:${PORT}`);
    console.log(`SQLite database stored at ${dbPath}`);
  });

  process.on("SIGINT", () => {
    store.close();
    server.close(() => process.exit(0));
  });
}

module.exports = { createAppServer };
