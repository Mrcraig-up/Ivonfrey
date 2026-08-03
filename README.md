# IVONFREY — Stock & Till System (Real Backend Edition)

A real Node.js server backed by a **Postgres database** — actual persistent storage, not
browser storage, and free to run permanently (see the Neon setup below). One server serves
both the API and the web app.

## Run it locally (takes 2 minutes)

You need a Postgres database to point it at. Easiest: create a free one at
[neon.tech](https://neon.tech) (takes 2 minutes, see "Getting a permanent public link" below) —
or use a local Postgres if you have one installed.

```
cd backend
npm install
DATABASE_URL="postgres://user:pass@host/dbname" npm start
```

Then open **http://localhost:3000** in your browser. Frontend and backend are served from the
same process, on the same port — nothing else to configure.

The database seeds itself on first run with:
- Single branch: **Mutoko (Head Office)** — add or remove branches yourself as Administrator
  (a branch can only be removed once it has no employees assigned and no stock on hand)
- Administrator login → Work ID `ADM-001`, Name `System Administrator`
- Manager login → Work ID `IVF-001`, Name `Craig Munashe`
- Cashier logins → `IVF-002` / Rutendo Chikara, `IVF-003` / Blessing Ndlovu
- A starter product catalogue across Chemicals, Fertilisers, Water Pumps, Pipes & Fittings, etc.
  — **all stock quantities start at zero**. Add real counts through Inventory → Add/Remove Stock
  (submitted by one employee, confirmed by another) once you're ready to load real numbers.

To reset to a fresh seeded database, just point `DATABASE_URL` at a brand-new empty database.

## Works online, offline, and on mobile and desktop

The app is an installable Progressive Web App — same single web app on a phone, tablet, or
desktop browser, responsive at every size.

- **Install on a phone, tablet, or desktop**: open the site, then "Add to Home Screen" (mobile)
  or use the install icon in the browser's address bar (desktop Chrome/Edge). It opens as its
  own app window, no browser chrome.
- **Offline**: once opened at least once while online, the app shell and the last data synced
  for your branch are cached on the device. If the connection drops:
  - **Sales still work.** The till checks stock against the last-synced numbers, deducts locally,
    and shows a provisional receipt number (e.g. `OFFLINE-A1B2C3`). It queues automatically and
    syncs to the server — getting its real sequential `IVF-000123` number — the moment the
    connection returns.
  - **Stock entries (add/confirm/reject) work the same way** — queued and synced automatically.
  - A banner at the top of the screen shows when you're offline or when queued items are syncing.
  - Adding employees, branches, or new products still needs a connection (these are occasional
    admin tasks, not day-to-day till operations).
  - Retried/queued actions are safe to resync even if the app retries them more than once — the
    server recognizes each one by a unique reference and won't double-count stock or duplicate a sale.

## Getting a permanent public link, for free (works from any phone, anywhere)

**Why Postgres instead of a local database file:** most free hosts (Render included) only give
you a persistent disk on a *paid* plan — free web services have no persistent storage at all,
so a local database file would get wiped constantly. Splitting the database out to a free
*hosted* Postgres (Neon) sidesteps that entirely — the app server can be fully free and stateless,
because the actual data lives somewhere that stays free and persistent on its own.

### Step 1 — Create a free Postgres database on Neon

1. Go to [neon.tech](https://neon.tech) → sign up (no credit card needed).
2. Create a new project (any name, e.g. "ivonfrey").
3. On the project dashboard, copy the **connection string** — looks like
   `postgres://user:password@ep-something.neon.tech/dbname?sslmode=require`.
   Keep this safe, you'll need it in Step 2.

### Step 2 — Deploy the backend to Render (free web service, no disk needed)

1. Push this folder to a GitHub repo:
   ```
   git init
   git add .
   git commit -m "Ivonfrey stock and till system"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```
2. On [render.com](https://render.com) → **New → Web Service** → connect your repo.
3. Set:
   - **Root Directory**: `backend`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Instance Type**: Free
4. Under **Environment Variables**, add:
   - `DATABASE_URL` = the Neon connection string from Step 1
5. Click **Create Web Service**. First deploy takes a couple of minutes.
6. You'll get a URL like `https://ivonfrey.onrender.com` — open it, log in with `ADM-001` /
   `System Administrator` to confirm it's alive and connected to your database.

This combination — Render free web service + Neon free Postgres — costs nothing and doesn't
expire, because neither piece depends on the other for persistence.

**One thing worth knowing**: free Render web services sleep after 15 minutes of no traffic and
take ~30-60 seconds to wake up on the next request. Fine for testing and even fine for a small
shop's daily use if the delay is acceptable first thing each day — if you want it always instant,
upgrade just that one Render service to Starter (~$7/month) later; your data and setup don't change.

### Step 3 (optional) — Host the frontend separately on Netlify

Only do this if you specifically want the app on a Netlify domain instead of the Render one from
Step 2 — otherwise Step 2 alone already gives you a complete, working public link and you can skip this.

1. Open `frontend/config.js` and set:
   ```js
   window.IVONFREY_API_BASE = "https://ivonfrey.onrender.com";
   ```
   (your actual Render URL from Step 2)
2. Commit and push that change.
3. On [netlify.com](https://netlify.com) → **Add new site → Import an existing project** → pick
   the same repo. Netlify reads `netlify.toml` automatically (publishes just `frontend/`, no
   build command needed). Deploy.
4. You'll get a URL like `https://ivonfrey.netlify.app` that talks to your Render backend.

### Testing on your local network in the meantime

No deployment needed: run `npm start` with a `DATABASE_URL` set, find your computer's local IP
(e.g. `192.168.1.20`), and open `http://192.168.1.20:3000` on a phone connected to the same WiFi.

## What's real here

- **Database**: Postgres — a real relational database with tables for branches, employees,
  products, stock, sales, stock requests, and the audit log. Works with any Postgres, including
  free-forever hosted ones like Neon.
- **API**: a full REST API (`/api/...`) — see `backend/server.js` for every endpoint. The
  frontend never keeps its own copy of the truth; it always reads from and writes through the API.
- **Accountability logic lives on the server**, not just in the browser:
  - A stock entry can't be confirmed by the same employee who submitted it (checked server-side).
  - Managers can only add employees to their own branch (checked server-side).
  - Only an Administrator can create or remove a branch, or create another Administrator (checked server-side).
  - A branch can't be removed while it still has employees assigned or stock on hand.
  - Every action writes an audit row with a server timestamp.
- **Receipt numbers** come from a counter row in the database, incremented atomically per sale
  — so numbering stays sequential and gap-free even with multiple tills running at once.

## Folder structure

```
backend/
  server.js       — Express API + Postgres schema, seeding, and all business logic
  package.json
frontend/
  index.html      — the web app (POS, inventory, employees, branches, audit log)
  config.js       — set this if hosting frontend and backend on different domains (e.g. Netlify + Render)
  manifest.json   — PWA manifest (installable on mobile/desktop)
  sw.js           — service worker (offline app-shell caching)
  icons/          — app icons
netlify.toml      — only needed if hosting the frontend separately on Netlify (Step 3)
```
