# Submission

> **Status:** all 10 required goals are implemented and tested (**320 automated tests pass, the production build succeeds**) and the application is **deployed** on Render (web service) with Neon (PostgreSQL), both on free tiers.

## Links

- **GitHub repository:** https://github.com/divya-pal4/hiring-pipeline (public). The work is on the `main` branch.
- **Live application:** https://hiring-pipeline-xlgl.onrender.com (health check: https://hiring-pipeline-xlgl.onrender.com/api/health)

## Notes for the reviewer

- **Cold starts (free tier).** The plan is Render's free web service and Neon's free PostgreSQL. A free Render service **sleeps after about 15 minutes without traffic, and the first request afterwards can take up to a minute** while it restarts (the start command re-checks migrations; the seed flags are switched off after the first deploy so restarts are quick). Neon also suspends an idle database and wakes it on the next query, adding a second or two. The Neon database is in the same region as the Render service (US West, Oregon): an earlier setup with the database in Singapore made every API call take 3-15 seconds because each request makes several sequential queries, and moving it fixed that (D63). A slow first load is therefore expected and is not a broken deployment: wait and retry. Login sessions are stored in the database, so a sleep does not sign anyone out.
- **Demo data ages.** The demo openings, applications, interviews and history are created relative to the moment they are first seeded and never move afterwards. The dashboard's "interviews this week" and "hires this month" show 3 and 3 right after seeding and fall to 0 once that week or month ends; the stalled alerts keep growing older. The live database was seeded on 2026-12-03, so the "this week" and "this month" numbers will have dropped by the time you look; the stalled alerts and charts still work. Anything can still be created by hand.
- **Where the brief was open to interpretation** I chose and wrote it down ([docs/decisions.md](docs/decisions.md)). The ones a reviewer is most likely to wonder about: *active applications* = not rejected and the opening is not archived (Hired counts); *open positions* = openings that are not archived; *interviews this week* = real, non-cancelled interviews scheduled in the Monday-to-Sunday week (UTC), including earlier days of that week; *a hire this month* = moved to Hired this month and still hired and not rejected; the *CSV export* contains open applications only (not rejected, opening not archived); **Hired candidates never raise a stalled alert** (a deliberate departure from the literal "any application", D54); all dates and weeks are UTC.
- **Login rate limit:** 10 failed attempts per 15 minutes per IP address, kept in memory (a restart resets it).
- **No signup or password reset:** the five accounts below are created by a seed command at startup from environment variables; the brief does not ask for account management.
- **How AI was used:** most of the code, tests and documentation was written by an AI assistant (Claude Code) step by step under my direction, with my approval before each step. The prompts, what went wrong and what was corrected are in [docs/ai-prompts.md](docs/ai-prompts.md). What I did myself: I read the problem statement and chose the tech stack and structure. I ran the app locally and reviewed the interface, then asked for the restyle and the dark green theme. I set up and managed the deployment on Render and Neon: the environment variables and seed settings, and moving the database to the same region as the server after I found the API was slow. I merged and pushed the changes, and set up signed commits on GitHub. I can explain the stage rules, the login and session handling, the database constraints, and why the live app was slow and how I fixed it.
- **To run it yourself:** see [README.md](README.md) (a handful of commands). Deployment steps: [docs/deployment.md](docs/deployment.md).

## Demo credentials

The demo password is **not in the repository**: it is the `SEED_PASSWORD` environment variable I set when deploying.

| Role | Email | Password |
|------|-------|----------|
| Recruiter | `recruiter1@demo.test` | `[@123#Seedddd]` |
| Interviewer | `interviewer1@demo.test` | `[@123#Seedddd]` |

Three more accounts exist with the same password: `recruiter2@demo.test`, `interviewer2@demo.test`, `interviewer3@demo.test`.
(For a local run the development password is public and documented in the README; it is refused in production.)

**A two-minute tour with the demo data:** sign in as the recruiter and you land on the dashboard (3 open positions, 13 active applications, 3 interviews this week, 3 hires this month, a 13-week chart, and a **3** on the Alerts link). Open *Applications* to try search, filters, bulk advance/reject and CSV export; open a candidate to see the stage controls, panel, interviews and timeline.
Sign in as `interviewer1@demo.test` to see only their four assigned candidates (Marcus Chen, Mei Tanaka, Priya Nair, Sofia Alvarez), no dashboard and no recruiter controls, and leave feedback that appears in the timeline.

## Stack

