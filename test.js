const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDatabase } = require("./db");
const { createAppServer } = require("./server");
const appLogic = require("./app");

async function runTests() {
  // --- Part 1: Pure frontend calculation tests ---
  const migrated = appLogic.normalizeHistory(null, ["2026-11-24", "2026-11-25"]);
  assert.deepStrictEqual(migrated, {
    "2026-11-24": "full",
    "2026-11-25": "full",
  });

  const eve = appLogic.getEveningCountdown(new Date(2026, 10, 26, 21, 36, 0));
  assert.strictEqual(eve.active, true);
  assert.strictEqual(eve.label, "2h 24m left");

  // --- Part 2: SQLite Database + HTTP REST API end-to-end tests ---
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "habit-tracker-test-"));
  const dbPath = path.join(tmpDir, "test-habits.db");
  let store = createDatabase(dbPath);
  let server = createAppServer(store, __dirname);

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function req(urlPath, options = {}) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    return { status: res.status, data: await res.json() };
  }

  try {
    // 1. Health check
    const health = await req("/api/health");
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.data.ok, true);
    assert.strictEqual(health.data.storage, "sqlite");

    // 2. Create habit with custom fallback
    const created = await req("/api/habits", {
      method: "POST",
      body: JSON.stringify({
        name: "Read 10 pages",
        fallback: "Read 2 pages",
        createdAt: "2026-11-24",
      }),
    });
    assert.strictEqual(created.status, 201);
    const habitId = created.data.habit.id;
    assert.strictEqual(created.data.habit.fallback, "Read 2 pages");

    // 3. Duplicate name rejected (409)
    const dup = await req("/api/habits", {
      method: "POST",
      body: JSON.stringify({ name: "read 10 pages" }),
    });
    assert.strictEqual(dup.status, 409);

    // 4. Log 2 consecutive Mini Saves (allowed), then verify 3rd is blocked (409)
    const m1 = await req(`/api/habits/${habitId}/logs/2026-11-24`, {
      method: "PUT",
      body: JSON.stringify({ status: "mini" }),
    });
    assert.strictEqual(m1.status, 200);
    assert.strictEqual(m1.data.habit.history["2026-11-24"], "mini");

    const m2 = await req(`/api/habits/${habitId}/logs/2026-11-25`, {
      method: "PUT",
      body: JSON.stringify({ status: "mini" }),
    });
    assert.strictEqual(m2.status, 200);

    const m3Blocked = await req(`/api/habits/${habitId}/logs/2026-11-26`, {
      method: "PUT",
      body: JSON.stringify({ status: "mini" }),
    });
    assert.strictEqual(m3Blocked.status, 409);
    assert.strictEqual(m3Blocked.data.blocked, true);

    // Full Win on day 3 succeeds!
    const f3 = await req(`/api/habits/${habitId}/logs/2026-11-26`, {
      method: "PUT",
      body: JSON.stringify({ status: "full" }),
    });
    assert.strictEqual(f3.status, 200);
    assert.strictEqual(f3.data.habit.history["2026-11-26"], "full");

    // 5. Update custom fallback via PATCH
    const patched = await req(`/api/habits/${habitId}`, {
      method: "PATCH",
      body: JSON.stringify({ fallback: "Read 1 page" }),
    });
    assert.strictEqual(patched.status, 200);
    assert.strictEqual(patched.data.habit.fallback, "Read 1 page");

    // 6. Delete + Restore (Undo) preserves full history in SQLite
    const del = await req(`/api/habits/${habitId}`, { method: "DELETE" });
    assert.strictEqual(del.status, 200);
    assert.strictEqual((await req("/api/habits")).data.habits.length, 0);

    const restored = await req("/api/habits/restore", {
      method: "POST",
      body: JSON.stringify({ habit: del.data.deleted }),
    });
    assert.strictEqual(restored.status, 201);
    assert.strictEqual(restored.data.habit.history["2026-11-26"], "full");
    assert.strictEqual(restored.data.habit.fallback, "Read 1 page");

    // 7. Close and reopen SQLite file to verify real disk persistence!
    await new Promise((resolve) => server.close(resolve));
    store.close();

    store = createDatabase(dbPath);
    const persistedHabits = store.listHabits();
    assert.strictEqual(persistedHabits.length, 1);
    assert.strictEqual(persistedHabits[0].name, "Read 10 pages");
    assert.strictEqual(persistedHabits[0].history["2026-11-24"], "mini");
    assert.strictEqual(persistedHabits[0].history["2026-11-25"], "mini");
    assert.strictEqual(persistedHabits[0].history["2026-11-26"], "full");

    console.log("All frontend, REST API, and SQLite persistence tests passed!");
  } finally {
    if (server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
    try {
      store.close();
    } catch {
      // already closed
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
