# Plan

Answer each of these, in your own words.

- How did you break the work into sessions?
- What order did you build in, and why that order?
- What did you estimate versus what it actually took?
- What did you cut when you ran short?

---

## Working log (updated as the work happens)

**Context:** same-day build of the whole assignment, done with an AI assistant (Claude Code) in a
cloud session. I have not tracked hours; see `SUBMISSION.md` for the honest time figure at the end.

**Sequence (approved before coding began):**
1. Baseline: original files preserved, scaffold, deploy smoke test.
2. Schema + migrations (plain SQL).
3. Auth + roles (goal 1).
4. Openings (goal 2).
5. Applications + pipeline + timeline (goals 3, 4, 9).
6. Panel + feedback + interviews table (goal 5; interviews feed goal 8).
7. List / search / filter / sort / paginate (goal 6).
8. Bulk actions + CSV (goal 7).
9. Dashboard (goal 8).
10. Stalled alerts (goal 10).
11. Frontend pages.
12. Final deploy, seed data, docs, SUBMISSION.md.

**Why this order:** the pipeline rules and permissions are the core risk, so backend and tests come
before UI. Hosting was moved into step 1 so deployment problems surface early.
*(Update: the smoke test on the real hosts never happened, because the build environment had no access to Render or Neon accounts; see "What I cut" below.)*

**Progress**
- [x] Step 1 scaffold: Express + Vite/React + Vitest/Supertest, health endpoint, render.yaml.
- [x] Step 2 schema + migrations: 7 SQL files, migration runner with checksums and advisory lock,
  32 tests against an isolated `*_test` database. Run on a fresh local DB twice (second run: no-op).
- [x] Step 3 auth + RBAC: login/logout/me, DB-backed sessions, rate limit, `requireAuth`/`requireRole`/
  `requireApplicationAccess`, seed script, login page. 57 tests pass (against the `_test` DB); frontend builds; login, reload,
  logout checked by hand in a headless browser against the built app.
- [x] Step 4 job openings: recruiter-only list/get/create/patch/archive/restore API, migration 008 (DB blocks new
  applications on archived openings), openings page (create, edit, archive with confirmation, archived tab, restore).
  87 tests pass; client builds; full flow checked by hand in a headless browser.
- [x] Step 5 applications, pipeline, panel, timeline: migration 009 (details/panel event types), `pipeline.js` + `applications.js`
  services, `/api/applications` router, five new pages. 154 tests pass (67 new); mutation checks run on 17 rules (see ai-prompts.md);
  full flow checked by hand in a headless browser. Feedback endpoint was pulled forward from step 6 because it is one small route
  and part of the timeline; step 6 now only has interviews/scheduling left.
- [x] Step 6 interview scheduling: migration 010, `interviews.js` service, nested routes, Interviews section on the application
  page. Feedback was reviewed and left as is (see decisions D35). Tests and mutation results: see `docs/ai-prompts.md` entry 7.
- [x] Step 7 search, bulk actions, CSV: no migration. `applicationQuery.js`, `bulk.js`, `csv.js`, extended `GET /api/applications`, `POST /bulk`,
  `GET /export.csv`, `GET /filter-options`, rewritten list page. 242 tests (56 new); 22 mutation checks, all caught; recruiter and interviewer
  browser walkthrough done. Stage change refactored into one `changeStage` function (D38).
- [x] Step 8 dashboard + stalled alerts: no migration. `dashboard.js`, `alerts.js`, `routes/dashboard.js`; Dashboard, Alerts pages and navigation badge. 279 tests
  (37 new); 25 mutation checks, all caught; recruiter and interviewer browser walkthroughs. The walkthrough found a real bug (dismissals were stored with millisecond
  precision and never matched), fixed and covered by two regression tests (D50).
- [x] Pre-deployment review (after step 8): stalled Hired applications no longer alert (D54); production hardening from a local Render simulation (D55-D57):
  `NODE_ENV=production` in `render.yaml`, client dev dependencies installed explicitly, pool error handler, `DATABASE_URL` guard, env-flag seeding; deployment steps rewritten in `deployment.md`.
  291 tests pass. **Still not deployed**: needs the user's Neon and Render accounts.
- [x] Demo-data seed (pre-deployment): `demo-data.js` + CLI, `SEED_DEMO_DATA` flag in the start chain, 4 openings / 19 applications / 111 events / 14 interviews, 29 tests (320 total),
  14 mutation checks, fresh-database deployment simulation (first boot, wake-up restart, flags off, missing-users failure). **Still not deployed.**
