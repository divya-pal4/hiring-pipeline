# AI prompts

The prompts you actually used, in the order you used them, grouped by what you were trying to achieve. For each significant one: what you asked, what you got back, and what you had to correct.

Include at least one prompt that produced something wrong, and what you did about it.

If you did not use AI at all, say so here, and describe your process instead.

---

## Log of prompts actually used

I used Claude Code (Claude Sonnet) as an assistant for this assignment, and most of the code, tests and documentation was written by it step by step under my direction:
I approved each step before the next one started, and each step ended with a commit. Entries were added as the work happened; nothing here is reconstructed after the fact.

How to read the entries: each one **summarises** the instruction I gave (the full wording of the longer prompts is in the chat transcript, not copied here), then records what the assistant produced and, importantly,
**what was wrong or had to be corrected**. Entries 4-11 contain real mistakes found along the way (a router guard that caught every later route, a test that passed only because fixtures used round timestamps, a production build that
would have failed on the host, a server that would have crashed when the managed database suspended, and others), each with how it was found and fixed. There is no AI-free part of the implementation to separate out.

### 1. Inspect the assignment and plan (no code)
**Prompt (summary):** Inspect the ZIP, read README/SUBMISSION/docs, list the 10 goals, inspect the
repo, propose an implementation sequence for same-day completion, flag ambiguities and risks. Do not
implement yet. Stack fixed by me: React+Vite, Router, Recharts, Express, pg, bcrypt, express-session
with PG store, Zod, Vitest, Supertest; JavaScript only.
**What I got:** goals table, a 12-step sequence, 9 ambiguities, risks.
**What I corrected/decided:** I answered the open questions: a real `interviews` table for the
dashboard's "interviews this week" (the assistant had suggested a cheaper proxy), rejection allowed
from every stage including Hired, Render + Neon with Express serving the React build on one origin,
and the deployment smoke test moved to step 1.

### 2. Step 1: baseline and scaffold
**Prompt (summary):** Approve the sequence with the decisions above; preserve the original files,
scaffold, commit, then report structure, commands, test results and deployment status.
**What I got:** see the commits for this step.

### 3. Step 2: schema and migrations
**Prompt (summary):** Implement migrations for users, job_openings, applications, application_panel,
application_events, interviews, alert_dismissals and the connect-pg-simple session table; FKs with restrict,
case-insensitive unique email, unique application per opening and email, CHECK constraints, indexes, TIMESTAMPTZ,
triggers blocking UPDATE/DELETE/TRUNCATE on events, a plain-SQL migration runner with schema_migrations,
docs/schema.md with a Mermaid ER diagram, isolated-database tests, commit `feat: add PostgreSQL schema and migrations`.
**What I got:** 7 migration files, runner, 32 tests. The assistant also made some choices I had not specified
(rejected_at instead of a rejected stage; dismissal keyed by stage_entered_at; composite FK for interviewer-only
panels; DB-level one-step stage check). These are recorded as D5-D9 in decisions.md.
**What needed correcting:** `node --env-file=.env` fails when the file is absent (as on Render), so scripts use
`--env-file-if-exists`. I noticed this while checking how the migrate script would run in production, not from a test failure.

### 4. Step 3: authentication and role-based access control
**Prompt (summary):** Implement `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` with bcrypt; sessions via
express-session + connect-pg-simple (HttpOnly, Secure in production, SameSite=Lax, trust proxy, regenerate on login, destroy and
clear cookie on logout, SESSION_SECRET from env); `requireAuth`, `requireRole` and reusable application-assignment middleware;
Zod validation, generic login errors, rate limiting; a repeatable seed (2 recruiters, 3 interviewers); Vitest/Supertest tests for the
listed cases; a minimal login page; docs; commit `feat: implement authentication and role-based access`.
**What I got:** the implementation, 57 passing tests, a login page.
**What was wrong and corrected:**
- Two tests failed on the first run because `pg` returns BIGINT as strings (`'1'` vs `1`). I made `db.js` parse INT8 to numbers (D15).
- The first draft of the test "session whose user no longer exists" was nonsense (it inserted a user with a fake hash, expected the
  login to fail, and asserted nothing about the real behaviour). I rewrote it to log in, delete the user, and check `/me` returns 401.
