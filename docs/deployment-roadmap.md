# Mobile & Cloud Deployment Roadmap (Phase 4)

Right now the app runs on your Mac (`http://localhost:8095`) and saves to a local SQLite file (`data/habits.db`). Here are the three paths to open and sync it on your phone or any other device when you're ready.

---

## Quick Test on Your Phone Today (Same Wi-Fi Only)

Because `server.js` listens on `0.0.0.0:8095`:
1. Keep `npm start` running on your Mac.
2. Find your Mac's local Wi-Fi IP address (System Settings → Wi-Fi → Details → IP Address, e.g. `192.168.1.15`).
3. Open `http://192.168.1.15:8095` on your phone (connected to the same Wi-Fi).
4. Both your Mac and your phone will read/write the **exact same SQLite database**!

*(This only works while your Mac is awake on the same Wi-Fi.)*

---

## Path A: GitHub Pages (Easiest Public URL, Browser-Local Data)

- **Best for:** Trying out a free public URL quickly.
- **Limitation:** GitHub Pages only hosts static frontend files (`index.html`, `styles.css`, `app.js`)—it cannot run `server.js` or SQLite. The app automatically falls back to `localStorage`, so each device has its own separate habit list.
- **How:** On GitHub → Repo **Settings** → **Pages** → Source: `main` branch, `/ (root)` → **Save**.

---

## Path B: Deploy Node.js on Render (Live Now!)

- **Live URL:** https://random-code-learning.onrender.com/
- **How deploys work:** Connected to `sinhalatika44/random-code-learning` (`main` branch). Every `git push` to `main` triggers **Render Auto-Deploy** automatically, and `.node-version` (`22.11.0`) ensures Render runs Node 22.
- **Important Free-Tier Note:** Render's Free Web Service disk is ephemeral—`data/habits.db` resets when the free server sleeps or redeploys.
- **Recommended next steps to make data permanent & private:**
  1. Connect a free hosted **PostgreSQL** database (Supabase, Neon, or Render Postgres) via a `DATABASE_URL` environment variable so habit history survives sleeps and redeploys.
  2. Add a lightweight login or passcode so only you can view and edit your habits online.
  3. Bookmark the HTTPS URL on your laptop and tap **Add to Home Screen** on your phone.

---

## Path C: Frontend on GitHub Pages + Cloud Database (Supabase)

- **Best for:** $0 hosting forever with real-time sync and built-in sign-in.
- **How it works:**
  1. Keep the frontend free on **GitHub Pages**.
  2. Create a free **Supabase** project (gives you a cloud Postgres database with the exact same `habits` and `habit_logs` tables + email/Google login).
  3. Swap the `apiRequest()` calls in `app.js` to talk to Supabase instead of `localhost:8095`.