- [x] Final documentation: `SUBMISSION.md`, `README.md`, this plan, stale statements in the older docs corrected (see the final answers below).
- **Not done:** deployment to Render/Neon and the smoke test on the real hosts (needs the owner's accounts; steps and variables are in `docs/deployment.md`).

---

# Final answers

*Everything below that is a measurement comes from the git history (`git log`) and the notes above. Where only the author can answer, there is a marked placeholder:* `[YOUR INPUT: ...]`.

## How did you break the work into sessions?
I did not split the work into calendar days (the brief suggests about two hours a day over a week). The whole build was done in **one continuous working session** with an AI assistant (Claude Code) on 2026-12-03,
divided into **approval-gated steps**: after each step I was shown the files, commands, test results and a commit, and the next step started only after I approved it. Each step ended with its own commit, a docs update and a push.
`[YOUR INPUT: how many separate sittings or days you actually worked, and what you did yourself outside this session: reading the brief, reviewing the code and docs, deploying, filling in SUBMISSION.md.]`

## What order did you build in, and why that order?
The order is the plan above (backend rules and permissions first, because they are the real risk; UI built alongside each feature rather than at the end). What actually happened, step by step, from the history:

| Step as built | Planned step(s) | Commit | Commit time* | Minutes since previous commit* | Tests passing after |
|---|---|---|---|---|---|
| Baseline: original files untouched, then server and client scaffold, health endpoint, `render.yaml` | 1 | `905e8eb`, `c042498`, `1361ac3`, `05358a6` | 08:25-08:26 | - | 1 |
| Schema and migrations | 2 | `008c34e` | 08:34 | 8 | 32 |
| Authentication and roles | 3 | `a77b6be` | 08:45 | 11 | 57 |
| Job openings | 4 | `7b87de9` | 08:53 | 8 | 87 |
| Applications, pipeline rules, panel, timeline (and feedback) | 5, part of 6 | `092c753` | 09:10 | 17 | 154 |
| Interview scheduling | 6 | `9ab0489` | 09:23 | 13 | 186 |
| Search, filters, pagination, bulk actions, CSV | 7 and 8 | `3dc74b8` | 09:47 | 24 | 242 |
| Dashboard and stalled alerts | 9 and 10 | `53e192c` | 10:12 | 25 | 279 |
| Pre-deployment review and hardening (unplanned) | - | `87944f7` | 10:22 | 10 | 291 |
| Demo-data seed (unplanned) | part of 12 | `f21b9e9` | 10:34 | 12 | 320 |

\* Times are the cloud session's clock when each commit was made. They are **not hours worked**: the gaps include test runs and the mutation checks run before each commit, and they say nothing about time before the first commit or documentation written after the last one.

Differences from the original 12-step plan: steps 7+8 and 9+10 were each built as one step; the frontend (planned step 11) was built inside every step instead of at the end; feedback was pulled forward from step 6 into step 5 because it was one small route over the same event writer (D29);
the schema had to grow after step 2 (migrations 008, 009, 010: archived-opening guard, more event types, interview scheduling), which the plan had not foreseen; two unplanned steps were added after the dashboard (the pre-deployment review and the demo-data seed).

## What did you estimate versus what it actually took?
- **What was estimated at the time:** the brief's own size guide ("about 12 hours total") and the approved plan: all ten goals, in 12 steps, finished within one day. **No per-step time estimates were written down**, so there is nothing honest to compare step by step.
  `[YOUR INPUT: your own estimate for the whole assignment, if you made one: ___ hours]`
- **Actual time:** `[YOUR INPUT: the hours you actually spent: ___ hours. Do not copy the commit gaps above; they are not your hours.]` The same figure goes in `SUBMISSION.md`.
- **Scope, estimated vs actual:** all ten goals were planned and all ten were built and tested; nothing among them was dropped. The scope that grew was *around* them: 3 extra migrations, a refactor of the stage-change code so bulk actions share one implementation (D38), and the two unplanned steps.
- **Where the history shows the work was heavier than the plan implied:** the two merged steps (search + bulk + CSV, and dashboard + alerts) have the longest gaps between commits (24 and 25 minutes) and also the most checking (22 and 25 mutation checks); the review step found five real problems that no test had caught (stalled Hired candidates raising alerts, D54, and four host-specific ones, D55); and the dashboard step found a bug only the browser walkthrough revealed (D50).
- **Where it was lighter:** the scaffold, schema and openings steps (8-11 minutes between commits each); the original plan treated the frontend as a separate large step, but building it incrementally made it small each time.

## What did you cut when you ran short?
Nothing among the ten required goals was cut. What was cut or deferred, and where it is recorded:

| Cut / deferred | Why | Where |
|---|---|---|
| **Deployment and the smoke test on Render and Neon** (planned for step 1) | the build environment has no access to those accounts; replaced by a local simulation that reproduced and fixed four host-specific problems | D55-D57, `docs/deployment.md`; `[YOUR INPUT: update after you deploy]` |
| Automated frontend tests | prioritised backend correctness (the brief's stated priority); the UI was checked with scripted headless-browser walkthroughs for every step | `SUBMISSION.md` |
| Visual polish | explicitly last priority: plain CSS only | - |
| Text-search index (`pg_trgm`), keyset pagination | fine at this data size; the first things to break at 100x | `docs/schema.md` |
| Account administration (signup, password change, user management) | not required; accounts come from the seed script | D12-D14, `docs/architecture.md` |
| Timeline entries for alert dismissals, per-recruiter dismissals | not required; would need another event type and migration | D51 |
| Interview type/mode, structured scorecards, blind feedback | not required (scorecards are a stretch idea) | D30, D28, D35 |
| Refreshing the demo data's dates after seeding | the seed never deletes; the only refresh is a fresh database | D62 |
| All stretch ideas from the brief | none attempted | `docs/architecture.md` (final list) |