- The Postgres service was down when I re-ran the tests (container restart); I restarted it. Not a code problem.
- The browser check printed `/` for the first step (unauthenticated redirect) because my script read the URL before the client-side
  redirect ran; the final steps (after logout the app is at `/login`) did show the redirect working. Script issue, not an app bug.

### 5. Step 4: job openings CRUD and archive/restore
**Prompt (summary):** Read existing migrations, docs, auth middleware, routes, frontend and tests first; do not assume columns. Build
recruiter-only `GET/POST/PATCH /api/openings`, `GET /:id`, archive and restore; archived hidden from the default list; block new
applications on archived openings; Zod; parameterised SQL; no delete; a simple recruiter page (list, create, edit, archive with
confirmation, archived tab, restore, loading/empty/success/error); tests; docs; commit `feat: implement job openings management`.
**What I got:** the router, migration 008, the openings page, 30 new tests.
**Notes and corrections:**
- I re-read `002_job_openings.sql` first: no new column was needed (`archived_at` and `status` already exist), so the only migration is the
  archived-opening trigger, which the prompt's "prevent creating applications against archived openings" justified.
- The tests passed on the first run, which is not proof they test anything. I temporarily changed the code (allowed interviewers through,
  removed the archived check from PATCH) and confirmed 9 tests failed, then restored the code.
- My first browser script hung on the archive step: it waited for the title to disappear from the page, but the success banner quotes
  the title. Script bug, fixed by checking table rows; the app was fine (confirmed in the database first).
- `oxlint` warns about calling `load()` inside `useEffect`. It is the standard fetch-on-mount pattern; I left it.

### 6. Step 5: applications, pipeline rules, panel assignments, immutable timeline
**Prompt (summary):** Read existing schema/migrations/middleware/routes/docs first. Applications CRUD (recruiter) with interviewer
read-only access to assigned ones; no creation on archived openings; no deletes; duplicate email per opening refused. One-step stage
transitions with explained refusals, backward and skip refused, reject from any stage incl. Hired, reinstate to the exact stage, rejected
cannot advance, archived-opening transitions blocked, transactions for concurrency, correct `stage_entered_at`. Many-to-many panel with
interviewer-only rule, reuse `requireApplicationAccess`. Timeline from `application_events`, same-transaction events, new migration only
if event types genuinely needed. REST endpoints, frontend pages, thorough tests incl. concurrency, mutation checks, docs, commit
`feat: implement applications pipeline and timeline`.
**What I got:** migration 009, `pipeline.js`, `applications.js`, `tx.js`, the router, 5 pages, 67 new tests (154 total).
**Decisions the assistant made that I had not specified (recorded as D21-D29):** a `/stage {stage}` endpoint (so skips are testable),
409 + `code` for refusals, `clock_timestamp()` instead of `now()`, event type extensions via migration 009 (the existing CHECK did not allow
panel/edit events), feedback pulled forward from step 6.
**What went wrong / was corrected:**
- A tool-safety check blocked one large shell command (it contained no deletion; the heuristic misread the text). Part of the work had
  already been written, so I checked the file state before continuing, then wrote the router with the file-write tool instead.
- My first mutation script was buggy: two source files are both named `applications.js` (service and route), so its backup of one overwrote
  the other. The route mutations reported "pattern missing" and were skipped, and I checked that no source file had been clobbered
  (heads of both files, no leftover `if (false)`, 154 passing) before re-running those mutations with a correctly named backup.
- Mutation results (each: tests failed, then code restored): skip rule (2 tests failed), backwards check removed (3), rejected-can-advance (2),
  reinstate resets to Applied (7), reinstate keeps old stage_entered_at (3), archived check removed (2), reject writes no event (10),
  row lock removed (3), interviewer scope removed in access middleware (9), any role assignable (1: the DB constraint still caught it, so only the
  status-code test failed), archived-opening application check removed (1, same reason: trigger backstop), `requireRole` removed from stage / panel /
  reject / create routes (2 / 1 / 2 / 2), interviewer list scope removed (1), feedback access check removed (1).
- Weak spot, stated honestly: the test "an archive racing with an advance" only proves the end state is consistent; it does not prove ordering.
  And the interviewer-scope check on the list endpoint is protected by a single test.
- Browser walkthrough: two lines of my first output were misleading (an interviewer list count read before the page loaded, and an
  API 200 I mislabelled as "not theirs" when application 1 was theirs). I checked the database to confirm both were script/labelling issues.

