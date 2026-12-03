# Deployment (Render + Neon)

One Render web service runs Express. Express serves the API **and** the built React app on the same origin (so session cookies need no CORS
setup). Neon provides PostgreSQL. Nothing secret is in the repository: every secret is an environment variable typed into a dashboard.

```
browser --HTTPS--> Render (Express: /api/* and the React files) --TLS--> Neon (PostgreSQL: data + login sessions)
```

## Environment variables

| Variable | Where it comes from | Required | Value |
|---|---|---|---|
| `NODE_ENV` | `render.yaml` (already set) | yes | `production`. Turns on Secure cookies and makes `SESSION_SECRET`, `DATABASE_URL` and `SEED_PASSWORD` mandatory. |
| `NODE_VERSION` | `render.yaml` (already set) | yes | `22` (the scripts need Node 22.9 or newer). |
| `DATABASE_URL` | **you type it** | yes | The Neon connection string, **direct (not pooled)**. Looks like `postgresql://USER:PASSWORD@ep-xxxx.REGION.aws.neon.tech/neondb?sslmode=require`. |
| `DATABASE_SSL` | `render.yaml` (already set) | yes | `true` (encrypted). Optional stricter value: `verify` (also checks the certificate). |
| `SESSION_SECRET` | Render generates it (`generateValue`) | yes | Random. The server refuses to start in production without it. |
| `SEED_DEMO_USERS` | **you type it** | for demo accounts | `true` to create the five demo accounts at startup. Anything else skips seeding. |
| `SEED_PASSWORD` | **you type it** | if `SEED_DEMO_USERS=true` | The password for all five demo accounts, at least 10 characters, not the development one. Write it down for `SUBMISSION.md`. |
| `SEED_DEMO_DATA` | **you type it** | for demo content | `true` to add the demo openings, applications, interviews and history (needs the demo accounts to exist, so set it together with `SEED_DEMO_USERS=true` on the first deploy). Anything else skips it. |
| `PORT` | Render sets it | automatic | Do not set it. |

## Step 1: Neon (database)
1. Sign up at neon.tech and create a project (Postgres 16 or 17; choose a region close to the Render region you will use).
2. Open the project's **Connect** panel. **Turn off "Connection pooling"** so the string has no `-pooler` in the host. Reason: the migration runner takes a
   session-level advisory lock, which a transaction-pooling proxy can mis-handle. A single small server does not need pooling.
3. Copy the connection string. Treat it as a password.

## Step 2: Render (the web service)
The repository is public and its only branch is currently `claude/determined-bardeen-h5gip3` (the GitHub default branch), so no merge is needed to deploy.
1. render.com -> **New** -> **Blueprint** -> connect the GitHub repository `divya-pal4/hiring-pipeline`. Render reads `render.yaml` and shows one web service, `hiring-pipeline`, on the Free plan.
2. Render asks for the four values marked `sync: false`. Enter:
   - `DATABASE_URL` = the Neon string from step 1
   - `SEED_DEMO_USERS` = `true`
   - `SEED_PASSWORD` = a password of your choice (10+ characters)
   - `SEED_DEMO_DATA` = `true` (the demo content; see "Demo data" below)
3. **Apply**. Render builds (a few minutes) and then runs the start command `npm run start:render`, which does, in order:
   1. `npm run migrate`: applies the numbered SQL migrations (safe to repeat; stops the deploy if one fails).
   2. `npm run seed:if-enabled`: creates the five demo accounts because `SEED_DEMO_USERS=true`.
   3. `npm run seed:demo-data:if-enabled`: adds the demo openings, applications and history because `SEED_DEMO_DATA=true` (must come after step 2: it needs those accounts).
   4. `npm start`: starts the server. Render then calls `/api/health` (it runs `SELECT 1`) and routes traffic once it answers 200.
4. In the log you should see `applied 001_users.sql ... applied 010_interview_scheduling.sql`, `Seeded 5 users`, `Demo data: 4 openings and 19 applications created ...`, `Server listening on 10000`.

