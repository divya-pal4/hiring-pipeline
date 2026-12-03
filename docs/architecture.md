# Architecture

Answer each of these, in your own words, once the system has taken real shape.

- What are the moving pieces, and how do they talk to each other?
- Where does each piece run?
- What is the request path for one representative user action, end to end?
- What did you decide *not* to build, and why?

---

# Answers

*The first sections (moving pieces, where each runs, the request path) were written when authentication was built (step 3) and are still accurate; later sections describe each feature as it was added. The last section lists what was deliberately not built.*

## Moving pieces
- **Browser (React + Vite SPA).** Talks to the API with `fetch` under `/api`, same origin, session cookie sent automatically.
- **Express server.** JSON API under `/api`, plus (in production) the built React files and an `index.html` fallback for client-side routes.
- **PostgreSQL.** Stores all data *and* login sessions (table `session`, via `connect-pg-simple`).

## Where each runs
Locally: Vite dev server (proxies `/api` to Express), Express on :3000, local Postgres. Production target:
one Render web service (Express + built client) and a Neon database; the exact steps are in `docs/deployment.md`, and whether it has been deployed is recorded in `SUBMISSION.md`.

## Request path: signing in, then calling a protected endpoint
1. `POST /api/auth/login {email, password}` → rate limiter → Zod validates the body → look up the user by `LOWER(email)`.
2. `bcrypt.compare` against the stored hash (against a dummy hash if the email is unknown, so timing is similar).
3. On success: `req.session.regenerate()` (new session id), store `{ userId }` only, save to the `session` table, and the
   response sets the `sid` cookie (HttpOnly, SameSite=Lax, Secure in production).
4. Later request, e.g. `GET /api/auth/me`: `express-session` reads the cookie → loads the session row → `requireAuth` reads the
   user (id, email, name, role) from the `users` table → `requireRole('recruiter')` compares that DB role → handler runs.
5. `POST /api/auth/logout` deletes the session row and clears the cookie.

The role comes from the database on every request, never from the browser, so a client cannot claim a role.

## Middleware (`server/src/middleware/auth.js`)
- `requireAuth`: 401 if there is no valid session.
- `requireRole(...roles)`: 401 if not signed in, 403 if the role is not allowed.
- `requireApplicationAccess(param)`: recruiters can open any application; interviewers only ones on their panel;
  otherwise 404. Used by the application detail, interviews and feedback routes.

## What I decided not to build (at step 3; the full final list is at the end of this file)
- No signup, password reset or role-management UI: accounts come from the seed script; the brief does not ask for them.
- No JWTs: server-side sessions can be revoked instantly (logout deletes the row).
- No CSRF tokens: SameSite=Lax plus a JSON-only API is the chosen protection for this scope (see decisions.md D12).
- No separate frontend host: one origin keeps cookies simple.

## Job openings (step 4)
All under `/api/openings`, mounted behind `requireRole('recruiter')` for the whole router, so one line protects every route:

| Method and path | Behaviour |
|---|---|
| `GET /api/openings?archived=false\|true\|all` | list; default hides archived; each row has `application_count` |
| `GET /api/openings/:id` | one opening (archived ones too, marked by `archived_at`) |
| `POST /api/openings` | create, 201 |
| `PATCH /api/openings/:id` | edit title, department, description, status; 409 if archived |
| `POST /api/openings/:id/archive` / `restore` | set / clear `archived_at`; 409 if already in that state |
| `DELETE /api/openings/:id` | always 405: openings are archived, never deleted |

Status codes: 400 invalid body (Zod), 401 not signed in, 403 interviewer, 404 unknown or malformed id, 409 wrong archived state.
Errors are always `{ "error": "...", "details"?: [...] }`. Archived/not-archived is checked inside the `UPDATE ... WHERE` itself,
so there is no read-then-write race. The React page (`/openings`, recruiters only) calls these and reloads the list after each change.

## Applications, pipeline and timeline (step 5)