| Layer | What I used | Why |
|-------|-------------|-----|
| Frontend | React 19, Vite 8, React Router 7, Recharts 3 (JavaScript) | Small, familiar, and enough for forms, tables and one chart; Vite builds static files that Express can serve. |
| Backend | Node.js 22, Express 5, Zod 4, bcrypt, express-session + connect-pg-simple, express-rate-limit | Simple to explain end to end. Zod validates every request body and query; sessions live in PostgreSQL so they can be revoked and survive restarts. |
| Database | PostgreSQL with plain SQL migrations (`pg`, no ORM) | The brief rewards rules that cannot be bypassed: constraints, unique indexes, a composite foreign key and triggers are clearest in raw SQL. |
| Tests | Vitest and Supertest against a separate PostgreSQL test database | The rules that matter live partly in the database, so tests run against a real one. |
| Hosting | Render web service (free) and Neon PostgreSQL (free), both in US West (Oregon) | One service serving the API and the React build means one origin: no CORS and simple cookies. |

## Architecture

```
browser (React SPA) --HTTPS--> one Express service --TLS--> PostgreSQL
                               |- /api/* JSON API           |- tables, constraints, triggers
                               |- built React app           |- login sessions (table "session")
                                  (same origin)             |- append-only application_events
```

- **Services hold the rules, routes only validate and authorise.** A single function changes a stage, whether from one button or a bulk action, so the rules (one step at a time, no skipping, rejected cannot advance, archived opening is frozen) exist once. Each change locks the application row and writes its timeline entry in the same transaction.
- **The database is the second line of defence:** CHECK constraints (roles, statuses, stages, the exact shape of each timeline entry, even "one step forward only"), case-insensitive unique email, one application per candidate per opening, a composite foreign key so only interviewers can sit on a panel, no cascading deletes, triggers that refuse UPDATE/DELETE/TRUNCATE on the timeline and refuse new applications on an archived opening.
- **Permissions are server-side:** `requireAuth`, `requireRole` and `requireApplicationAccess` read the user and role from the database on every request. An interviewer asking for an application they are not on gets 404, and every recruiter-only route answers 403.
- **Deployment:** `npm run start:render` migrates, then (only if the flags are set) seeds the demo accounts and demo data, then starts. There is no seed endpoint.

Details: [docs/architecture.md](docs/architecture.md), [docs/schema.md](docs/schema.md) (with an ER diagram), [docs/decisions.md](docs/decisions.md) (65 decisions, including the five I reversed or replaced).

## Goal checklist

| # | Goal | Status | Notes |
|---|------|--------|-------|
| 1 | Accounts and roles | Done | Email/password login (bcrypt), recruiter and interviewer roles, session cookie (HttpOnly, SameSite=Lax, Secure in production), login rate limit. Interviewers cannot change stages and only see applications they are assigned to; tested for every route. No signup or password reset (not required). |
| 2 | Job openings | Done | Create, edit, status open/closed, archive and restore with confirmation; archived openings are hidden by default, keep their applications, and the database refuses new applications on them. No delete (405). |
| 3 | Applications inside openings | Done | Name, email, source, notes; duplicate email in the same opening refused (case-insensitive), the same email is allowed in another opening. The opening page lists its applications (the 100 most recent, with a link to the full filtered list). |
| 4 | Pipeline with rules | Done | One step at a time; skipping or going backwards is refused with a message such as "Cannot skip from Screening to Offer. The next stage is Interview."; reject from any stage including Hired; reinstate restores the exact stage; rejected cannot advance; concurrent requests cannot bypass the rules (tested with simultaneous requests). |
| 5 | Interview panel | Done | Many interviewers per application and many applications per interviewer; only users with the interviewer role (enforced by a database foreign key as well); each interviewer has one list of all their applications. Also: interview scheduling, rescheduling and cancelling. |
| 6 | Finding candidates | Done | One list across openings with search (name, email), filters (opening, stage, source, rejected), sorting (applied date, stage, last update, both directions), pagination with total count. All in PostgreSQL with parameterised SQL and a fixed sort whitelist; interviewers' results can never widen beyond their own applications. The text search scans (no trigram index): fine at this size. |
| 7 | Bulk actions and export | Done | Bulk advance and bulk reject with a per-candidate result (succeeded, refused with the reason, or error); one refusal never blocks the others. CSV export of open applications with correct escaping and spreadsheet-formula protection. |
| 8 | Dashboard | Done | Four KPI cards, breakdown by opening and by stage, 13-week chart with empty weeks included, all aggregated in PostgreSQL on a UTC clock. KPI definitions are interpretations of the brief and are documented (see the notes above). |
| 9 | History you cannot rewrite | Done | Timeline of creation, stage changes (old, new, who), rejections, reinstatements, panel and interview changes and feedback. Immutable at the database level (triggers), there is no API to edit or delete it, and recruiters cannot either. Alert dismissals are stored but are not shown on the timeline. |
| 10 | Stalled-application alerts | Done | More than 10 days (strictly) in a stage, not rejected, opening not archived; alerts page, count badge in the navigation, dismiss per application; a dismissal is tied to the stage-entry time, so it does not hide a later stall after a stage change or reinstatement. **Deviation:** Hired candidates are excluded (D54). |
| - | *The brief's hosting requirement:* free hosting, a live URL, seeded demo data, demo credentials | Done | Live at https://hiring-pipeline-xlgl.onrender.com on Render free + Neon free, with seeded demo accounts and data (see the credentials below). Free-tier cold starts apply (see the notes above). |