**If Render asks for a payment method for the Blueprint**, create the service by hand instead: **New -> Web Service**, same repo and branch, runtime **Node**, instance type **Free**,
Build Command `npm run install:all && npm run build`, Start Command `npm run start:render`, Health Check Path `/api/health`, and add every variable in the table above
(`SESSION_SECRET`: any long random string, for example from `openssl rand -base64 32`).

## Step 3: check it works
1. `https://YOUR-SERVICE.onrender.com/api/health` shows `{"status":"ok","db":"up"}`.
2. The home page shows the login form. Sign in as `recruiter1@demo.test` with your `SEED_PASSWORD`. A recruiter lands on the dashboard: **3 open positions, 13 active applications, 3 interviews this week, 3 hires this month**, a 13-week chart, and a red **3** on the Alerts link.
3. Sign in as `interviewer1@demo.test`: the interviewer sees only their 4 assigned applications (Marcus Chen, Mei Tanaka, Priya Nair, Sofia Alvarez) and no dashboard.
4. Put the URL, the demo emails and the password in `SUBMISSION.md`.

## After the first deploy
- Leaving `SEED_DEMO_USERS=true` is harmless: each start re-creates/refreshes the same five accounts and resets their password to `SEED_PASSWORD` (it never duplicates users or changes roles).
  To stop re-seeding, delete the variable (or set it to anything but `true`) in the Render dashboard; the existing accounts keep working.
- To change the demo password: change `SEED_PASSWORD` while `SEED_DEMO_USERS=true`, then redeploy/restart.
- New code is picked up on every push to the branch Render watches (auto deploy); new migrations run automatically at the next start.
- `SEED_DEMO_DATA=true` can also stay on: it only adds what is missing and never changes anything that exists (see below).
- There is **no public seed or admin endpoint**. Accounts are only created by the start command, from environment variables.

## Demo data (`SEED_DEMO_DATA=true`)
A small hiring pipeline so the app is not an empty shell. It is **opt-in, server-side only (no endpoint), repeatable and additive**: it only inserts, never updates or deletes, and never touches users.
Run it by hand with `SEED_DEMO_DATA=true npm run seed:demo-data` (the plain command **refuses** without the flag; `seed:demo-data:if-enabled`, which the start command uses, skips quietly instead).

**What gets created on an empty database** (4 openings, 19 applications, 111 timeline events, 20 panel assignments, 14 interviews):

| Opening | Candidates (stage) |
|---|---|
| Senior Backend Engineer (Engineering, open) | Priya Nair (**Hired, this month**), Marcus Chen (Offer), Sofia Alvarez (Interview, interview later this week), Liam O'Connor (Screening, **stalled 15 days**), Hannah Weber (Applied, **stalled 12 days**), Omar Haddad (**Rejected** after Interview), Grace Kim (Screening, **rejected then reinstated**) |
| Account Executive (Sales, open) | Daniel Okafor (**Hired, this month**), Elena Petrova (Offer, **stalled 11 days**), Tom Becker (Interview, one interview done this week and one next week, rescheduled), Aisha Rahman (Applied, new), Victor Lopez (**Rejected**) |
| Customer Support Specialist (Support, open) | Mei Tanaka (Hired 40 days ago, so *not* this month and no alert), Jack Murphy (Screening, interview later this week), Nia Johnson (**Rejected**), Ravi Shah (Interview for 9.5 days, just under the alert threshold; one past and one **cancelled** interview) |
| Marketing Coordinator (Marketing, **closed and archived**) | Chloe Dubois (Hired this month: still counted as a hire), Ben Foster (**Rejected**), Zara Ahmed (Applied 30 days, but no alert: the opening is archived) |