### Files
`routes/applications.js` (HTTP, validation, permissions) -> `pipeline.js` (stage / reject / reinstate rules) and
`applications.js` (create, edit, panel, feedback, event writer) -> `tx.js` (`withTransaction`, `HttpError`).
Routes know nothing about SQL rules; services know nothing about HTTP except the `HttpError` status they throw.

### Endpoints (`/api/applications`)
| Endpoint | Who | Notes |
|---|---|---|
| `GET /` `?job_opening_id=` | any signed-in user | recruiters: all (non-archived openings unless one is named); interviewers: only their panel |
| `POST /` | recruiter | 201; 409 duplicate email in the opening, 409 archived opening, 404 unknown opening |
| `GET /:id` | recruiter; interviewer if on the panel (else 404) | application + panel + timeline |
| `PATCH /:id` | recruiter | candidate_name, candidate_email, source, notes only |
| `POST /:id/stage {stage}` | recruiter | must be exactly the next stage |
| `POST /:id/reject`, `/reinstate` | recruiter | |
| `GET /:id/available-interviewers` | recruiter | interviewers not yet on the panel |
| `POST /:id/panel {interviewer_id}`, `DELETE /:id/panel/:interviewerId` | recruiter | 422 if not an interviewer |
| `POST /:id/feedback {body}` | interviewer on the panel | appended to the timeline |
| `DELETE /:id` | nobody | 405; there are no event routes at all |

Errors: `{ "error": message, "code": STABLE_CODE }`. Refused moves are **409** with codes `SKIPPED_STAGE`, `BACKWARDS`,
`ALREADY_IN_STAGE`, `REJECTED`, `ALREADY_REJECTED`, `NOT_REJECTED`, `OPENING_ARCHIVED`, `DUPLICATE_APPLICATION`.

### Request path: "Move to Interview" clicked by a recruiter
1. Browser `POST /api/applications/12/stage {stage:"interview"}` with the session cookie.
2. `requireRole('recruiter')` (401 / 403) -> id check (404) -> Zod (400 for an unknown stage name).
3. `moveToStage` opens a transaction and runs `SELECT ... FOR UPDATE OF applications FOR SHARE OF job_openings`.
   Any other request for the same application now waits; an archive of the opening waits too.
4. Checks on the locked row: opening archived? rejected? same / backward / skipped stage? Any failure throws `HttpError(409)`
   and the transaction rolls back with nothing written.
5. Otherwise `UPDATE applications SET stage, stage_entered_at` and `INSERT INTO application_events` in the same transaction; COMMIT.
6. The page reloads the application and shows the new stage and the new timeline line.

### Frontend pages (all call the API; the UI hides controls only as a convenience)
`/applications` (list), `/applications/new` and `/:id/edit` (form, recruiters), `/applications/:id` (detail: stage bar,
move / reject / reinstate, panel, feedback form for interviewers, timeline), `/openings/:id` (opening + its applications).

## Interview scheduling (step 6)

Code: `routes/interviews.js` (HTTP + Zod) -> `interviews.js` (rules, transactions), reusing `lockApplication` and `insertEvent`
from `applications.js`. Mounted at `/api/applications`, so an interview is only reachable through its own application.

| Endpoint | Who | Notes |
|---|---|---|
| `GET /api/applications/:id/interviews` | recruiter; interviewer on that application's panel (else 404) | all interviews of the application, each with derived `status` |
| `POST /api/applications/:id/interviews {scheduled_at, interviewer_id}` | recruiter | 201. 422 if the interviewer is not on the panel; 409 archived opening or rejected application |
| `PATCH /api/applications/:id/interviews/:interviewId {scheduled_at}` | recruiter | 409 if cancelled, past, archived opening or rejected application |
| `POST /api/applications/:id/interviews/:interviewId/cancel` | recruiter | 409 if already cancelled or already past; allowed on archived/rejected (clean-up) |
| `DELETE ...` | nobody | 405: cancel instead |

`scheduled_at` is ISO 8601 with `Z` or an offset and must be in the future (400 otherwise). The page converts the browser's local time with `toISOString()`.

