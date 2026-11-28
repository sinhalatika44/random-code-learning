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

  // --- Part 2: Auth, Multi-User Profile Isolation, REST API & Database Persistence ---
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "habit-tracker-test-"));
  const dbPath = path.join(tmpDir, "test-habits.db");
  let store = await createDatabase({ dbPath, databaseUrl: "" });
  let server = createAppServer(store, __dirname);

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function req(urlPath, options = {}, cookie = "") {
    const headers = { "Content-Type": "application/json" };
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(`${baseUrl}${urlPath}`, {
      headers,
      ...options,
    });
    const setCookie = res.headers.get("set-cookie") || "";
    const sessionCookie = setCookie.split(";")[0] || "";
    return { status: res.status, data: await res.json(), cookie: sessionCookie };
  }

  try {
    // 1. Health check & unauthenticated access blocked (401)
    const health = await req("/api/health");
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.data.auth, "phone-pin");

    const unauth = await req("/api/habits");
    assert.strictEqual(unauth.status, 401);

    // 2. Sign up User A (Latika, phone + 4-digit PIN)
    const badPin = await req("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ name: "Latika", phone: "9876543210", pin: "12" }),
    });
    assert.strictEqual(badPin.status, 400);

    const signupA = await req("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        name: "Latika",
        phone: "98765 43210",
        pin: "1234",
        todayKey: "2026-11-26",
      }),
    });
    assert.strictEqual(signupA.status, 201);
    assert.strictEqual(signupA.data.user.name, "Latika");
    assert.strictEqual(signupA.data.user.phone, "9876543210");
    assert.ok(signupA.cookie.startsWith("habit_session="));
    const cookieA = signupA.cookie;

    // Duplicate phone number rejected
    const dupPhone = await req("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ name: "Other", phone: "9876543210", pin: "9999" }),
    });
    assert.strictEqual(dupPhone.status, 409);

    // User A gets 4 starter habits
    const listA0 = await req("/api/habits", {}, cookieA);
    assert.strictEqual(listA0.status, 200);
    assert.strictEqual(listA0.data.habits.length, 4);

    // User A creates a private habit
    const createdA = await req(
      "/api/habits",
      {
        method: "POST",
        body: JSON.stringify({
          name: "Latika Secret Reading",
          fallback: "Read 2 pages",
          createdAt: "2026-11-24",
        }),
      },
      cookieA
    );
    assert.strictEqual(createdA.status, 201);
    const habitAId = createdA.data.habit.id;

    // 3. Sign up User B (Rishant, different phone + 4-digit PIN)
    const signupB = await req("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        name: "Rishant",
        phone: "9999988888",
        pin: "5678",
        todayKey: "2026-11-26",
      }),
    });
    assert.strictEqual(signupB.status, 201);
    const cookieB = signupB.cookie;

    // 4. STRICT PROFILE ISOLATION: User B CANNOT see, edit, log, or delete User A's habits!
    const listB = await req("/api/habits", {}, cookieB);
    assert.strictEqual(listB.status, 200);
    assert.strictEqual(
      listB.data.habits.some((h) => h.id === habitAId),
      false
    );

    const bTriesPatchA = await req(
      `/api/habits/${habitAId}`,
      { method: "PATCH", body: JSON.stringify({ fallback: "Hacked" }) },
      cookieB
    );
    assert.strictEqual(bTriesPatchA.status, 404);

    const bTriesLogA = await req(
      `/api/habits/${habitAId}/logs/2026-11-26`,
      { method: "PUT", body: JSON.stringify({ status: "full" }) },
      cookieB
    );
    assert.strictEqual(bTriesLogA.status, 404);

    const bTriesDeleteA = await req(
      `/api/habits/${habitAId}`,
      { method: "DELETE" },
      cookieB
    );
    assert.strictEqual(bTriesDeleteA.status, 404);

    // 5. Option A 2-consecutive-mini rule on User A's habit
    const m1 = await req(
      `/api/habits/${habitAId}/logs/2026-11-24`,
      { method: "PUT", body: JSON.stringify({ status: "mini" }) },
      cookieA
    );
    assert.strictEqual(m1.status, 200);

    const m2 = await req(
      `/api/habits/${habitAId}/logs/2026-11-25`,
      { method: "PUT", body: JSON.stringify({ status: "mini" }) },
      cookieA
    );
    assert.strictEqual(m2.status, 200);

    const m3Blocked = await req(
      `/api/habits/${habitAId}/logs/2026-11-26`,
      { method: "PUT", body: JSON.stringify({ status: "mini" }) },
      cookieA
    );
    assert.strictEqual(m3Blocked.status, 409);
    assert.strictEqual(m3Blocked.data.blocked, true);

    const f3 = await req(
      `/api/habits/${habitAId}/logs/2026-11-26`,
      { method: "PUT", body: JSON.stringify({ status: "full" }) },
      cookieA
    );
    assert.strictEqual(f3.status, 200);

    // Non-existent phone returns 404 (not 401) and does not lock out signup/login
    const missingUser = await req("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ phone: "7777777777", pin: "1234" }),
    });
    assert.strictEqual(missingUser.status, 404);

    // 6. Logout, wrong PIN rejection, and login back in
    const logoutA = await req("/api/auth/logout", { method: "POST" }, cookieA);
    assert.strictEqual(logoutA.status, 200);
    const afterLogout = await req("/api/habits", {}, cookieA);
    assert.strictEqual(afterLogout.status, 401);

    const wrongPin = await req("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ phone: "9876543210", pin: "0000" }),
    });
    assert.strictEqual(wrongPin.status, 401);

    const loginA = await req("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ phone: "9876543210", pin: "1234" }),
    });
    assert.strictEqual(loginA.status, 200);
    assert.strictEqual(loginA.data.user.name, "Latika");
    const newCookieA = loginA.cookie;

    // 7. To-Do List API + Strict Profile Isolation
    const todoCreatedA = await req(
      "/api/todos",
      {
        method: "POST",
        body: JSON.stringify({
          title: "Pay electricity bill",
          priority: true,
          dueDate: "2026-11-30",
          createdAt: "2026-11-26",
        }),
      },
      newCookieA
    );
    assert.strictEqual(todoCreatedA.status, 201);
    const todoAId = todoCreatedA.data.todo.id;
    assert.strictEqual(todoCreatedA.data.todo.priority, true);
    assert.strictEqual(todoCreatedA.data.todo.dueDate, "2026-11-30");

    // User B cannot see, toggle, or delete User A's to-do
    const todosB = await req("/api/todos", {}, cookieB);
    assert.strictEqual(todosB.status, 200);
    assert.strictEqual(todosB.data.todos.length, 0);

    const bTriesTodoA = await req(
      `/api/todos/${todoAId}`,
      { method: "PATCH", body: JSON.stringify({ done: true }) },
      cookieB
    );
    assert.strictEqual(bTriesTodoA.status, 404);

    // User A checks off to-do, deletes, and restores it
    const todoDoneA = await req(
      `/api/todos/${todoAId}`,
      { method: "PATCH", body: JSON.stringify({ done: true }) },
      newCookieA
    );
    assert.strictEqual(todoDoneA.status, 200);
    assert.strictEqual(todoDoneA.data.todo.done, true);

    const todoDelA = await req(`/api/todos/${todoAId}`, { method: "DELETE" }, newCookieA);
    assert.strictEqual(todoDelA.status, 200);

    const todoRestoreA = await req(
      "/api/todos/restore",
      { method: "POST", body: JSON.stringify({ todo: todoDelA.data.deleted }) },
      newCookieA
    );
    assert.strictEqual(todoRestoreA.status, 201);
    assert.strictEqual(todoRestoreA.data.todo.done, true);

    // 8. Reopen SQLite file from disk to verify real persistence of users + isolated habits & todos!
    await new Promise((resolve) => server.close(resolve));
    await store.close();

    store = await createDatabase({ dbPath, databaseUrl: "" });
    const persistedUserA = await store.getUserBySessionToken(
      decodeURIComponent(newCookieA.replace("habit_session=", ""))
    );
    assert.strictEqual(persistedUserA.name, "Latika");
    const persistedHabitsA = await store.listHabits(persistedUserA.id);
    const target = persistedHabitsA.find((h) => h.id === habitAId);
    assert.ok(target);
    assert.strictEqual(target.history["2026-11-26"], "full");

    const persistedTodosA = await store.listTodos(persistedUserA.id);
    assert.strictEqual(persistedTodosA.length, 1);
    assert.strictEqual(persistedTodosA[0].title, "Pay electricity bill");
    assert.strictEqual(persistedTodosA[0].done, true);

    console.log("All auth, profile isolation, habits, to-dos, and database tests passed!");
  } finally {
    if (server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
    try {
      await store.close();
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