**What the dashboard shows right after seeding:** open positions **3** (the archived one is excluded), active applications **13**, interviews scheduled this week **3** (2 later this week and 1 earlier this week; the cancelled and next-week ones do not count),
hires this month **3**; active applications by stage Applied 2, Screening 3, Interview 3, Offer 2, Hired 3; by opening 6 / 4 / 3 active (1 rejected each); a 13-week chart over 11 weeks with applications and some empty weeks;
**3 stalled alerts** (Liam O'Connor 15 days, Hannah Weber 12, Elena Petrova 11). Interviews: 3 upcoming, 10 past, 1 cancelled. Hired candidates never alert.

**How it is safe to repeat.** Every demo candidate has an email at `@candidates.demo.test`; "one application per opening and email" is the identifier. If that application already exists, the candidate and its timeline, panel and interviews are skipped, so a later change by a real user
(for example rejecting a demo candidate) is never undone, and nothing is duplicated. Openings are found by title, department and creator. Everything runs in one transaction behind a database lock: all or nothing, and two runs at once cannot overlap.
Rows are written with explicit past dates (the normal services always stamp "now"), but every constraint and trigger stays on and each history is replayed through the real stage rules before it is saved (a script that skips a stage makes the seed fail instead of saving it).

**Dates are relative to the moment of the first run** (database clock, UTC weeks and months, the same boundaries the dashboard uses). They do not move afterwards: after the week ends "interviews this week" drops back to 0, and after the month ends "hires this month" does. Seed shortly before you submit.
Because the seed never deletes, refreshing the dates means seeding an empty database (for example a new Neon database/branch) and pointing `DATABASE_URL` at it.

## Free-tier behaviour (put this in `SUBMISSION.md`)
- A free Render web service **sleeps after about 15 minutes without traffic**; the first request afterwards can take up to a minute while it restarts (it re-runs migrate and seed, which are quick when nothing changed).
- Neon suspends its compute after a few idle minutes and wakes on the next query (adds a second or two). The server survives this: `db.js` has a pool error handler (decision D55).
- Sessions live in PostgreSQL, so a restart or sleep does not log people out.
- The login rate limit (10 failed attempts per 15 minutes) is kept in memory per IP; a restart resets it.

## Troubleshooting
| Symptom | Cause / fix |
|---|---|
| Build fails with `vite: not found` | The client's dev dependencies were skipped because `NODE_ENV=production`. `npm run install:all` uses `--include=dev` for the client; make sure the build command is exactly `npm run install:all && npm run build`. |
| Deploy fails right after the build, log says `DATABASE_URL must be set in production` or `ECONNREFUSED` / `password authentication failed` | The variable is missing or wrong. Re-copy the Neon string (direct, with `?sslmode=require`). |
| Log says `SESSION_SECRET must be set in production` | Add `SESSION_SECRET` (the blueprint generates it; a hand-made service needs it added). |
| Log says `In production SEED_PASSWORD must be at least 10 characters...` | Fix `SEED_PASSWORD`, or set `SEED_DEMO_USERS` to something other than `true`. |
| `/api/health` returns 503 `db: down` | The service cannot reach Neon: check `DATABASE_URL`, and that the Neon project is not paused or out of free compute hours. |
| Certificate error connecting to Neon | Keep `DATABASE_SSL=true` (not `verify`). |
| Login returns 200 but you are immediately signed out | `NODE_ENV` is not `production` or the request did not arrive over HTTPS. Use the `https://` URL. |
| `429 Too many failed login attempts` | Wait 15 minutes or restart the service. |

## Run the production setup on your own machine (what I verified)
```bash
createdb hiring_pipeline_prodcheck
npm run install:all && npm run build
NODE_ENV=production DATABASE_URL=postgres://localhost/hiring_pipeline_prodcheck SESSION_SECRET=$(openssl rand -base64 24) \
  SEED_DEMO_USERS=true SEED_PASSWORD='choose-a-long-password' PORT=3333 npm run start:render
```
Note that with `NODE_ENV=production` the session cookie is `Secure`, so a browser on plain `http://localhost` will not keep it; curl with `-H 'X-Forwarded-Proto: https'` imitates Render's proxy.

## Demo accounts (DEVELOPMENT ONLY)

`npm run seed --prefix server` (from the repository root; or `npm run seed` inside `server/`) creates five accounts and is safe to repeat
(it never duplicates users; it resets their password to the seed password).

| Role | Email |
|------|-------|
| recruiter | recruiter1@demo.test, recruiter2@demo.test |
| interviewer | interviewer1@demo.test, interviewer2@demo.test, interviewer3@demo.test |

Development password for all five: `DemoPass123!`. This is a public, throw-away value for local use only.
The seed script **refuses** to use it (or any password under 10 characters) when `NODE_ENV=production`, and refuses to run at all in production without `SEED_PASSWORD`.