### 7. Step 6: interview scheduling and workflow
**Prompt (summary):** Inspect the `interviews` table, panel and feedback code and the application page first; do not duplicate or rebuild.
Recruiter-only schedule / reschedule / cancel (cancel without deleting history if the schema allows), interviewer must be on the
application's panel, no scheduling on archived openings, upcoming and past interviews shown, interviewers view-only for their own
applications, review (do not redesign) feedback, frontend section on the application page, tests incl. partial-change checks, docs,
mutation checks, commit `feat: implement interview scheduling`.
**What the inspection found:** the step-2 `interviews` table had no interviewer, no type/mode and no cancel state, so migration 010 was
genuinely needed. I added only `interviewer_id` (role-pinned), `cancelled_at` and `updated_at`, and no mode column (not required).
Reschedule/cancel history needed three new timeline event types, also in 010.
**What I got:** migration 010, `interviews.js` service, nested routes, `Interviews.jsx`, 32 new tests (186 total).
**Decisions the assistant made that were not specified (D30-D35):** status derived not stored; panel membership as a transactional check
instead of a foreign key; only upcoming interviews can change; rejected applications also block scheduling; unassigning an interviewer with
an upcoming interview is refused.
**Notes and corrections:**
- One existing step-2 test had to change: it inserted an interview without an interviewer, which is no longer a valid row after
  `interviewer_id` became NOT NULL. Its assertion (foreign key failure on a missing application) is unchanged.
- The tests passed on the first run. 16 mutation checks (each: tests failed, then the file was restored from a backup and compared):
  panel membership check removed (2 tests failed), archived check removed (1), rejected check removed (1), past interviews changeable (2),
  cancelled interviews changeable (2), cancel writes no event (3), reschedule writes no event (1), cancel deletes the row (4),
  application lock removed from scheduling (1), unassign guard removed (2), future-date check removed (2), schedule / reschedule /
  cancel opened to interviewers (2 / 1 / 1), interviewer can list any application's interviews (2), interview reachable through another
  application (1). After the run I confirmed the three server files were identical to their backups and the suite was back to 186 passing.
- Weak spot: the lock-removed mutation failed only one test (the schedule-vs-unassign race), and that race test is probabilistic, so it could
  pass by luck on an unlucky run; it ran six rounds per test to make that less likely, not impossible.
- Atomicity is tested by installing a temporary trigger that makes the event insert fail, then checking no interview row (or cancellation)
  survived, and that internal error text is not returned to the client.
- The run took long because each full test run is about 12 seconds and I ran it 16 times; a Stop hook reminded me to commit mid-run, and I
  deliberately waited, because committing during the run could have recorded a deliberately broken file.
- Browser walkthrough (headless): past interview listed with no controls; schedule, reschedule, cancel with confirmation; removing the interviewer
  was refused with the server message; a crafted past date returned 400; the interviewer sees the interviews and only a "Submit feedback" button,
  crafted schedule / reschedule / cancel returned 403 and an unassigned application 404; feedback appeared in the timeline. My script's "interview
  lines" filter also matched the stage-change lines because they contain the word "Interview"; harmless.

### 8. Step 7: search, filtering, sorting, pagination, bulk actions, CSV export
**Prompt (summary):** Inspect routes, services, list page, middleware, pipeline service, schema and docs first; reuse the pipeline logic. Extend
`GET /api/applications` (search name/email case-insensitively; filter by opening, stage, source; sort by application date, stage, last update;
asc/desc; page and page size; total count and metadata) entirely in PostgreSQL with parameterised, whitelisted SQL; keep interviewer scope; archived
openings excluded by default; rejected remain visible and filterable. Recruiter-only bulk advance and bulk reject with independent per-application
results, reusing the pipeline service, limits, 403 for interviewers. Recruiter-only CSV of open applications respecting the documented rule, same
filters, correct escaping, formula-injection protection, attachment headers. Frontend controls and bulk result feedback. Tests, docs, mutation checks,
browser walkthrough, commit `feat: add application search and bulk operations`.
**What the inspection found:** the documented rule for CSV was already written ("open" = not rejected and opening not archived), so I kept it and
did not ask the user. The step-5 stage-change function took a target stage only, so bulk "advance one" needed a small refactor (D38) rather than a copy.
**What I got:** `applicationQuery.js`, `bulk.js`, `csv.js`, three new routes plus the extended list, a rewritten list page, 56 new tests (242 total).
**Decisions the assistant made that were not specified (D36-D44):** one `/bulk` endpoint with always-200 reports, strict query schema, word-by-word
search, a `filter-options` endpoint, 100-id and 10,000-row limits, a UTF-8 BOM in the CSV.
**What went wrong / was corrected:**
- A tool-safety check blocked two of my large shell commands (they contained no deletion, the heuristic misread them). Nothing had been applied,
  so after checking the repo state I wrote the files with the file-write tool instead.