## What was checked, and how

- **Automated tests: 320 passing in 18 files** (`npm test`), run against a separate PostgreSQL database that is rebuilt from the migrations every run. They cover permissions, every pipeline rule, constraints and triggers, concurrency (simultaneous stage changes, dismissals and seeds), search, bulk and CSV safety, the dashboard and alert rules with a fixed clock, and the seed scripts run as real subprocesses.
- **Production build:** `npm run build` succeeds. Lint reports warnings (React-hook style) and no errors.
- **Mutation checks:** after most steps I temporarily broke one rule at a time and confirmed the tests failed (94 such checks across the steps, listed in [docs/ai-prompts.md](docs/ai-prompts.md)). A few rules turned out to be covered by only one test; those are noted there.
- **Browser walkthroughs:** for both roles, with a scripted headless browser against the production build (this found a real bug that the unit tests had missed, D50).
- **Local simulation of the deployment:** build and start with `NODE_ENV=production` on an empty database, restarts, flags off and the failure case. This found and fixed four problems that would only have appeared on the host (D55).
- **Live checks:** after deploying I signed in as both roles on the live site and checked the pages and response times in the browser (about 0.3-0.9 s per call once warm, after moving the database next to the server). **Not covered by automated tests:** the React code.

## How much time did you actually spend?

I started on 29 November by reading the problem statement and working out what the 10 goals required. Over the next days I chose the tech stack, the structu
re and the layout (planning, no code yet). I started writing the code on 3 December, working with Claude as an assistant. Some steps were completed earlier
on my machine and were only committed later, which is why the commit history starts and ends on 3 December and does not show my earlier days. After the firs
t version, I spent the evening of 3 December on the live deployment, fixing the slow API (the database was in a different region from the server), restyling
the interface and finishing these documents. In total I spent about 12-13 hours: roughly 2-3 hours planning from 29 November, 4-5 hours building and testin
g, and 2-3 hours on deployment, fixes and documentation.

## What would you do next, with another 12 hours?

In order of value:

1. **Keep the free host awake and cheaper to query:** an external uptime ping on the static home page (not the database), connection-pool settings and fewer sequential queries per request (found while investigating the slowness).
2. **Frontend tests:** component tests for the forms and the bulk-selection logic, and a few end-to-end tests of the main journeys (right now the interface is checked only by scripted walkthroughs).
3. **More design work:** a first restyle is done (sidebar layout, badges, mobile cards, a dark green theme); still to do are column sorting from the table headers, a fuller accessibility check and keyboard testing.
4. **Search that scales:** `pg_trgm` indexes for the name/email search and keyset pagination, which are the first things to break at 100 times the data.
5. **Account management:** password change, a recruiter-managed user list, and a persistent, per-account login throttle instead of the in-memory one.
6. **Richer history:** show dismissals on the timeline, store before/after values for edits (today only the field names), tie feedback to a specific interview and add structured scorecards (a stretch idea in the brief).
7. **Demo data that stays fresh,** and a small ops layer: request logging and error tracking, and a health check that also reports the migration version.

## What are you least happy with in this codebase, and why?

- **The frontend is the weakest part.** It has no automated tests, a few React-hook lint warnings, and some repeated fetch-and-reload code across the pages. I put correctness of rules, permissions and the database first, as the brief says, and the interface got what was left.
- **Some code is repeated in small ways:** each route file has its own id-validation helper, and a few response shapes are built in more than one place. It is harmless but not tidy.
- **Several definitions are my interpretation** of an ambiguous brief (what "active" and "open" mean, whether interviews earlier this week count, that Hired never alerts, that a closed-but-not-archived opening still counts as an open position). They are written down and easy to flip, but a reviewer may have meant something else.
- **Some history is stored as text.** Reschedule and cancel entries keep their times inside the timeline's text, and "details updated" lists which fields changed but not their old values, so the timeline cannot be queried by interview time or show what a name used to be.
- **The demo data decays** (it is dated relative to when it was seeded) and cannot be refreshed without a new database, because the seed deliberately never deletes anything.
- **Free-tier behaviour:** the app is deployed, but the free Render service still sleeps when idle, and each request makes several sequential database queries (session, user, handler, session update). It is fast when the database is in the same region, but I did not tune the pool or reduce those queries.
- **The documentation is long.** 65 decisions and a detailed prompt log are honest, but a reader has to know where to start; [README.md](README.md) and this file are meant to be that start.
