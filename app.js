(() => {
  const STORAGE_KEY = "daily-habits-v1";
  const MAX_CONSECUTIVE_MINIS = 2;
  const EVENING_START_HOUR = 20; // 8:00 PM local time

  const DEFAULT_HABITS = [
    { name: "Drink 8 glasses of water", fallback: "Drink 4 glasses" },
    { name: "Take a 15-minute walk", fallback: "5-minute walk" },
    { name: "Read 10 pages", fallback: "Read 2 pages" },
    { name: "10-minute evening tidy", fallback: "2-minute tidy" },
  ];

  const HABIT_IDEAS = [
    {
      category: "Health & wellness",
      items: [
        { name: "Drink 8 glasses of water", fallback: "Drink 4 glasses" },
        { name: "Take a 15-minute walk", fallback: "5-minute walk" },
        { name: "Stretch before bed", fallback: "2-minute stretch" },
        { name: "Take daily vitamins", fallback: "Set out tomorrow's" },
      ],
    },
    {
      category: "Learning & focus",
      items: [
        { name: "Read 10 pages", fallback: "Read 2 pages" },
        { name: "Practice coding or a language for 20 min", fallback: "5-minute practice" },
        { name: "Write in a journal", fallback: "Write 2 sentences" },
      ],
    },
    {
      category: "Home & personal admin",
      items: [
        { name: "Make the bed", fallback: "Straighten pillows" },
        { name: "10-minute evening tidy", fallback: "2-minute tidy" },
        { name: "Review tomorrow's to-do list", fallback: "Pick top 1 priority" },
      ],
    },
    {
      category: "Digital wellness",
      items: [
        { name: "No phone for first 30 min after waking", fallback: "No phone for 10 min" },
        { name: "Screen-off by 10:00 pm", fallback: "Screen-off by 10:30 pm" },
      ],
    },
  ];

  const KNOWN_FALLBACKS = new Map();
  HABIT_IDEAS.forEach((group) => {
    group.items.forEach((item) => {
      KNOWN_FALLBACKS.set(item.name.toLowerCase(), item.fallback);
    });
  });

  // --- Timezone-safe Local Date Helpers ---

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

  function dateKeyToDate(dateKey) {
    const [year, month, day] = dateKey.split("-").map(Number);
    return new Date(year, month - 1, day);
  }

  function formatDisplayDate(date = new Date()) {
    return date.toLocaleDateString(undefined, {
      weekday: "long",
      month: "short",
      day: "numeric",
    });
  }

  function getGreeting(date = new Date()) {
    const hour = date.getHours();
    if (hour < 12) return "Good morning";
    if (hour < 17) return "Good afternoon";
    return "Good evening";
  }

  function getEveningCountdown(now = new Date()) {
    const hour = now.getHours();
    if (hour < EVENING_START_HOUR) {
      return { active: false, minutesLeft: 0, label: "" };
    }
    const nextMidnight = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
      0,
      0,
      0,
      0
    );
    const msLeft = Math.max(0, nextMidnight.getTime() - now.getTime());
    const minutesLeft = Math.max(1, Math.ceil(msLeft / 60000));
    const hours = Math.floor(minutesLeft / 60);
    const mins = minutesLeft % 60;
    const label = hours > 0 ? `${hours}h ${mins}m left` : `${mins}m left`;
    return { active: true, minutesLeft, label };
  }

  // --- Pure Streak, Mini Save, Progress & 7-Day History Logic ---

  function normalizeHistory(rawHistory, legacyCompletedDates) {
    const history = {};
    if (Array.isArray(legacyCompletedDates)) {
      legacyCompletedDates.forEach((d) => {
        if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
          history[d] = "full";
        }
      });
    }
    if (rawHistory && typeof rawHistory === "object" && !Array.isArray(rawHistory)) {
      Object.entries(rawHistory).forEach(([dateKey, status]) => {
        if (
          /^\d{4}-\d{2}-\d{2}$/.test(dateKey) &&
          (status === "full" || status === "mini")
        ) {
          history[dateKey] = status;
        }
      });
    }
    return history;
  }

  function getHabitStatus(habit, dateKey) {
    const history = habit && habit.history ? habit.history : {};
    const status = history[dateKey];
    return status === "full" || status === "mini" ? status : null;
  }

  function isCompletedOn(habit, dateKey) {
    return getHabitStatus(habit, dateKey) !== null;
  }

  function computeStreak(history, todayKey) {
    const map = normalizeHistory(history);
    const yesterdayKey = shiftDateKey(todayKey, -1);

    let cursor = null;
    if (map[todayKey]) {
      cursor = todayKey;
    } else if (map[yesterdayKey]) {
      cursor = yesterdayKey;
    } else {
      return 0;
    }

    let streak = 0;
    while (map[cursor]) {
      streak += 1;
      cursor = shiftDateKey(cursor, -1);
    }
    return streak;
  }

  function getConsecutiveMinisBefore(history, todayKey) {
    const map = normalizeHistory(history);
    let count = 0;
    let cursor = shiftDateKey(todayKey, -1);
    while (map[cursor] === "mini") {
      count += 1;
      cursor = shiftDateKey(cursor, -1);
    }
    return count;
  }

  function canUseMiniToday(habit, todayKey) {
    if (getHabitStatus(habit, todayKey) === "mini") return true;
    return getConsecutiveMinisBefore(habit.history, todayKey) < MAX_CONSECUTIVE_MINIS;
  }

  function isStreakAtRisk(habit, todayKey) {
    if (getHabitStatus(habit, todayKey) !== null) return false;
    return computeStreak(habit.history, todayKey) > 0;
  }

  function setHabitStatusForDate(habit, dateKey, targetStatus) {
    const history = normalizeHistory(habit.history);
    const current = history[dateKey] || null;

    if (targetStatus === "mini" && current !== "mini") {
      if (getConsecutiveMinisBefore(history, dateKey) >= MAX_CONSECUTIVE_MINIS) {
        return { habit, blocked: true };
      }
    }

    if (current === targetStatus || targetStatus === null) {
      delete history[dateKey];
    } else {
      history[dateKey] = targetStatus;
    }

    return {
      habit: {
        ...habit,
        history,
      },
      blocked: false,
    };
  }

  function toggleHabitForDate(habit, dateKey) {
    return setHabitStatusForDate(habit, dateKey, "full").habit;
  }

  function computeDailyProgress(habits, dateKey) {
    const total = habits.length;
    let fullCount = 0;
    let miniCount = 0;

    habits.forEach((h) => {
      const status = getHabitStatus(h, dateKey);
      if (status === "full") fullCount += 1;
      else if (status === "mini") miniCount += 1;
    });

    const closedCount = fullCount + miniCount;
    const pendingCount = total - closedCount;
    const score = fullCount + miniCount * 0.5;
    const pct = total === 0 ? 0 : Math.round((score / total) * 100);
    const fullPct = total === 0 ? 0 : (fullCount / total) * 100;
    const miniPct = total === 0 ? 0 : (miniCount * 0.5 / total) * 100;
    const allFull = total > 0 && fullCount === total;
    const allClosed = total > 0 && closedCount === total;

    return {
      total,
      fullCount,
      miniCount,
      closedCount,
      pendingCount,
      score,
      pct,
      fullPct,
      miniPct,
      allFull,
      allClosed,
    };
  }

  function getLast7DaysSummary(habits, todayKey) {
    const days = [];
    const total = habits.length;

    for (let offset = -6; offset <= 0; offset += 1) {
      const dateKey = shiftDateKey(todayKey, offset);
      const dateObj = dateKeyToDate(dateKey);
      const letter = dateObj
        .toLocaleDateString(undefined, { weekday: "short" })
        .slice(0, 1);
      const fullLabel = dateObj.toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
      });

      const progress = computeDailyProgress(habits, dateKey);
      let state = "none";
      if (total > 0 && progress.allFull) {
        state = "perfect";
      } else if (total > 0 && progress.allClosed) {
        state = "saved";
      } else if (progress.closedCount > 0) {
        state = "partial";
      }

      days.push({
        dateKey,
        letter,
        fullLabel,
        isToday: offset === 0,
        state,
        ...progress,
      });
    }

    return days;
  }

  function createHabit(name, todayKey, fallback = "") {
    const id =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `habit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const cleanName = name.trim();
    const cleanFallback =
      typeof fallback === "string" && fallback.trim()
        ? fallback.trim()
        : KNOWN_FALLBACKS.get(cleanName.toLowerCase()) || "";

    return {
      id,
      name: cleanName,
      fallback: cleanFallback,
      createdAt: todayKey,
      history: {},
    };
  }

  // Export pure helpers when loaded in Node for automated testing
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      getLocalDateKey,
      shiftDateKey,
      getEveningCountdown,
      normalizeHistory,
      getHabitStatus,
      isCompletedOn,
      computeStreak,
      getConsecutiveMinisBefore,
      canUseMiniToday,
      isStreakAtRisk,
      setHabitStatusForDate,
      toggleHabitForDate,
      computeDailyProgress,
      getLast7DaysSummary,
      createHabit,
      MAX_CONSECUTIVE_MINIS,
    };
    return;
  }

  // --- Browser State, Auth & Backend API Client ---

  let currentDayKey = getLocalDateKey();
  let selectedDayKey = currentDayKey;
  let useBackend = false;
  let storageType = "local"; // "postgres" | "sqlite" | "local"
  let currentUser = null;
  let authMode = "login"; // "login" | "signup"
  let activeTab = "habits"; // "habits" | "todos"
  let todoFilter = "all"; // "all" | "open" | "done"
  let newTodoPriority = false;
  let state = { lastActiveDate: currentDayKey, habits: [], todos: [] };
  let lastDeleted = null;
  let lastDeletedTodo = null;
  let editingFallbackId = null;
  let toastTimer = null;
  let saveFlashTimer = null;

  function normalizeHabitRecord(h, fallbackDateKey) {
    const cleanName = h.name.trim();
    const existingFallback =
      typeof h.fallback === "string" ? h.fallback.trim() : "";
    const fallback =
      existingFallback || KNOWN_FALLBACKS.get(cleanName.toLowerCase()) || "";

    return {
      id:
        typeof h.id === "string"
          ? h.id
          : createHabit(cleanName, fallbackDateKey).id,
      name: cleanName,
      fallback,
      createdAt:
        typeof h.createdAt === "string" ? h.createdAt : fallbackDateKey,
      history: normalizeHistory(h.history, h.completedDates),
    };
  }

  function loadLocalFallback(todayKey) {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return {
          lastActiveDate: todayKey,
          habits: DEFAULT_HABITS.map((item) =>
            createHabit(item.name, todayKey, item.fallback)
          ),
        };
      }
      const parsed = JSON.parse(raw);
      const habits = Array.isArray(parsed.habits)
        ? parsed.habits
            .filter((h) => h && typeof h.name === "string" && h.name.trim())
            .map((h) => normalizeHabitRecord(h, todayKey))
        : [];
      const todos = Array.isArray(parsed.todos)
        ? parsed.todos.filter((t) => t && typeof t.title === "string" && t.title.trim())
        : [];
      return { lastActiveDate: todayKey, habits, todos };
    } catch {
      return {
        lastActiveDate: todayKey,
        habits: DEFAULT_HABITS.map((item) =>
          createHabit(item.name, todayKey, item.fallback)
        ),
        todos: [],
      };
    }
  }

  function saveLocalCache(flash = true) {
    state.lastActiveDate = currentDayKey;
    if (!useBackend) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {
        // Ignore storage quota or private-mode errors gracefully
      }
    }
    if (flash) {
      flashSavedIndicator();
    }
  }

  async function apiRequest(url, options = {}) {
    const response = await fetch(url, {
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
      ...options,
    });

    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) {
      throw new Error("Non-JSON response");
    }

    const data = await response.json();
    if (!response.ok) {
      if (
        response.status === 401 &&
        (url.startsWith("/api/habits") || url.startsWith("/api/todos"))
      ) {
        showAuthScreen("login", "Session expired. Please sign in again.");
      }
      const err = new Error(data.error || `HTTP ${response.status}`);
      err.status = response.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function showAuthScreen(mode = "login", errorMsg = "") {
    currentUser = null;
    state.habits = [];
    state.todos = [];
    selectedDayKey = currentDayKey;
    appCardEl.hidden = true;
    authCardEl.hidden = false;
    profileBarEl.hidden = true;
    setAuthMode(mode);
    if (errorMsg) {
      showAuthError(errorMsg);
    } else {
      clearAuthError();
    }
    document.title = "Sign In · Daily Habits";
  }

  function showAppScreen() {
    authCardEl.hidden = true;
    appCardEl.hidden = false;

    if (useBackend && currentUser) {
      profileBarEl.hidden = false;
      profileNameEl.textContent = `Hi, ${currentUser.name}`;
      profilePhoneEl.textContent = currentUser.maskedPhone || "";
      profileAvatarEl.textContent = (currentUser.name.trim()[0] || "U").toUpperCase();
    } else {
      profileBarEl.hidden = true;
    }

    setActiveTab(activeTab);
    updateDefaultSaveLabel();
    renderAll();
  }

  async function loadAuthenticatedHabits() {
    const [habitsData, todosData] = await Promise.all([
      apiRequest("/api/habits"),
      apiRequest("/api/todos"),
    ]);
    currentUser = habitsData.user || currentUser;
    state.habits = (habitsData.habits || []).map((h) =>
      normalizeHabitRecord(h, currentDayKey)
    );
    state.todos = Array.isArray(todosData.todos) ? todosData.todos : [];
    selectedDayKey = currentDayKey;
    showAppScreen();
  }

  async function initApp() {
    if (window.location.protocol === "file:") {
      useBackend = false;
      state = loadLocalFallback(currentDayKey);
      showAppScreen();
      return;
    }

    try {
      const meData = await apiRequest("/api/auth/me");
      useBackend = true;
      storageType = meData.storage || "sqlite";
      if (meData.user) {
        currentUser = meData.user;
        await loadAuthenticatedHabits();
      } else {
        showAuthScreen("login");
      }
    } catch {
      // Static hosting without backend (e.g. GitHub Pages)
      useBackend = false;
      storageType = "local";
      state = loadLocalFallback(currentDayKey);
      showAppScreen();
    }
  }

  // --- DOM Elements ---

  const authCardEl = document.getElementById("auth-card");
  const appCardEl = document.getElementById("app-card");
  const tabLoginEl = document.getElementById("tab-login");
  const tabSignupEl = document.getElementById("tab-signup");
  const authFormEl = document.getElementById("auth-form");
  const authNameFieldEl = document.getElementById("auth-name-field");
  const authNameInputEl = document.getElementById("auth-name");
  const authPhoneInputEl = document.getElementById("auth-phone");
  const authPinInputEl = document.getElementById("auth-pin");
  const authErrorEl = document.getElementById("auth-error");
  const authSubmitBtnEl = document.getElementById("auth-submit-btn");

  const profileBarEl = document.getElementById("profile-bar");
  const profileAvatarEl = document.getElementById("profile-avatar");
  const profileNameEl = document.getElementById("profile-name");
  const profilePhoneEl = document.getElementById("profile-phone");
  const logoutBtnEl = document.getElementById("logout-btn");

  const navTabHabitsEl = document.getElementById("nav-tab-habits");
  const navTabTodosEl = document.getElementById("nav-tab-todos");
  const todoTabCountEl = document.getElementById("todo-tab-count");
  const panelHabitsEl = document.getElementById("panel-habits");
  const panelTodosEl = document.getElementById("panel-todos");

  const todoProgressBadgeEl = document.getElementById("todo-progress-badge");
  const todoProgressCountEl = document.getElementById("todo-progress-count");
  const todoProgressPctEl = document.getElementById("todo-progress-pct");
  const todoProgressTrackEl = document.getElementById("todo-progress-track");
  const todoProgressFillEl = document.getElementById("todo-progress-fill");
  const todoProgressCaptionEl = document.getElementById("todo-progress-caption");
  const todoFormEl = document.getElementById("todo-form");
  const todoInputEl = document.getElementById("todo-input");
  const todoPriorityToggleEl = document.getElementById("todo-priority-toggle");
  const todoDueInputEl = document.getElementById("todo-due-input");
  const todoFilterEls = Array.from(document.querySelectorAll(".filter-pill"));
  const todoClearDoneEl = document.getElementById("todo-clear-done");
  const todoListEl = document.getElementById("todo-list");
  const todoEmptyStateEl = document.getElementById("todo-empty-state");
  const todoEmptyTitleEl = document.getElementById("todo-empty-title");
  const todoEmptySubEl = document.getElementById("todo-empty-sub");
  const todoSaveIndicatorEl = document.getElementById("todo-save-indicator");

  const faviconEl = document.getElementById("favicon");
  const greetingEl = document.getElementById("greeting-text");
  const todayDateEl = document.getElementById("today-date");
  const progressBadgeEl = document.getElementById("progress-badge");
  const progressCountEl = document.getElementById("progress-count");
  const progressPctEl = document.getElementById("progress-pct");
  const eveningBannerEl = document.getElementById("evening-banner");
  const eveningTextEl = document.getElementById("evening-text");
  const eveningTimerEl = document.getElementById("evening-timer");
  const progressTrackEl = document.getElementById("progress-track");
  const progressFillFullEl = document.getElementById("progress-fill-full");
  const progressFillMiniEl = document.getElementById("progress-fill-mini");
  const progressCaptionEl = document.getElementById("progress-caption");
  const historyDotsEl = document.getElementById("history-dots");
  const pastDayBannerEl = document.getElementById("past-day-banner");
  const pastDayTextEl = document.getElementById("past-day-text");
  const backTodayBtnEl = document.getElementById("back-today-btn");

  const addFormEl = document.getElementById("add-form");
  const habitInputEl = document.getElementById("habit-input");
  const fallbackInputEl = document.getElementById("fallback-input");
  const ideasToggleEl = document.getElementById("ideas-toggle");
  const ideasDrawerEl = document.getElementById("ideas-drawer");
  const ideasGroupsEl = document.getElementById("ideas-groups");
  const saveIndicatorEl = document.getElementById("save-indicator");

  const habitListEl = document.getElementById("habit-list");
  const emptyStateEl = document.getElementById("empty-state");
  const bestStreakEl = document.getElementById("best-streak");

  const toastEl = document.getElementById("toast");
  const toastTextEl = document.getElementById("toast-text");
  const toastUndoEl = document.getElementById("toast-undo");

  const FAVICON_GREEN =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='%2316a34a'/%3E%3Cpath d='M9.5 16.5l4.2 4.2L22.5 11.8' fill='none' stroke='%23ffffff' stroke-width='3.2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E";
  const FAVICON_AMBER =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='%23f59e0b'/%3E%3Ccircle cx='16' cy='16' r='6.5' fill='none' stroke='%23ffffff' stroke-width='2.8'/%3E%3Cpath d='M16 12.6v3.8l2.5 1.7' fill='none' stroke='%23ffffff' stroke-width='2.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E";

  function updateDefaultSaveLabel() {
    const label = !useBackend
      ? "Saved in browser"
      : storageType === "postgres"
      ? "Synced to Cloud"
      : "Synced to SQLite";
    saveIndicatorEl.textContent = label;
    if (todoSaveIndicatorEl) {
      todoSaveIndicatorEl.textContent = label;
    }
  }

  function flashSavedIndicator() {
    const flashLabel = !useBackend
      ? "Saved"
      : storageType === "postgres"
      ? "Saved to Cloud ✓"
      : "Saved to SQLite ✓";
    saveIndicatorEl.textContent = flashLabel;
    saveIndicatorEl.classList.add("is-flash");
    if (todoSaveIndicatorEl) {
      todoSaveIndicatorEl.textContent = flashLabel;
    }
    clearTimeout(saveFlashTimer);
    saveFlashTimer = setTimeout(() => {
      updateDefaultSaveLabel();
      saveIndicatorEl.classList.remove("is-flash");
    }, 1500);
  }

  function showToast(message, showUndo = true) {
    toastTextEl.textContent = message;
    toastUndoEl.hidden = !showUndo;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
      lastDeleted = null;
    }, 5000);
  }

  function formatScore(score) {
    return Number.isInteger(score) ? String(score) : score.toFixed(1);
  }

  // --- SVG Factories ---

  function createFlameSvg() {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("streak-flame");

    const path = document.createElementNS(svgNS, "path");
    path.setAttribute(
      "d",
      "M8.6 1.6c.2 1.8-.8 3-1.7 3.9-.9.9-1.9 1.9-1.9 3.6 0 1.7 1.3 3.1 3 3.1s3-1.4 3-3.1c0-.9-.4-1.8-1-2.5.1.8-.3 1.5-.9 1.8.4-1.5.2-3.4-.5-6.8Zm-.6 12.9A4.8 4.8 0 0 1 3.2 9.7c0-2.4 1.4-3.9 2.5-5 1-1 1.7-1.8 1.5-3.3a.5.5 0 0 1 .8-.5c2.2 1.7 3.3 4.2 3.1 6.5.5-.4.8-1 .9-1.6a.5.5 0 0 1 .9-.2c.7 1.1 1.1 2.4 1.1 4.1a4.8 4.8 0 0 1-6 4.8Z"
    );
    svg.appendChild(path);
    return svg;
  }

  function createCheckSvg(size = 12) {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 12 12");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");

    const path = document.createElementNS(svgNS, "path");
    path.setAttribute("d", "M2.3 6.3 4.8 8.8 9.7 3.5");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "2.1");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.appendChild(path);
    return svg;
  }

  function createBoltSvg(size = 12) {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");

    const path = document.createElementNS(svgNS, "path");
    path.setAttribute("d", "M9.1 1.7 3.7 9h4l-.8 5.3L12.3 7h-4l.8-5.3Z");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.6");
    path.setAttribute("stroke-linejoin", "round");
    svg.appendChild(path);
    return svg;
  }

  function createRemoveSvg() {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("viewBox", "0 0 14 14");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");

    const path = document.createElementNS(svgNS, "path");
    path.setAttribute("d", "M3.75 3.75 10.25 10.25M10.25 3.75 3.75 10.25");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.6");
    path.setAttribute("stroke-linecap", "round");
    svg.appendChild(path);
    return svg;
  }

  // --- Rendering ---

  function isViewingToday() {
    return selectedDayKey === currentDayKey;
  }

  function renderHeader() {
    const now = new Date();
    if (isViewingToday()) {
      greetingEl.textContent = getGreeting(now);
      todayDateEl.textContent = formatDisplayDate(now);
      pastDayBannerEl.hidden = true;
    } else {
      const selectedDate = dateKeyToDate(selectedDayKey);
      const formatted = formatDisplayDate(selectedDate);
      greetingEl.textContent = "Past Day History";
      todayDateEl.textContent = formatted;
      pastDayTextEl.textContent = `Viewing ${formatted} · tap any habit to edit`;
      pastDayBannerEl.hidden = false;
    }
  }

  function renderProgressAndEvening() {
    const now = new Date();
    const viewingToday = isViewingToday();
    const activeDayKey = selectedDayKey;
    const progress = computeDailyProgress(state.habits, activeDayKey);
    const todayProgress = viewingToday
      ? progress
      : computeDailyProgress(state.habits, currentDayKey);
    const evening = getEveningCountdown(now);
    const atRiskCount = state.habits.filter((h) =>
      isStreakAtRisk(h, currentDayKey)
    ).length;

    const isSavedOnly = progress.allClosed && !progress.allFull;

    progressCountEl.textContent = `${formatScore(progress.score)} / ${progress.total}`;
    progressPctEl.textContent = `${progress.pct}%`;
    progressBadgeEl.classList.toggle("is-complete", progress.allFull);
    progressBadgeEl.classList.toggle("is-saved", isSavedOnly);
    progressBadgeEl.title =
      progress.miniCount > 0
        ? `${progress.fullCount} full (1 pt each) + ${progress.miniCount} mini (0.5 pt each)`
        : `${progress.fullCount} of ${progress.total} completed`;

    progressFillFullEl.style.width = `${progress.fullPct}%`;
    progressFillFullEl.classList.toggle("is-complete", progress.allFull);
    progressFillMiniEl.style.width = `${progress.miniPct}%`;
    progressTrackEl.setAttribute("aria-valuenow", String(progress.pct));

    if (progress.total === 0) {
      progressCaptionEl.textContent = "Add a few small habits to start your day.";
    } else if (!viewingToday) {
      if (progress.allFull) {
        progressCaptionEl.textContent = "Perfect day! Every habit was completed in full.";
      } else if (isSavedOnly) {
        progressCaptionEl.textContent = `Day saved (${progress.fullCount} full, ${progress.miniCount} mini).`;
      } else if (progress.closedCount === 0) {
        progressCaptionEl.textContent = "No habits were checked off on this day.";
      } else {
        progressCaptionEl.textContent = `${progress.fullCount} full${
          progress.miniCount > 0 ? `, ${progress.miniCount} mini` : ""
        } · ${progress.pendingCount} missed on this day.`;
      }
    } else if (progress.allFull) {
      progressCaptionEl.textContent = "Perfect day! All habits completed in full.";
    } else if (isSavedOnly) {
      progressCaptionEl.textContent =
        "Day saved—all streaks protected! Tap any ⚡ habit to upgrade to full.";
    } else if (progress.closedCount === 0) {
      progressCaptionEl.textContent =
        "Tap a habit for a full win, or use ⚡ Mini on tough days.";
    } else {
      progressCaptionEl.textContent = `${progress.pendingCount} ${
        progress.pendingCount === 1 ? "habit" : "habits"
      } left today${
        progress.miniCount > 0
          ? ` (${progress.miniCount} saved with Mini)`
          : ""
      }.`;
    }
    progressCaptionEl.classList.toggle("is-complete", progress.allFull);
    progressCaptionEl.classList.toggle("is-saved", isSavedOnly);

    const showEvening = viewingToday && evening.active && todayProgress.pendingCount > 0;
    eveningBannerEl.hidden = !showEvening;
    if (showEvening) {
      if (atRiskCount > 0) {
        eveningTextEl.textContent = `${atRiskCount} ${
          atRiskCount === 1 ? "streak" : "streaks"
        } at risk — finish full or tap ⚡ Mini to save`;
      } else {
        eveningTextEl.textContent = `${todayProgress.pendingCount} ${
          todayProgress.pendingCount === 1 ? "habit" : "habits"
        } still open tonight — finish or tap ⚡ Mini`;
      }
      eveningTimerEl.textContent = evening.label;
    }

    const todayEveningPending = evening.active && todayProgress.pendingCount > 0;
    if (faviconEl) {
      faviconEl.href = todayEveningPending ? FAVICON_AMBER : FAVICON_GREEN;
    }

    const todaySavedOnly = todayProgress.allClosed && !todayProgress.allFull;
    if (todayProgress.total === 0) {
      document.title = "Daily Habits";
    } else if (todayProgress.allFull) {
      document.title = `✓ ${todayProgress.total}/${todayProgress.total} · Daily Habits`;
    } else if (todaySavedOnly) {
      document.title = `⚡ ${formatScore(todayProgress.score)}/${todayProgress.total} · Daily Habits`;
    } else if (todayEveningPending) {
      document.title = `⏳ ${todayProgress.pendingCount} left · Daily Habits`;
    } else {
      document.title = `${formatScore(todayProgress.score)}/${todayProgress.total} · Daily Habits`;
    }
  }

  function renderHistoryDots() {
    const days = getLast7DaysSummary(state.habits, currentDayKey);
    historyDotsEl.innerHTML = "";

    days.forEach((day) => {
      const isSelected = day.dateKey === selectedDayKey;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `history-day${day.isToday ? " is-today" : ""}${
        isSelected ? " is-selected" : ""
      }`;
      btn.dataset.date = day.dateKey;
      btn.setAttribute("aria-pressed", String(isSelected));

      const dot = document.createElement("span");
      dot.className = `history-dot is-${day.state}${day.isToday ? " is-today" : ""}${
        isSelected ? " is-selected" : ""
      }`;

      if (day.state === "perfect") {
        dot.appendChild(createCheckSvg(10));
      } else if (day.state === "saved") {
        dot.appendChild(createBoltSvg(10));
      }

      const statusText =
        day.state === "perfect"
          ? `Perfect day (${day.fullCount}/${day.total} full)`
          : day.state === "saved"
          ? `Day saved (${day.fullCount} full, ${day.miniCount} mini · ${day.pct}%)`
          : day.state === "partial"
          ? `Partial (${day.fullCount} full, ${day.miniCount} mini · ${day.pct}%)`
          : "No habits logged";

      btn.title = `${day.fullLabel}: ${statusText} (Click to view)`;
      btn.setAttribute("aria-label", `${day.fullLabel}: ${statusText}`);
      btn.addEventListener("click", () => {
        selectedDayKey = day.dateKey;
        renderHeader();
        renderProgressAndEvening();
        renderHistoryDots();
        renderHabits();
      });

      const letter = document.createElement("span");
      letter.className = "history-day-letter";
      letter.textContent = day.letter;

      btn.append(dot, letter);
      historyDotsEl.appendChild(btn);
    });
  }

  function renderHabits() {
    habitListEl.innerHTML = "";
    const hasHabits = state.habits.length > 0;
    emptyStateEl.hidden = hasHabits;

    const viewingToday = isViewingToday();
    const activeDayKey = selectedDayKey;
    const eveningActive = viewingToday && getEveningCountdown(new Date()).active;
    let highestStreak = 0;

    state.habits.forEach((habit) => {
      const status = getHabitStatus(habit, activeDayKey);
      const isFull = status === "full";
      const isMini = status === "mini";
      const streak = computeStreak(habit.history, currentDayKey);
      const atRisk = eveningActive && isStreakAtRisk(habit, currentDayKey);
      const miniAllowed = canUseMiniToday(habit, activeDayKey);
      const minisBefore = getConsecutiveMinisBefore(habit.history, activeDayKey);

      if (streak > highestStreak) highestStreak = streak;

      const li = document.createElement("li");
      li.className = `habit-item${isFull ? " is-done" : ""}${
        isMini ? " is-mini" : ""
      }${atRisk ? " is-at-risk" : ""}`;
      li.dataset.id = habit.id;

      const mainRow = document.createElement("div");
      mainRow.className = "habit-main";

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "habit-toggle";
      toggleBtn.setAttribute("role", "checkbox");
      toggleBtn.setAttribute("aria-checked", isFull ? "true" : isMini ? "mixed" : "false");
      toggleBtn.title = isMini
        ? "Click to upgrade to Full Win (100%)"
        : isFull
        ? "Mark as pending"
        : "Mark Full Win (100%)";

      const checkCircle = document.createElement("span");
      checkCircle.className = "check-circle";
      checkCircle.appendChild(isMini ? createBoltSvg(12) : createCheckSvg(12));

      const nameSpan = document.createElement("span");
      nameSpan.className = "habit-name";
      nameSpan.textContent = habit.name;

      toggleBtn.append(checkCircle, nameSpan);
      toggleBtn.addEventListener("click", () => handleFullToggle(habit.id));

      const streakBadge = document.createElement("span");
      streakBadge.className = `streak-badge${streak > 0 ? " has-streak" : ""}${
        atRisk ? " is-risk" : ""
      }`;
      streakBadge.title =
        streak === 0
          ? "No active streak yet"
          : atRisk
          ? `${streak}-day streak at risk tonight`
          : `${streak} ${streak === 1 ? "day" : "days"} in a row`;
      streakBadge.append(
        createFlameSvg(),
        document.createTextNode(atRisk ? `${streak}d · risk` : `${streak}d`)
      );

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "remove-btn";
      removeBtn.setAttribute("aria-label", `Remove "${habit.name}"`);
      removeBtn.title = "Remove habit";
      removeBtn.appendChild(createRemoveSvg());
      removeBtn.addEventListener("click", () => handleRemoveHabit(habit.id));

      mainRow.append(toggleBtn, streakBadge, removeBtn);
      li.appendChild(mainRow);

      if (!isFull || editingFallbackId === habit.id) {
        const subRow = document.createElement("div");
        subRow.className = "habit-sub";

        if (editingFallbackId === habit.id) {
          const editForm = document.createElement("form");
          editForm.className = "inline-fallback-form";

          const input = document.createElement("input");
          input.type = "text";
          input.maxLength = 60;
          input.className = "inline-fallback-input";
          input.value = habit.fallback || "";
          input.placeholder = "e.g., Read 2 pages";
          input.setAttribute("aria-label", `Edit Mini fallback for ${habit.name}`);

          const saveBtn = document.createElement("button");
          saveBtn.type = "submit";
          saveBtn.className = "inline-fallback-save";
          saveBtn.textContent = "Save";

          editForm.addEventListener("submit", (e) => {
            e.preventDefault();
            handleUpdateFallback(habit.id, input.value);
          });

          input.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
              editingFallbackId = null;
              renderHabits();
            }
          });

          editForm.append(input, saveBtn);
          subRow.appendChild(editForm);

          setTimeout(() => {
            input.focus();
            input.select();
          }, 0);
        } else {
          const fallbackLabel = habit.fallback || "Mini version";
          const miniBtn = document.createElement("button");
          miniBtn.type = "button";
          miniBtn.className = `mini-btn${isMini ? " is-active" : ""}`;
          miniBtn.disabled = !miniAllowed;

          miniBtn.appendChild(createBoltSvg(12));
          if (isMini) {
            miniBtn.appendChild(
              document.createTextNode(`Saved: ${fallbackLabel}`)
            );
            miniBtn.title =
              "Mini Save active (50% credit). Click to undo, or click the main circle to upgrade to Full.";
          } else if (!miniAllowed) {
            miniBtn.appendChild(document.createTextNode("Full win needed today"));
            miniBtn.title =
              "You already used 2 Mini Saves in a row—complete the full habit today to keep your streak!";
          } else {
            miniBtn.appendChild(document.createTextNode(`Mini: ${fallbackLabel}`));
            miniBtn.title = `Log easier fallback (50% progress, keeps streak alive${
              minisBefore === 1 ? " · last Mini before a Full Win is required" : ""
            })`;
          }

          miniBtn.addEventListener("click", () => handleMiniToggle(habit.id));

          const rightControls = document.createElement("div");
          rightControls.style.display = "inline-flex";
          rightControls.style.alignItems = "center";
          rightControls.style.gap = "6px";

          if (isMini) {
            const hint = document.createElement("span");
            hint.className = "mini-hint";
            hint.textContent = "50% · tap circle for full";
            rightControls.appendChild(hint);
          } else if (!miniAllowed) {
            const hint = document.createElement("span");
            hint.className = "mini-hint";
            hint.textContent = "2/2 minis used";
            rightControls.appendChild(hint);
          } else {
            const editBtn = document.createElement("button");
            editBtn.type = "button";
            editBtn.className = "edit-fallback-btn";
            editBtn.textContent = habit.fallback ? "Edit" : "+ Set fallback";
            editBtn.addEventListener("click", () => {
              editingFallbackId = habit.id;
              renderHabits();
            });
            rightControls.appendChild(editBtn);
          }

          subRow.append(miniBtn, rightControls);
        }

        li.appendChild(subRow);
      }

      habitListEl.appendChild(li);
    });

    if (highestStreak > 0) {
      bestStreakEl.hidden = false;
      bestStreakEl.textContent = `Top streak: ${highestStreak} ${
        highestStreak === 1 ? "day" : "days"
      }`;
    } else {
      bestStreakEl.hidden = true;
    }
  }

  function renderIdeas() {
    const existingNames = new Set(
      state.habits.map((h) => h.name.trim().toLowerCase())
    );
    ideasGroupsEl.innerHTML = "";

    HABIT_IDEAS.forEach((group) => {
      const wrap = document.createElement("div");

      const heading = document.createElement("p");
      heading.className = "ideas-group-title";
      heading.textContent = group.category;

      const chips = document.createElement("div");
      chips.className = "ideas-chips";

      group.items.forEach((idea) => {
        const added = existingNames.has(idea.name.toLowerCase());
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "idea-chip";
        chip.disabled = added;
        chip.title = `Mini fallback: ${idea.fallback}`;
        chip.textContent = added ? `✓ ${idea.name}` : `+ ${idea.name}`;
        chip.addEventListener("click", () => {
          addHabit(idea.name, idea.fallback);
        });
        chips.appendChild(chip);
      });

      wrap.append(heading, chips);
      ideasGroupsEl.appendChild(wrap);
    });
  }

  function formatShortDueDate(dateKey) {
    if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return "";
    if (dateKey === currentDayKey) return "Today";
    if (dateKey === shiftDateKey(currentDayKey, 1)) return "Tomorrow";
    if (dateKey < currentDayKey) {
      const d = dateKeyToDate(dateKey);
      return `Overdue · ${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
    }
    const d = dateKeyToDate(dateKey);
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  function sortTodos(todos) {
    return [...todos].sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      if (a.priority !== b.priority) return a.priority ? -1 : 1;
      return 0;
    });
  }

  function setActiveTab(tab) {
    activeTab = tab === "todos" ? "todos" : "habits";
    const isTodos = activeTab === "todos";
    navTabHabitsEl.classList.toggle("is-active", !isTodos);
    navTabHabitsEl.setAttribute("aria-selected", String(!isTodos));
    navTabTodosEl.classList.toggle("is-active", isTodos);
    navTabTodosEl.setAttribute("aria-selected", String(isTodos));
    panelHabitsEl.hidden = isTodos;
    panelTodosEl.hidden = !isTodos;
  }

  function renderTodos() {
    const todos = Array.isArray(state.todos) ? state.todos : [];
    const total = todos.length;
    const doneCount = todos.filter((t) => t.done).length;
    const openCount = total - doneCount;
    const pct = total === 0 ? 0 : Math.round((doneCount / total) * 100);
    const allDone = total > 0 && doneCount === total;

    // Update To-Do tab badge
    if (openCount > 0) {
      todoTabCountEl.hidden = false;
      todoTabCountEl.textContent = String(openCount);
    } else {
      todoTabCountEl.hidden = true;
    }

    // Progress bar
    todoProgressCountEl.textContent = `${doneCount} / ${total}`;
    todoProgressPctEl.textContent = `${pct}%`;
    todoProgressBadgeEl.classList.toggle("is-complete", allDone);
    todoProgressFillEl.style.width = `${pct}%`;
    todoProgressFillEl.classList.toggle("is-complete", allDone);
    todoProgressTrackEl.setAttribute("aria-valuenow", String(pct));

    if (total === 0) {
      todoProgressCaptionEl.textContent = "Add one-off tasks you want to get done.";
    } else if (allDone) {
      todoProgressCaptionEl.textContent = "All to-dos finished—nice work!";
    } else {
      todoProgressCaptionEl.textContent = `${openCount} ${
        openCount === 1 ? "task" : "tasks"
      } remaining.`;
    }
    todoProgressCaptionEl.classList.toggle("is-complete", allDone);

    todoClearDoneEl.hidden = doneCount === 0;

    // Filter pills
    todoFilterEls.forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.filter === todoFilter);
    });

    const filtered = sortTodos(
      todos.filter((t) => {
        if (todoFilter === "open") return !t.done;
        if (todoFilter === "done") return t.done;
        return true;
      })
    );

    todoListEl.innerHTML = "";
    const hasItems = filtered.length > 0;
    todoEmptyStateEl.hidden = hasItems;

    if (!hasItems) {
      if (total === 0) {
        todoEmptyTitleEl.textContent = "No to-dos yet";
        todoEmptySubEl.textContent =
          "Jot down quick errands, chores, or reminders above—they stay saved until you check them off.";
      } else if (todoFilter === "open") {
        todoEmptyTitleEl.textContent = "All caught up!";
        todoEmptySubEl.textContent = "Every task on your list is checked off.";
      } else {
        todoEmptyTitleEl.textContent = "Nothing completed yet";
        todoEmptySubEl.textContent = "Check off a task to see it listed here.";
      }
      return;
    }

    filtered.forEach((todo) => {
      const li = document.createElement("li");
      li.className = `habit-item${todo.done ? " is-done" : ""}${
        todo.priority ? " is-priority" : ""
      }`;
      li.dataset.id = todo.id;

      const mainRow = document.createElement("div");
      mainRow.className = "habit-main";

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "habit-toggle";
      toggleBtn.setAttribute("role", "checkbox");
      toggleBtn.setAttribute("aria-checked", String(Boolean(todo.done)));

      const checkCircle = document.createElement("span");
      checkCircle.className = "check-circle";
      checkCircle.appendChild(createCheckSvg(12));

      const titleSpan = document.createElement("span");
      titleSpan.className = "habit-name";
      titleSpan.textContent = todo.title;

      toggleBtn.append(checkCircle, titleSpan);
      toggleBtn.addEventListener("click", () => handleToggleTodo(todo.id));

      const meta = document.createElement("div");
      meta.className = "todo-item-meta";

      if (todo.dueDate) {
        const duePill = document.createElement("span");
        const isOverdue = !todo.done && todo.dueDate < currentDayKey;
        const isDueToday = !todo.done && todo.dueDate === currentDayKey;
        duePill.className = `due-pill${isOverdue ? " is-overdue" : ""}${
          isDueToday ? " is-today" : ""
        }`;
        duePill.textContent = formatShortDueDate(todo.dueDate);
        meta.appendChild(duePill);
      }

      const starBtn = document.createElement("button");
      starBtn.type = "button";
      starBtn.className = `star-btn${todo.priority ? " is-starred" : ""}`;
      starBtn.setAttribute(
        "aria-label",
        todo.priority ? "Remove important star" : "Mark as important"
      );
      starBtn.title = todo.priority ? "Important (click to unstar)" : "Mark important";
      starBtn.textContent = "★";
      starBtn.addEventListener("click", () => handleToggleTodoPriority(todo.id));
      meta.appendChild(starBtn);

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "remove-btn";
      removeBtn.setAttribute("aria-label", `Remove "${todo.title}"`);
      removeBtn.title = "Remove to-do";
      removeBtn.appendChild(createRemoveSvg());
      removeBtn.addEventListener("click", () => handleRemoveTodo(todo.id));
      meta.appendChild(removeBtn);

      mainRow.append(toggleBtn, meta);
      li.appendChild(mainRow);
      todoListEl.appendChild(li);
    });
  }

  function renderAll() {
    renderHeader();
    renderProgressAndEvening();
    renderHistoryDots();
    renderHabits();
    renderIdeas();
    renderTodos();
  }

  // --- Actions (Talk to Backend SQLite API when active, fallback to localStorage) ---

  async function addHabit(rawName, rawFallback = "") {
    const name = rawName.trim();
    if (!name) return false;

    const duplicate = state.habits.some(
      (h) => h.name.trim().toLowerCase() === name.toLowerCase()
    );
    if (duplicate) {
      showToast(`"${name}" is already on your list.`, false);
      return false;
    }

    const fallback =
      typeof rawFallback === "string" && rawFallback.trim()
        ? rawFallback.trim()
        : KNOWN_FALLBACKS.get(name.toLowerCase()) || "";

    if (useBackend) {
      try {
        const { habit } = await apiRequest("/api/habits", {
          method: "POST",
          body: JSON.stringify({
            name,
            fallback,
            createdAt: currentDayKey,
          }),
        });
        state.habits.push(normalizeHabitRecord(habit, currentDayKey));
        saveLocalCache(true);
        renderAll();
        return true;
      } catch (err) {
        showToast(err.message || "Could not save habit.", false);
        return false;
      }
    }

    state.habits.push(createHabit(name, currentDayKey, fallback));
    saveLocalCache(true);
    renderAll();
    return true;
  }

  async function applyLogStatus(id, targetStatus) {
    checkForNewDay();
    const targetDayKey = selectedDayKey;

    if (useBackend) {
      try {
        const { habit } = await apiRequest(
          `/api/habits/${encodeURIComponent(id)}/logs/${targetDayKey}`,
          {
            method: "PUT",
            body: JSON.stringify({ status: targetStatus }),
          }
        );
        state.habits = state.habits.map((h) =>
          h.id === id ? normalizeHabitRecord(habit, currentDayKey) : h
        );
        saveLocalCache(true);
        renderProgressAndEvening();
        renderHistoryDots();
        renderHabits();
        return;
      } catch (err) {
        showToast(err.message || "Could not update habit.", false);
        return;
      }
    }

    let wasBlocked = false;
    state.habits = state.habits.map((habit) => {
      if (habit.id !== id) return habit;
      const result = setHabitStatusForDate(habit, targetDayKey, targetStatus);
      if (result.blocked) {
        wasBlocked = true;
        return habit;
      }
      return result.habit;
    });

    if (wasBlocked) {
      showToast(
        "2 Mini Saves used in a row—complete the full habit today to keep your streak!",
        false
      );
      return;
    }

    saveLocalCache(true);
    renderProgressAndEvening();
    renderHistoryDots();
    renderHabits();
  }

  function handleFullToggle(id) {
    applyLogStatus(id, "full");
  }

  function handleMiniToggle(id) {
    applyLogStatus(id, "mini");
  }

  async function handleUpdateFallback(id, rawFallback) {
    const cleanFallback = rawFallback.trim();

    if (useBackend) {
      try {
        const { habit } = await apiRequest(
          `/api/habits/${encodeURIComponent(id)}`,
          {
            method: "PATCH",
            body: JSON.stringify({ fallback: cleanFallback }),
          }
        );
        state.habits = state.habits.map((h) =>
          h.id === id ? normalizeHabitRecord(habit, currentDayKey) : h
        );
        editingFallbackId = null;
        saveLocalCache(true);
        renderHabits();
        return;
      } catch (err) {
        showToast(err.message || "Could not update fallback.", false);
        return;
      }
    }

    state.habits = state.habits.map((habit) =>
      habit.id === id ? { ...habit, fallback: cleanFallback } : habit
    );
    editingFallbackId = null;
    saveLocalCache(true);
    renderHabits();
  }

  async function handleRemoveHabit(id) {
    const index = state.habits.findIndex((h) => h.id === id);
    if (index === -1) return;

    const removed = state.habits[index];

    if (useBackend) {
      try {
        await apiRequest(`/api/habits/${encodeURIComponent(id)}`, {
          method: "DELETE",
        });
      } catch (err) {
        showToast(err.message || "Could not remove habit.", false);
        return;
      }
    }

    state.habits.splice(index, 1);
    if (editingFallbackId === id) editingFallbackId = null;
    lastDeletedTodo = null;
    lastDeleted = { habit: removed, index };
    saveLocalCache(true);
    renderAll();
    showToast(`Removed "${removed.name}"`, true);
  }

  // --- To-Do Actions ---

  async function addTodo(rawTitle, priority = false, dueDate = "") {
    const title = rawTitle.trim();
    if (!title) return false;

    if (useBackend) {
      try {
        const { todo } = await apiRequest("/api/todos", {
          method: "POST",
          body: JSON.stringify({
            title,
            priority: Boolean(priority),
            dueDate: dueDate || "",
            createdAt: currentDayKey,
          }),
        });
        state.todos.unshift(todo);
        saveLocalCache(true);
        renderTodos();
        return true;
      } catch (err) {
        showToast(err.message || "Could not add to-do.", false);
        return false;
      }
    }

    const id =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `todo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    state.todos.unshift({
      id,
      title,
      done: false,
      priority: Boolean(priority),
      dueDate: dueDate || "",
      createdAt: currentDayKey,
    });
    saveLocalCache(true);
    renderTodos();
    return true;
  }

  async function handleToggleTodo(id) {
    const existing = state.todos.find((t) => t.id === id);
    if (!existing) return;
    const nextDone = !existing.done;

    if (useBackend) {
      try {
        const { todo } = await apiRequest(`/api/todos/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify({ done: nextDone }),
        });
        state.todos = state.todos.map((t) => (t.id === id ? todo : t));
        saveLocalCache(true);
        renderTodos();
        return;
      } catch (err) {
        showToast(err.message || "Could not update to-do.", false);
        return;
      }
    }

    state.todos = state.todos.map((t) =>
      t.id === id ? { ...t, done: nextDone } : t
    );
    saveLocalCache(true);
    renderTodos();
  }

  async function handleToggleTodoPriority(id) {
    const existing = state.todos.find((t) => t.id === id);
    if (!existing) return;
    const nextPriority = !existing.priority;

    if (useBackend) {
      try {
        const { todo } = await apiRequest(`/api/todos/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify({ priority: nextPriority }),
        });
        state.todos = state.todos.map((t) => (t.id === id ? todo : t));
        saveLocalCache(true);
        renderTodos();
        return;
      } catch (err) {
        showToast(err.message || "Could not update to-do.", false);
        return;
      }
    }

    state.todos = state.todos.map((t) =>
      t.id === id ? { ...t, priority: nextPriority } : t
    );
    saveLocalCache(true);
    renderTodos();
  }

  async function handleRemoveTodo(id) {
    const index = state.todos.findIndex((t) => t.id === id);
    if (index === -1) return;
    const removed = state.todos[index];

    if (useBackend) {
      try {
        await apiRequest(`/api/todos/${encodeURIComponent(id)}`, {
          method: "DELETE",
        });
      } catch (err) {
        showToast(err.message || "Could not remove to-do.", false);
        return;
      }
    }

    state.todos.splice(index, 1);
    lastDeleted = null;
    lastDeletedTodo = { todo: removed, index };
    saveLocalCache(true);
    renderTodos();
    showToast(`Removed "${removed.title}"`, true);
  }

  async function handleClearDoneTodos() {
    if (useBackend) {
      try {
        await apiRequest("/api/todos/completed", { method: "DELETE" });
      } catch (err) {
        showToast(err.message || "Could not clear completed to-dos.", false);
        return;
      }
    }

    state.todos = state.todos.filter((t) => !t.done);
    saveLocalCache(true);
    renderTodos();
    showToast("Cleared completed to-dos.", false);
  }

  async function handleUndoDelete() {
    if (lastDeletedTodo) {
      const { todo, index } = lastDeletedTodo;
      if (useBackend) {
        try {
          const { todo: restored } = await apiRequest("/api/todos/restore", {
            method: "POST",
            body: JSON.stringify({ todo }),
          });
          const insertAt = Math.min(index, state.todos.length);
          state.todos.splice(insertAt, 0, restored);
        } catch (err) {
          showToast(err.message || "Could not restore to-do.", false);
          return;
        }
      } else {
        const insertAt = Math.min(index, state.todos.length);
        state.todos.splice(insertAt, 0, todo);
      }
      lastDeletedTodo = null;
      toastEl.hidden = true;
      clearTimeout(toastTimer);
      saveLocalCache(true);
      renderTodos();
      return;
    }

    if (!lastDeleted) return;
    const { habit, index } = lastDeleted;

    if (useBackend) {
      try {
        const { habit: restored } = await apiRequest("/api/habits/restore", {
          method: "POST",
          body: JSON.stringify({ habit }),
        });
        const insertAt = Math.min(index, state.habits.length);
        state.habits.splice(
          insertAt,
          0,
          normalizeHabitRecord(restored, currentDayKey)
        );
      } catch (err) {
        showToast(err.message || "Could not restore habit.", false);
        return;
      }
    } else {
      const insertAt = Math.min(index, state.habits.length);
      state.habits.splice(insertAt, 0, habit);
    }

    lastDeleted = null;
    toastEl.hidden = true;
    clearTimeout(toastTimer);
    saveLocalCache(true);
    renderAll();
  }

  // --- Automatic Daily Reset & Live Clock ---

  function checkForNewDay() {
    const latestDayKey = getLocalDateKey();
    if (latestDayKey !== currentDayKey) {
      const wasOnToday = selectedDayKey === currentDayKey;
      currentDayKey = latestDayKey;
      if (wasOnToday) {
        selectedDayKey = latestDayKey;
      }
      saveLocalCache(false);
      renderAll();
      showToast("New day started—yesterday's checkmarks cleared!", false);
      return true;
    }
    return false;
  }

  function tickClock() {
    if (!checkForNewDay()) {
      renderHeader();
      renderProgressAndEvening();
      renderHabits();
    }
  }

  function setAuthMode(mode) {
    authMode = mode === "signup" ? "signup" : "login";
    const isSignup = authMode === "signup";
    tabLoginEl.classList.toggle("is-active", !isSignup);
    tabLoginEl.setAttribute("aria-selected", String(!isSignup));
    tabSignupEl.classList.toggle("is-active", isSignup);
    tabSignupEl.setAttribute("aria-selected", String(isSignup));
    authNameFieldEl.hidden = !isSignup;
    authNameInputEl.required = isSignup;
    authPinInputEl.setAttribute(
      "autocomplete",
      isSignup ? "new-password" : "current-password"
    );
    authSubmitBtnEl.textContent = isSignup ? "Create My Profile" : "Sign In";
    clearAuthError();
  }

  function showAuthError(message) {
    authErrorEl.textContent = message;
    authErrorEl.hidden = false;
  }

  function clearAuthError() {
    authErrorEl.textContent = "";
    authErrorEl.hidden = true;
  }

  async function handleAuthSubmit(event) {
    event.preventDefault();
    clearAuthError();

    const phone = authPhoneInputEl.value.trim();
    const pin = authPinInputEl.value.trim();
    const name = authNameInputEl.value.trim();

    if (authMode === "signup" && !name) {
      showAuthError("Please enter your name.");
      return;
    }
    if (!/^\d{4}$/.test(pin)) {
      showAuthError("PIN must be exactly 4 numbers (e.g., 1234).");
      return;
    }

    authSubmitBtnEl.disabled = true;
    try {
      const endpoint =
        authMode === "signup" ? "/api/auth/signup" : "/api/auth/login";
      const payload =
        authMode === "signup"
          ? { name, phone, pin, todayKey: currentDayKey }
          : { phone, pin };

      const { user } = await apiRequest(endpoint, {
        method: "POST",
        body: JSON.stringify(payload),
      });

      currentUser = user;
      authPinInputEl.value = "";
      await loadAuthenticatedHabits();
      showToast(
        authMode === "signup"
          ? `Welcome, ${user.name}! Your private profile is ready.`
          : `Welcome back, ${user.name}!`,
        false
      );
    } catch (err) {
      showAuthError(err.message || "Could not sign in. Please try again.");
    } finally {
      authSubmitBtnEl.disabled = false;
    }
  }

  async function handleLogout() {
    try {
      await apiRequest("/api/auth/logout", { method: "POST" });
    } catch {
      // Clear local UI state even if request fails
    }
    authPinInputEl.value = "";
    showAuthScreen("login");
    showToast("Logged out safely.", false);
  }

  // --- Event Listeners ---

  tabLoginEl.addEventListener("click", () => setAuthMode("login"));
  tabSignupEl.addEventListener("click", () => setAuthMode("signup"));
  authFormEl.addEventListener("submit", handleAuthSubmit);
  authPinInputEl.addEventListener("input", () => {
    authPinInputEl.value = authPinInputEl.value.replace(/\D/g, "").slice(0, 4);
  });
  logoutBtnEl.addEventListener("click", handleLogout);

  navTabHabitsEl.addEventListener("click", () => setActiveTab("habits"));
  navTabTodosEl.addEventListener("click", () => setActiveTab("todos"));

  todoPriorityToggleEl.addEventListener("click", () => {
    newTodoPriority = !newTodoPriority;
    todoPriorityToggleEl.classList.toggle("is-active", newTodoPriority);
    todoPriorityToggleEl.setAttribute("aria-pressed", String(newTodoPriority));
  });

  todoFormEl.addEventListener("submit", async (event) => {
    event.preventDefault();
    const ok = await addTodo(
      todoInputEl.value,
      newTodoPriority,
      todoDueInputEl.value
    );
    if (ok) {
      todoInputEl.value = "";
      todoDueInputEl.value = "";
      newTodoPriority = false;
      todoPriorityToggleEl.classList.remove("is-active");
      todoPriorityToggleEl.setAttribute("aria-pressed", "false");
      todoInputEl.focus();
    }
  });

  todoFilterEls.forEach((btn) => {
    btn.addEventListener("click", () => {
      todoFilter = btn.dataset.filter || "all";
      renderTodos();
    });
  });

  todoClearDoneEl.addEventListener("click", handleClearDoneTodos);

  addFormEl.addEventListener("submit", async (event) => {
    event.preventDefault();
    const ok = await addHabit(habitInputEl.value, fallbackInputEl.value);
    if (ok) {
      habitInputEl.value = "";
      fallbackInputEl.value = "";
      habitInputEl.focus();
    }
  });

  ideasToggleEl.addEventListener("click", () => {
    const isExpanded = ideasToggleEl.getAttribute("aria-expanded") === "true";
    ideasToggleEl.setAttribute("aria-expanded", String(!isExpanded));
    ideasDrawerEl.hidden = isExpanded;
  });

  toastUndoEl.addEventListener("click", handleUndoDelete);

  backTodayBtnEl.addEventListener("click", () => {
    selectedDayKey = currentDayKey;
    renderHeader();
    renderProgressAndEvening();
    renderHistoryDots();
    renderHabits();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !appCardEl.hidden) {
      tickClock();
    }
  });

  setInterval(() => {
    if (!appCardEl.hidden) {
      tickClock();
    }
  }, 30 * 1000);

  // Boot app (checks session cookie first; shows Sign In card if signed out)
  initApp();
})();
