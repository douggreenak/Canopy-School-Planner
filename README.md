# Canopy — School Planner

> **Built 100% with [Claude Code](https://claude.ai/code)** — every line of code, every feature, every architectural decision.

A personal school planning web app for high school students. Track your classes, schedule, grades, exams, homework, and tasks in one place — with live PowerSchool sync, smart grade analytics, and a workload heatmap.

Live at **[canopy.apexengineeringak.com](https://canopy.apexengineeringak.com)**

---

## Screenshots

### Sign in
Username/password accounts with server-side sessions; new accounts are walked through a short setup wizard.

![Login](docs/screenshots/login.png)

### Dashboard
Day, Week, Year, and Heatmap views of your schedule — with at-a-glance stats for today's classes, homework, and exams.

![Dashboard](docs/screenshots/dashboard.png)

### Grades
Overall GPA, per-class grade bars, category breakdown, missing-work triage, and velocity alerts — all synced live from PowerSchool.

![Grades](docs/screenshots/grades.png)

### Grade Detail + Final Exam Calculator
Drill into any class to see every assignment and category breakdown. The **Final Calc** button shows exactly what score you need on the final exam to reach each letter grade.

![Grade Detail](docs/screenshots/grades-detail.png)
![Final Exam Calculator](docs/screenshots/final-calc.png)

### Exams
Upcoming and past exams with countdowns and grade-stakes framing.

![Exams](docs/screenshots/exams.png)

### Tasks
Unified homework + task list with quick-add, overdue highlighting, and cross-class deadline rebalancing suggestions.

![Tasks](docs/screenshots/tasks.png)

### Schedule
Day / Week / Year calendar that treats school as in session every day, with school breaks marked as exceptions, plus bell schedule support and early-dismissal overrides.

![Schedule](docs/screenshots/schedule.png)

### Sync Log
Reverse-chronological feed of every grade change and new assignment detected at sync time.

![Sync Log](docs/screenshots/sync-log.png)

### Transcript
Cumulative unweighted GPA across all synced semesters with per-class breakdown.

![Transcript](docs/screenshots/transcript.png)

### Settings
Theme, accent color, school info, school breaks, and PowerSchool credentials — everything in one place.

![Settings](docs/screenshots/settings.png)

### Outage screen
Shown when the database can't be reached. It re-checks every 15 seconds and returns to the app automatically once the connection is back.

![Outage screen](docs/screenshots/outage.png)

---

## Features

### Core Planner
- **Dashboard** — Day/Week/Year calendar views + Heatmap tab; stat chips for today's classes, homework, and exams
- **Classes** — manage classes with colors, meeting days, period times, and teacher/room info; drag to reorder, click a card for a quick view of when it next meets and its open/done items, edit from there
- **Schedule** — full calendar that treats school as in session every day, with breaks (summer, winter, etc.) marked as exceptions, plus bell-schedule support and early-dismissal overrides; the calendar/ICS feed always reflects the latest schedule and disruptions, regenerated fresh on every request
- **Offline view** — once you have opened Canopy, it still shows today's classes and your open to-dos without a connection (the copy stays on the device until you sign out)
- **Notifications** — opt-in browser push, per device: new or changed grades and newly missing work after a sync, and a late-afternoon reminder of what is due tomorrow (see [Notifications](#notifications))
- **Search** — find any class, assignment, task or exam from anywhere: the sidebar, `/`, or Ctrl/⌘+K
- **Attendance** — absences and tardies per class, as PowerSchool counts them
- **Calendar feed** — subscribe from Apple or Google Calendar (Settings → Calendar)
- **Disruptions** — early out, late start, no school, assembly, 1-6, different-day swap, and **Custom**: a drag-and-drop day builder (start from a normal weekday, 1-6 or early out; drag blocks to move, drag edges to resize, cancel what doesn't meet). In Lathrop Mode an early out is always the official 1-6 Early Out Bell Schedule — no time to pick. One-click **break presets** (summer, Thanksgiving, winter, spring) pre-fill the dates
- **Exams** — upcoming exam list with countdown and grade-impact preview
- **Tasks** — unified to-do combining PowerSchool homework + custom tasks; filterable, quick-add, bulk clear; “due next class” skips no-school days, breaks and cancelled periods
- **Multiple schools** — secondary to the single-school default: a user who takes classes at more than one school (each with its own PowerSchool login) can add the extra ones from Settings → Other Schools without changing anything about the single-school experience

### Grade Analytics
- **PowerSchool sync** — headless Chromium scrapes your portal and imports classes, assignments, and grades automatically
- **Category-weight transparency** — shows per-category grade (Tests, Homework, etc.) with most-impactful-assignment callout
- **Grade velocity alerts** — chips on grade cards show week-over-week change (↑2.1% / ↓0.8%)
- **Target grades** — set a goal per class; a warning shows while the grade is below it, with the score your next assignment in each category needs to reach (or keep) it
- **Missing-work triage** — cross-class panel ranked by grade impact ("Lab Report 3 — could cost up to 5.2%")
- **What-if calculator** — pick a category and hypothetical score; see projected grade live
- **Final Exam Calculator** — enter final exam weight; instantly see what score you need for A, B, C, D, with a letter-grade bar and (when you have at least 4 graded quizzes/tests) a bell curve of how likely each letter is. Probabilities are based only on your quiz and test scores; with too little data none is shown
- **Points-accurate grade model** — categories pool points earned ÷ points possible (like PowerSchool), exempt items are ignored, and projections are anchored on the official grade
- **Grade Sandbox** — per-class toggle to type pretend scores on any assignment and see what your grade could have been. Autosaves, can be reloaded next time, has Reset changes, and never touches real grades
- **Backup & Restore** — Settings exports the whole account as unencrypted JSON (no passwords) and imports one, erasing and replacing the account's data. Both ask for your password; import asks for the PowerSchool password if sync was on
- **Exam stakes framing** — "Worth 20% — below 75% drops you to a B−" shown on exam cards when weights are set

### Long-term Tracking
- **Workload heatmap** — 14-day forward heatmap colored by due-item density; counts only the tasks and homework you created yourself, never PowerSchool-synced assignments, so a busy school isn't mistaken for a busy you
- **Rebalancing suggestions** — inline captions flag tasks that cluster with other deadlines (same user-created-only rule as the heatmap)
- **PowerSchool change log** — reverse-chron feed of every grade change and new assignment detected at sync time
- **Cross-semester GPA** — cumulative unweighted GPA estimate from all synced semesters
- **Past school years** — when PowerSchool moves to a new year, last year's classes are archived (name, teacher, final grade, AP flag) before they're removed, and the Transcript groups grades by school year (e.g. 2025-26)

### Platform & Auth
- **Multi-user auth** — username/password accounts with server-side sessions, a list of signed-in devices and sign-out for each
- **Admin dashboard** — aggregate user/content stats with zero private data exposed
- **Dark / light / system theme** — plus 15 accent color choices
- **Vercel + MySQL** — zero-ops deployment
- **Apple companion apps** — native iOS/macOS app and an Apple Watch app that use the same account and API ([Canopy-Apple-Device-Client](https://github.com/douggreenak/Canopy-Apple-Device-Client)); the apps make no sounds

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 16 (App Router) |
| UI | Material UI (MUI) v9 + Emotion |
| Language | TypeScript / React 19 |
| Runtime | Node.js 22.17 or newer |
| Database | MySQL 8.0+ (or MariaDB) |
| Date handling | dayjs |
| Scraping | Puppeteer Core + @sparticuz/chromium |
| Push notifications | web-push (VAPID) |
| Deployment | Vercel |

---

## Getting Started

### 1. Clone and install

```bash
git clone <repo-url>
cd school-planner
npm install
```

### 2. Environment variables

Create `.env.local`:

```env
# MySQL Database
DATABASE_URL=mysql://...

# Admin account (change before deploying)
ADMIN_USERNAME=admin
ADMIN_PASSWORD=changeme

# Recommended: a dedicated secret for encrypting stored PowerSchool
# passwords at rest. If unset, the app derives this key from DATABASE_URL
# instead — functional, but means rotating your database URL silently
# breaks decryption of every stored PowerSchool password. See
# docs/SECURITY_AUDIT.md for the full writeup.
CREDENTIAL_KEY=some-long-random-secret

# Required for scheduled sync and due-date reminders: authenticates Vercel
# Cron's calls to /api/powerschool/cron and /api/notifications/cron. If unset,
# both reject every request (they fail closed).
CRON_SECRET=some-other-long-random-secret

# Recommended for any hosted database: require TLS with certificate
# verification on the MySQL connection.
DATABASE_SSL=true

# Optional: a contact URL or mailto: sent to browser push services.
# Defaults to this project's GitHub page.
PUSH_SUBJECT=https://your-site.example
```

The database schema is created automatically on first run — no migrations to run manually.

### 3. Run locally

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Create an account on first visit; the setup wizard will guide you through school info and PowerSchool credentials.

### 4. Configure your school

In **Settings**:
- Set school name and timezone — school is treated as in session every day by default, so add breaks (summer, winter, etc.) as "No School" disruptions on the Schedule page to mark exceptions
- Enter PowerSchool URL + credentials for sync
- Enable **Lathrop Mode** to auto-apply the Lathrop HS bell schedule after each sync. In Lathrop Mode every Early Out uses the official Lathrop early-out schedule (P1 7:30–8:10, P2 8:15–8:55, P3 9:00–9:40, Break 9:40–9:50, P4 9:50–10:30, P5 10:35–11:15, P6 11:20–12:00, Lunch 12:00–12:30, buses 12:37); it is fixed and not editable

---

## PowerSchool Sync

The **Sync Now** button (or the one in each class's detail page) launches a headless Chromium session that logs into your PowerSchool portal and imports:

- Class list (name, teacher, room, period)
- All assignments with scores
- Per-category grade breakdowns (when available)

Sync history is recorded in a change log — every score change and new assignment is timestamped and browsable from **Grades → Sync Log**.

### Scheduled Sync

Scheduled Sync is **opt-out**: it turns on automatically the first time you save a PowerSchool login (toggle it off in Settings, or in the reminder dialog shown before a manual "Sync Now", if you'd rather sync manually — turning it off asks for confirmation since it's the one direction that changes default behavior). Vercel Cron, configured in `vercel.json`, calls the sync daily at **12:00, 13:00 and 14:00 UTC**. Each run works through the accounts with scheduled sync enabled, skipping any synced in the last four hours, so later runs pick up whoever earlier ones ran out of time for. Accounts do not choose separate run times; existing saved hour values are ignored. Syncs run one at a time (sharing a single launched Chromium instance across the batch) to limit browser memory use.

For the current Alaska-based deployment, 12:00 UTC is about **4:00 AM Alaska time during daylight time** and **3:00 AM during standard time**. On Vercel Hobby, delivery can occur at any point in the configured UTC hour, so the local run may be up to 59 minutes later.

After deploying, the Production Cron Jobs page should show three `/api/powerschool/cron` jobs, with schedules `0 12 * * *`, `0 13 * * *` and `0 14 * * *`, and 24 `/api/notifications/cron` jobs, one for each hour. Invocation success alone does not guarantee a sync started; check the function log for the auto-sync selection counts and the app's Sync Log for the outcome.

On Vercel, PowerSchool routes use a 280-second maximum duration (set in `vercel.json`). Function memory can't be set there when Fluid compute is on — set it under Project → Functions in the Vercel dashboard (1 GB recommended for the Chromium scrape). The cron only registers on **Production** deployments; check Project → Settings → Cron Jobs after deploying, and make sure `CRON_SECRET` is set.

---

## Notifications

Everything is off until you opt in. In **Settings → Notifications**, turn notifications on for each device, then switch on the kinds you want. On an iPhone or iPad, add Canopy to the Home Screen first and open it from there (iOS only allows web push for installed apps).

- **New or changed grades** and **newly missing assignments** are sent when a sync finds them. Alerts found between 9 PM and 7 AM are held until 7 AM; you can change that hour or send them right away.
- **Due tomorrow** is sent once a day at the hour you choose (4 PM by default), listing exams and your own unfinished homework and tasks. A morning hour lists what is due that day instead.
- Hours follow your school's timezone and can be up to an hour late (Vercel runs free-plan crons any time within the hour).
- Messages name classes and assignments but never show scores.
- A device stays subscribed only as long as its sign-in: signing out, revoking it, changing your password or a year without opening Canopy stops notifications. Signing in again on the same browser turns them back on.

The server creates its own VAPID keys on first use and keeps the private one in the database, encrypted with `CREDENTIAL_KEY`; there is nothing to configure.

---

## Admin Setup

An admin account is seeded automatically from environment variables on cold start:

```env
ADMIN_USERNAME=admin
ADMIN_PASSWORD=your-secure-password
```

The admin can log in like any user and is redirected to an aggregate dashboard showing total users, active users (7d/30d), content counts, and registrations by month. No usernames, grades, assignments, or any private data are ever shown.

To change the admin password, update the env var in Vercel and redeploy — the hash is updated automatically.

---

## Deployment

1. Create a MySQL database and copy the `DATABASE_URL` (e.g. `mysql://user:password@host:3306/db`)
2. Import the repo into [Vercel](https://vercel.com)
3. Add environment variables:
   - `DATABASE_URL`
   - `ADMIN_USERNAME` + `ADMIN_PASSWORD`
   - `CREDENTIAL_KEY`, `CRON_SECRET`, `DATABASE_SSL=true` (see [Environment variables](#2-environment-variables))
4. Deploy — Chromium ships with the build; nothing else to install

---

## Privacy & Security

Canopy stores student data (classes, grades, assignments, schedules, PowerSchool logins), so it is handled conservatively:

- **Credentials** — PowerSchool usernames and passwords are encrypted at rest with AES-256-GCM (`CREDENTIAL_KEY`) and never returned to the browser or apps; app passwords are scrypt-hashed.
- **Sessions** — a sign-in lasts until you end it: it expires only after a year unused. Tokens are stored hashed; cookies are `HttpOnly`, `SameSite=Strict`, and `Secure` in production. All `/api/*` responses send `Cache-Control: no-store`.
- **Network** — PowerSchool URLs must be public `https://` hosts (SSRF guard); set `DATABASE_SSL=true` for verified TLS to MySQL.
- **On the device** — the offline view keeps the next two weeks' classes and your open to-dos in the browser until you sign out. Notifications can appear on a locked screen, so they never include scores.
- **Logs** — sync debug output is scrubbed of credentials and raw page rows before it is stored or served.
- **Local files** — `config.json` and `.env.local` hold secrets for local/self-hosted sync and are gitignored. Keep them private to your user: `chmod 600 config.json .env.local`.
- **Deleting an account** removes every per-user row (settings, classes, homework, exams, tasks, grade history, sync log, sessions, notification subscriptions, school accounts).
- **Apple apps** — the watch session token lives in the Keychain (this-device-only), the watch's cached grades are a protected file excluded from backups, and the apps only send the session over HTTPS.
- **Database at rest** — with `DATA_ENCRYPTION_KEY` set, student data is encrypted by the app (AES-256-GCM) before it is stored. See [Encrypting student data](#encrypting-student-data).

See [`docs/SECURITY_AUDIT.md`](docs/SECURITY_AUDIT.md) for the full audit and remaining known risks.

---

## Encrypting student data

Off until you set a key. With it on, names, usernames, classes, grades, assignments, exams, tasks, notes, dates, settings, sync logs, target grades, device names, notification subscriptions and saved school logins are stored as ciphertext. IDs, record timestamps, on/off flags, status and type labels, priorities, colours and sort order stay readable. The server decrypts data to use it, so this protects a stolen database or backup, not a compromised server.

**Turning it on**

1. Settings → Backup & Restore → export a backup (the file is not encrypted; keep it private).
2. Generate a key: `openssl rand -base64 32`. **Save a copy somewhere safe first. If the key is lost, the data cannot be recovered.**
3. If you run the self-hosted sync runner, update it to this version and add the same `DATA_ENCRYPTION_KEY` to its `.env`.
4. Add `DATA_ENCRYPTION_KEY` to Vercel (Production) and redeploy.
5. Sign in as admin: the dashboard shows whether anything is still in plain text. The first request after step 4 converts existing data and may be slow; if it times out, the next one carries on.

A wrong or missing key makes the app refuse to run rather than overwrite anything. Changing the key is not supported.

**Turning it off (required before rolling back to an older release):** keep the key, add `DATA_ENCRYPTION_MODE=decrypt`, redeploy, open the app once, then remove both variables.

---

## Testing & CI

Tests never touch production. Everything runs against a **throwaway local database** (`canopy_test*`, on this machine only) with fictional demo data; a guard aborts the run if the database URL points anywhere else.

| Command | What it does |
|---|---|
| `npm run test:unit` | Fast unit tests (schedule logic, grades, disruptions, break presets, …) |
| `npm run test:e2e` | Builds the app, starts it against a throwaway MariaDB (`scripts/test-db.sh`), then runs API, database (school-year rollover, privacy, account deletion) and **real-browser** tests (drag-and-drop editor, week-view scrolling, break presets, next-class dates, transcript, offline view) with Chrome, plus the PowerSchool scraper against a fake portal |
| `npm run check` | Lint + types + unit + e2e — everything CI runs |
| `npm run ship` | `git push origin HEAD:staging` — see below |

Needs `brew install mariadb` (or any MariaDB/MySQL on your PATH) and Google Chrome for the browser tests; set `CHROME_PATH` if Chrome is elsewhere.

**Before every push** a git hook (`.githooks/pre-push`, enabled automatically by `npm install`) runs the checks. `SKIP_E2E=1 git push` skips only the slow browser tests.

**Cloud CI (close your laptop):** `.github/workflows/ci.yml` runs the same checks on GitHub (with a MariaDB service container). To let GitHub gate the deploy, push to the `staging` branch instead of `main`:

```bash
npm run ship        # = git push origin HEAD:staging
```

`.github/workflows/promote.yml` then runs the full CI in the cloud and, **only if it passes**, fast-forwards `main` to that commit (which Vercel deploys). A failed run leaves `main` untouched. (If `main` has branch protection requiring pull requests, allow GitHub Actions to push to it.)

## Further reading

- [`docs/API.md`](docs/API.md) — REST API reference (`/api/v1`): every endpoint, parameters, examples, errors and the security model. In the app, Settings → API & MCP access → **Copy documentation** copies the same text.
- [`docs/MCP.md`](docs/MCP.md) — MCP server guide (`/api/mcp`): how to connect Claude Code / Claude Desktop, and every tool with parameters and examples. Both docs are generated by `npm run docs` from `src/lib/apiDocs.ts` (a test fails if they go stale).
- [`docs/SECURITY_AUDIT.md`](docs/SECURITY_AUDIT.md) — a historical backend security audit covering API authn/authz, credential encryption, and the cron endpoint; verify findings against current source before acting.
- [`docs/PERFORMANCE_AUDIT.md`](docs/PERFORMANCE_AUDIT.md) — a Lighthouse-backed performance pass across the main pages, plus how repeated downloads of unchanged lists are avoided.