Request path, "Schedule": role check -> id check -> Zod -> transaction: lock the application row (this also serialises with panel
changes) -> archived? rejected? -> is the interviewer on the panel? -> INSERT interview + INSERT timeline event -> COMMIT.
Any failure rolls both back (tested by making the event insert fail and checking no interview row survived).

Frontend: an Interviews section on the application page (`Interviews.jsx`): upcoming / past / cancelled lists with interviewer and
time; recruiters also get a schedule form (panel members only), reschedule and cancel-with-confirmation. Feedback is unchanged and
still appears in the same timeline.

## Search, bulk actions and CSV export (step 7)

Code: `routes/applications.js` (HTTP) -> `applicationQuery.js` (validation schemas + SQL building), `bulk.js`, `csv.js`.
Bulk advance/reject call the same `pipeline.js` functions as the single-application endpoints (no second rule set).

### `GET /api/applications` (any signed-in user)
Query parameters, all validated by one strict Zod schema (an unknown or misspelt parameter is a 400):

| Parameter | Values | Default |
|---|---|---|
| `q` | text, max 100; every word must appear in name or email (case-insensitive) | none |
| `job_opening_id`, `stage`, `source` | opening id; one of the 5 stages; source text (case-insensitive) | none |
| `rejected` | `true` (only rejected) / `false` (only not rejected) | both shown |
| `sort` | `created_at` (application date), `stage` (pipeline order), `updated_at` | `created_at` |
| `order` | `asc` / `desc` | `desc` |
| `page`, `page_size` | integers >= 1; page_size <= 100 | 1, 25 |

Response: `{ "applications": [...], "pagination": { "page", "page_size", "total", "total_pages" } }`. List rows leave out `notes`.
A page past the end returns `applications: []` with the true `total`. `GET /api/applications/filter-options` returns the openings and
sources the viewer may filter by (used for the drop-downs).

**Query strategy.** One WHERE clause is built per request; every client value becomes a `$n` parameter. The sort column comes from a
fixed map (`created_at`, `updated_at`, or `array_position(ARRAY[the five stages], stage)` so "stage" sorts in pipeline order, not
alphabetically), and the direction from `{asc: ASC, desc: DESC}`: the client only chooses a *key*, never SQL text. Ties are broken by
`created_at DESC, id DESC` so pages never overlap. Rows and `count(*)` are two queries with the same WHERE; `LIMIT/OFFSET` does the paging.
`%` and `_` typed in the search are escaped so they match themselves. **Access boundary:** for an interviewer the very first thing added is
`JOIN application_panel ... interviewer_id = <their id>`, before and independent of any filter, so no search or filter value can widen it.
Archived openings are excluded unless one opening is requested by `job_opening_id` (how the opening page lists its own applications).

### `POST /api/applications/bulk` (recruiter only; interviewers get 403)
Body: `{ "action": "advance" | "reject", "ids": [1, 2, ...] }` with 1 to 100 distinct positive integers (repeats are processed once; anything
else is a 400). Each id runs on its own, one after another, in its own transaction, by calling `advanceApplication` / `rejectApplication`.
Always HTTP 200 for a valid request; the body says what happened per application:
```json
{ "action": "advance",
  "summary": { "requested": 3, "succeeded": 1, "refused": 2, "errors": 0 },
  "results": [
    { "id": 7,  "candidate_name": "Ada", "status": "succeeded", "stage": "screening", "message": "Moved from Applied to Screening." },
    { "id": 8,  "candidate_name": "Bo",  "status": "refused", "code": "REJECTED", "message": "This application is rejected. Reinstate it ..." },
    { "id": 99, "candidate_name": null,  "status": "refused", "code": "NOT_FOUND", "message": "Application not found" } ] }
```
`status` is `succeeded`, `refused` (a business rule said no: same codes as the single endpoints, plus `FINAL_STAGE`) or `error`
(unexpected failure; that application was rolled back and the message is generic). Each success wrote its own timeline event.