- The tests passed on the first run, so I ran 22 mutation checks (each: tests failed, then the file was restored from a backup and compared):
  LIKE wildcards not escaped (2 tests failed), search case-sensitive (3), interviewer scope removed (5), stage sorted alphabetically (1), archived openings
  not excluded (2), page offset wrong (21), total ignoring filters (5), source filter disabled (3), unknown parameters accepted (1), sort not whitelisted (2),
  page-size cap removed (1), export includes rejected (1), export includes archived openings (1), CSV formulas not neutralised (2), CSV quoting removed (5),
  bulk advance able to skip (7), rejected check removed (4), skip check removed (3), bulk stops at the first refusal (6), bulk open to interviewers (2),
  export open to interviewers (2), bulk id limit removed (1). All files identical to their backups afterwards; suite back to 242 passing.
- Weak spots, stated honestly: "stage sorted alphabetically", "unknown parameters accepted", "page-size cap" and the export-rule mutations are each caught
  by exactly one test. In the test helpers I also wrote a deliberately naive CSV reader for the tests; it is only as good as my reading of RFC 4180.
- Two lines of my first browser run were wrong (a "rejected only" view and the source filter): the script read the table before the new results arrived.
  I did not trust that, re-ran those two checks waiting for the network response, and they were correct (3 rejected rows; 14 rows, all "Job board").
- I left a meaningless variable and a convoluted expected value in my first drafts of two tests; I noticed them on re-reading and replaced them with plain literals.

### 9. Step 8: recruiter dashboard and stalled application alerts
**Prompt (summary):** Inspect requirements, schema, query/pipeline/interview code, the alert-dismissal migration, auth and navigation first; reuse, no unnecessary migrations.
Recruiter-only dashboard with four KPIs (open positions = non-archived openings; active applications = not rejected and opening not archived; interviews scheduled this
week from real rows; hires this month decided from the event history, not double counting, a hire later rejected not counted), breakdowns by opening and stage, a 13-week
trend with zero weeks, one timezone with clear week boundaries, all aggregation in PostgreSQL. Stalled alerts (strictly more than 10 days, not rejected, opening not archived,
longest first, badge, link to the application), dismissal tied to the current `stage_entered_at` that returns after a stage change or reinstatement, history never deleted,
safe under concurrency, recruiter-only (403). Frontend pages, deterministic tests, docs, mutation checks, browser walkthroughs, commit `feat: implement recruiter dashboard and stalled alerts`.
**What the inspection found:** `alert_dismissals` was already keyed on `(application_id, stage_entered_at)`, so no migration; `stage_changed -> hired` events are the only record of *when* someone was hired.
**What I got:** `dashboard.js`, `alerts.js`, a dashboard router, `Dashboard.jsx`, `Alerts.jsx`, `AlertsContext.jsx`, 37 new tests (279 total).
**Interpretations I had to make (D46, D49):** "interviews this week" counts the whole Monday-Sunday week (past interviews of *earlier weeks* are excluded, earlier-this-week ones are not); closed-but-not-archived openings count as open positions; Hired candidates can alert; interviews of rejected or archived applications are not counted.
**What went wrong / was corrected:**
- Mounting the dashboard router at `/api` with `router.use(requireRole(...))` broke four older tests (it caught every later `/api` route). I moved the guard onto each route (D52).
- The first full run failed one dashboard test that passed alone: my alert fixtures set `created_at` dates inside the dashboard test's 2020 weekly window, and test files share one database. My belief that "a fixed 2020 clock cannot collide with other files' rows" was wrong for fixtures that set `created_at` themselves. I moved those fixture dates to 2010.
- **Real bug, found by the browser walkthrough, not by the tests:** after clicking Dismiss the alert stayed and the badge did not change (D50). The dismissal had been written through a JavaScript `Date` (milliseconds) while the column has microseconds. I confirmed the cause from the database rows, fixed it by copying inside SQL, and added two regression tests that fail on the old code (I put the old code back to prove it).
- The mutation run did not catch that bug because every mutated rule was a logic rule; the precision issue only appears with real timestamps. A reminder that fixed round timestamps in tests hide this class of problem.
- A screenshot showed the chart axes but no bar: the bar was in the DOM with the right size and colour but not painted (headless capture and Recharts' entry animation). I disabled the bar animation, re-took the screenshot and saw the bar.
- 25 mutation checks (each: tests failed, then the file was restored from a backup and compared): stall threshold `<=` (2 tests failed), rejected not excluded (2), archived not excluded (2), dismissal ignoring the stage entry (2), alerts sorted shortest first (3), stall age from `created_at` (15), duplicate dismissal not tolerated (2), "no active alert" check removed (2), open positions including archived (1), active including rejected (2) / archived (2), interviews counting cancelled (4) / rejected applications (4) / week end inclusive (4), hires counting rejected (3) / double counting via JOIN (2) / month end inclusive (2), trend with 12 weeks (3) / dropping empty weeks (3) / weeks starting Sunday (3), stage breakdown including rejected and archived (2), opening breakdown listing archived (2), and the recruiter guard removed from dashboard (3), alerts list (2) and count (2).
- Weak spots: "open positions include archived" is caught by one test; the mutation list above was written before the precision bug existed, so it could not have caught it.
- Browser console during the walkthrough showed 401s (the signed-out session check on the login page) and 403s (my own deliberate interviewer API calls); no JavaScript errors.

### 10. Final review before deployment (no new features)
**Prompt (summary):** Review Step 8 and deployment readiness without broad changes. Check whether Hired applications raise stalled alerts and, if so, exclude them with a regression test. Inspect `render.yaml`, scripts, migration runner, seed scripts,
`.env.example` and the production session configuration. Verify the seed is safe and repeatable in production and how demo users get created on Render without a public endpoint or committed credentials. Verify the production build serves the React app
from Express and that `/api/health` checks the database. Check that secrets are not committed and that startup migrates safely. List blockers and the exact Render/Neon steps and variables. Do not deploy or merge.
**What I found (each one reproduced, not assumed):**
- Hired candidates did raise alerts (a probe on the test database printed `true`). Fixed with one condition; the three new tests fail without it (I removed the condition to prove it).
- `render.yaml` never set `NODE_ENV`, so the production-only protections would have been off on Render.
- A production-mode install skipped `vite`, so the Render build would have failed (`vite: not found`, reproduced in a copy of the repo). Fixed with `--include=dev` for the client.
- With the old `db.js`, killing the server's idle database connections (what Neon does when it suspends) crashed the process; with a pool error listener it keeps serving (both versions run side by side).
- `DATABASE_URL` unset in production silently used localhost; now a clear error.
- The seed script had no way to run on Render (no shell on the free plan) and accepted any password in production; now env-flagged, min length 10, development password refused.
- Not a code problem but a deployment gap: the seed only creates accounts. The brief requires demo data (openings, applications, interviews); that is not built yet.
**What was verified and needed no change:** secrets (only `.env.example` with local placeholders is tracked; no `.env` ever committed; no tokens or hosted hostnames in the history), the Express static serving and SPA fallback, `/api/health` (SELECT 1, 503 when the database is down; now a test), the cookie flags behind a proxy
(`HttpOnly; Secure; SameSite=Lax`), the migration chain on a fresh database, failure of the start chain when the database is unreachable (exit 1, so Render fails the deploy).
**What I could not verify:** anything involving real Render or Neon (certificate behaviour with `DATABASE_SSL=true`, Render's health-check timing, the Free-plan Blueprint prompts, Neon's pooled/direct strings). The steps in deployment.md come from my knowledge of those products, not from running them.

### 11. Demo-data seed (before deployment)
**Prompt (summary):** Inspect schema, migrations, user seed, pipeline and interview logic and the start command; reuse the architecture. A separate opt-in seed behind `SEED_DEMO_DATA=true`, run after migrations and the user seed. 3-4 openings (one archived), 15-20 applications across all five stages, rejected and reinstated ones, panels,
upcoming/past/cancelled interviews, meaningful timelines, creation dates over 13 weeks, a few stalled applications, hires this month, dates relative to the database clock and UTC boundaries, idempotent and non-destructive, stable identifiers, no endpoint, archived openings cannot get applications and Hired never alerts. Tests, docs, build, a fresh-database deployment simulation, a check of the working tree and history.
**What I decided (D58-D62):** natural keys (candidate email domain plus the existing unique index) instead of a marker column; insert-only so a re-seed never rewinds real changes; explicit past timestamps but with each history replayed through the real stage rules first; one transaction behind an advisory lock; the flag is exactly the string "true".
**What the tests and checks showed:**
- 28 of 29 new tests passed first time; the failing one was my own wrong assertion (`GET /seed` returns the React page by design, the single-page-app fallback). I replaced it with what matters: every method gets 404 on every seed path, API paths 404 on GET, and the database is unchanged.
- 14 mutation checks, all caught: ON CONFLICT removed (4 tests failed), "already seeded" skip removed (4), opening natural key ignored (3), hires landing last month (3), this-week interviews landing next week (3), archive step removed (8), flag ignored (2) or any value enabling it (2), skip mode failing instead of skipping (1), start-chain order wrong (1) or demo seed missing (1), `render.yaml` committing a value for the flag (1), a plan that skips a stage (the seed aborts before writing; every test is skipped because the setup fails, which is the intended behaviour), and a Hired candidate left stalled-eligible (6).
- The deployment simulation covered: first boot on an empty database (10 migrations, 5 users, 19 applications), the dashboard, alerts, list, CSV and an interviewer's restricted view through the production server; a restart with the same flags (nothing duplicated); a restart with flags off (skipped); and demo data enabled without the users (exit 1, server not started, zero rows written).
**What I could not verify:** the same flow on the real Render and Neon (as before). Also, "dates age" is a design limit, not something a test can fix.

### 12. UI review and restyle (after deployment planning)
**Prompt (summary):** After a UI review of the working app, restyle in a first phase (design tokens, sidebar shell, login card, badges, mobile cards for the table) and fix a few small bugs (one date format, an accurate time-zone note, no link to `#`). Server code untouched.
**What I got:** nine small commits on a branch, the tests and the production build passing.
**What was wrong or needed a decision:** one server test failed only because `SESSION_SECRET` was not set in my shell (not a regression). An accidental change to `server/package-lock.json` from an install was reverted. I merged the branch myself.

### 13. Investigate 10-30 second API responses (read-only)
**Prompt (summary):** Investigate why API requests take 10-30 seconds when switching tabs on the live app. Check the slow routes and their queries, sequential queries, connection pool settings, repeated calls, N+1 queries. Do not change files, run migrations or seeds, or commit.
**What I got:** a report with file and line references: no pool options, per-request session and user queries, the session touch on every request, sequential requests on the candidate page, a 60 second alert poll.
**What was wrong and corrected:** my first diagnosis (Render cold start plus a heavy start command) was incomplete, and I had assumed the browser talked to Render directly. Pasted dev-server logs showed local DNS failures (`EAI_AGAIN`) in the Vite proxy, which explained the slow local runs. On the live site the real cause was the database being in Singapore and the server in Oregon (see D63). I checked this by comparing both regions in the Render and Neon dashboards and by timings before and after the move.

### 14. Deploy the new UI, move the database, demo logins
**Prompt (summary):** Get the restyled UI onto the live site, move Neon to the same region as Render, and fix the demo login.
**What happened:** the live site showed the old UI because the work was on a branch and Render deploys `main`; I merged and pushed. After the database move the login failed because the new database was empty and the seed flags were off; setting `SEED_PASSWORD` and the two seed flags for one deploy created the accounts and data, then I switched them off again.

### 15. Second restyle and the interviewer home page
**Prompt (summary):** The page for interviewers showed an empty welcome with a debug line and the look felt generic. Fix the home page and the health line, and change the look (dark sidebar with a green accent).
**What I got:** two commits: interviewers are redirected to My applications and the debug line is gone (D65), and the colour tokens and sidebar styles changed (D64). I checked the pages at desktop and phone widths with a headless browser against fake API data (the "Invalid Date" in one screenshot came from my fake data, not the app).