### `GET /api/applications/export.csv` (recruiter only)
Takes `q, job_opening_id, stage, source, sort, order` (no paging, no `rejected`). Exports **open** applications: not rejected and opening not
archived (Hired included), the rule recorded earlier in decisions.md. Columns: Candidate, Email, Job opening, Department, Source, Stage,
Applied, In stage since, Last updated (ISO 8601, UTC). No notes, no ids, nothing about users or sessions. Headers: `text/csv; charset=utf-8`,
`Content-Disposition: attachment; filename="pipeline-YYYY-MM-DD.csv"`, `Cache-Control: no-store`. More than 10,000 matches returns 422 "narrow the filters".
CSV safety is in `csv.js`: a cell containing `,` `"` or a line break is quoted with inner quotes doubled; a cell starting with `=`, `+`, `-`, `@`,
tab or carriage return gets a leading `'` so a spreadsheet shows text instead of running a formula; lines end with CRLF; a UTF-8 BOM lets Excel read accents.

### Frontend (`/applications`)
Filters live in the URL (refresh and back button work). Search box, opening/stage/source/rejection filters, sort and order, rows per page,
"Showing 1-25 of N" with Previous/Next, Clear filters. Recruiters also get checkboxes (select all on the page), "Advance selected",
"Reject selected" (with a confirm step), the per-candidate result list, and "Export CSV". Selection is cleared whenever the page or filters change.
Interviewers see the same list scoped to their panel and none of the recruiter controls.

## Dashboard and stalled alerts (step 8)

Code: `routes/dashboard.js` (HTTP + guards) -> `dashboard.js` (KPIs, breakdowns, trend) and `alerts.js` (alert rules, dismissal).
Both services take `now` as a parameter, so tests can use a fixed clock; the routes pass the real time. No migration: the existing
`alert_dismissals` table already has the right key.

| Endpoint | Who | Returns |
|---|---|---|
| `GET /api/dashboard` | recruiter | `{ as_of, period, kpis, by_opening, by_stage, weekly_applications }` |
| `GET /api/alerts` (`?limit=1..100`) | recruiter | `{ count, alerts: [{ application_id, candidate_name, opening_id, opening_title, stage, stage_entered_at, days_stalled }] }`, longest stalled first; `count` is the full number even with a limit |
| `GET /api/alerts/count` | recruiter | `{ count }` for the navigation badge |
| `POST /api/alerts/:applicationId/dismiss` | recruiter | `{ dismissed: true, already_dismissed }`; 409 `NO_ACTIVE_ALERT` if there is nothing to dismiss; 404 unknown id |

Every route starts with `requireRole('recruiter')` (401 signed out, 403 interviewer). The guard is on each route, not on the router: this router is
mounted at `/api`, and a router-wide guard also captured every other `/api` path registered after it (found when four older tests failed).
There is no other endpoint that exposes these totals or alerts, and there is no endpoint to delete or undo a dismissal.

### Time
Everything uses **UTC**. A **week** is Monday 00:00:00 (inclusive) to the next Monday 00:00:00 (exclusive). A **month** is the 1st at 00:00:00 UTC to the
1st of the next month. `period` in the response states the exact boundaries used. They are computed once in PostgreSQL (`date_trunc` on the UTC wall clock,
converted back with `AT TIME ZONE 'UTC'`, so the database session's own time zone cannot change the answer).

### KPI definitions (all counted by PostgreSQL, one query each, nothing downloaded to the browser)
1. **Open positions**: job openings that are not archived (a *closed* but not archived opening is still counted; see D46).
2. **Active applications**: not rejected, and the opening is not archived. Hired applications are still active (they are in the pipeline and not rejected).
3. **Interviews scheduled this week**: rows in `interviews` whose `scheduled_at` is in the current week, not cancelled, for an application that is not rejected and whose opening is not archived. It counts interviews of the whole week, including ones earlier in the week that already happened.
4. **Hires this month**: applications that are *currently* Hired and not rejected, and that have a `stage_changed` event to Hired with a timestamp in the current month. Counted with `EXISTS`, so an application is counted once however many events match. The opening may be archived (filling a role and then archiving it is the normal ending).
- **By opening**: per non-archived opening, active and rejected application counts (zero-application openings listed). `active` sums to KPI 2.
- **By stage**: the five stages in pipeline order with active counts, zeros included. Sums to KPI 2.
- **Trend**: applications *received* per week for the last 13 weeks, the current week last. `generate_series` creates the 13 week starts and a LEFT JOIN counts applications by `created_at`, so weeks with none return 0. Every application counts, whatever happened to it afterwards.

### Stalled alerts
An application has an alert when it is not rejected, its opening is not archived, it is **not Hired** (the end of the pipeline: nobody is waiting for a next step), and `stage_entered_at` is **more than 240 hours** (10 x 24h) before now. Exactly 240 hours is not stalled.
`days_stalled` is whole days elapsed (a stall just past 10 days shows 10). An alert is hidden while a row in `alert_dismissals` has the same `application_id` **and the same `stage_entered_at`** as the application today.
Advancing or reinstating changes `stage_entered_at` (step 5), so the old dismissal no longer matches and the application can alert again after another 10 days. Rejecting does not change it, but rejected applications have no alerts at all.
Dismissing locks the application row, checks the alert really exists, then copies `stage_entered_at` **inside SQL** (see D50), ignoring a duplicate, so repeated and simultaneous dismissals are safe.

### Frontend
`/` is the dashboard for recruiters (interviewers get a plain welcome page): four KPI cards, up to five stalled applications with a link to `/alerts`, a Recharts bar chart of the 13 weeks,
and the two breakdown tables. `/alerts` lists every alert with candidate (link to the application), opening, stage, stage-entry date, days stalled and a Dismiss button; the navigation badge comes from `/api/alerts/count`
(loaded on sign-in, every 60 seconds, and immediately after a dismissal). Interviewers see no dashboard or alerts links, and the pages say "recruiters only" if they type the URL; the real protection is the 403.

## Demo data seed (pre-deployment)
`demo-data.js` (the plan and the writer) and `demo-data-cli.js` (the flag). No endpoint, no migration. The production start command is now
`migrate -> seed users (if SEED_DEMO_USERS=true) -> seed demo data (if SEED_DEMO_DATA=true) -> start`. It reuses `periodFor` (the dashboard's UTC week/month boundaries),
`nextStage` (the stage rules) and the interview timeline wording from `interviews.js`; it inserts rows with explicit past timestamps because the normal services always stamp "now".
See `docs/deployment.md` for the records it creates and `docs/decisions.md` D58-D62 for the reasoning.

## What I decided not to build (final list)
Each item was a conscious cut, not an oversight; the reason is in `docs/decisions.md` where noted.
- **Accounts:** no signup, password reset, password change or user-management screen. The five accounts come from the seed script; the brief does not ask for account administration.
- **Sessions and security:** no JWTs (server-side sessions can be revoked at once), no CSRF tokens (SameSite=Lax and a JSON-only API, D12), no persistent or per-account login lockout (the limiter is in memory, D14).
- **Search and lists:** no full-text search or trigram index (D41, `schema.md`), no keyset pagination, no saved filters.
- **Pipeline and timeline:** no editing or deleting of anything in the timeline (by design), no timeline entry for alert dismissals (D51), no before/after values in "details updated" entries (D26), no structured feedback scorecards, no blind feedback (D28), no feedback tied to a specific interview (D35).
- **Interviews:** no interview type/mode column, no automatic cancellation when a candidate is rejected (D34), no calendar integration or candidate scheduling links.
- **Alerts and dashboard:** no per-recruiter dismissals (D51), no email digest, no live updates (the badge polls every 60 seconds, D53), no refresh of the demo data once seeded (D62).
- **Bulk and export:** no bulk reinstate or bulk assign, no export of rejected candidates (D36), no streaming for very large exports (capped at 10,000 rows).
- **Frontend:** no automated frontend tests (the UI was checked with scripted headless-browser walkthroughs), no visual design system, no i18n.
- **Operations:** no request logging or error tracking service, no background job runner. Stretch ideas from the brief (careers page, scorecards, scheduling links, candidate portal, resume tagging, offer letters, source-of-hire report, email digest, referral tracking) were not attempted.
