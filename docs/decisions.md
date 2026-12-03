# Decisions

Log the decisions that actually shaped this codebase — the ones where a real alternative existed and
you picked one. At least five entries. For each: what you chose, what you rejected, and why. At least
one entry must be a decision you later reversed — say what changed your mind. It can be any entry
below, not necessarily the last one; add a **Later reversed:** line to whichever one it is.

The log below contains 65 numbered decisions (D1-D65), in the order they were made. Each one says what was chosen, what was rejected and why.
(The five empty "Decision 1-5" template entries that came with the assignment were removed: the log replaces them.)

**Decisions I later reversed or replaced** (the brief asks for at least one):
- **D6**: alert dismissals keyed on `stage_entered_at`, not on the stage name. I changed my own first proposal while designing the schema.
- **D5**: "rejected" is a timestamp, not a stage. This replaced my earlier plan of reading the reinstate target from the rejection event.
- **D49 -> D54**: stalled alerts first followed the literal eligibility list (Hired could alert); the pre-deployment review reversed that and excluded Hired.
- **D50**: the first `dismissAlert` copied the timestamp through JavaScript and lost microseconds, so a dismissal never matched; found by the browser walkthrough, fixed by copying inside SQL.
- **D46**: the dashboard's "active applications" now includes Hired, replacing the "not rejected, not hired" default I wrote at the start (see the note on the defaults below).

---

## Log (real decisions, newest at the bottom)

### D1: One Express service serves the API and the built React app
- **Chose:** a single Render web service; Express serves `client/dist` on the same origin.
- **Rejected:** Vercel (client) + Render (API) as separate origins.
- **Why:** session cookies work with no CORS and no `SameSite=None`; one deploy and one URL to debug.

### D2: Plain SQL migrations, no ORM
- **Chose:** `pg` with hand-written SQL files and a small runner.
- **Rejected:** Prisma/Knex/Sequelize.
- **Why:** the brief rewards database constraints and triggers, which are clearest in raw SQL, and
  I can explain every query in an interview.

### D3: Real `interviews` table for the dashboard
- **Chose:** a minimal table (`application_id`, `scheduled_at`, `created_by`) with a schedule endpoint.
- **Rejected:** counting applications that entered the Interview stage this week.
- **Why:** "interviews scheduled this week" should count scheduled interviews, not stage moves.

### D4: Rejection is allowed from every stage, including Hired
- **Chose:** reject from any stage; reinstate restores the exact stage stored on the rejection event.
- **Rejected:** treating Hired as terminal.
- **Why:** the brief says "from any stage".

### Defaults taken at the start (each was later written up as its own decision)
*The first-day defaults below are kept as written; where one changed, the line says so.*
- CSV "open" = not rejected and opening not archived (kept: D36). Dashboard "active" = not rejected, not hired (**superseded by D46**: active now includes Hired, as instructed).
- Interviewers see only applications they are assigned to; other resources return 403/404.
- Stall clock starts at the last stage entry (creation or reinstatement counts). See D6 for how
  dismissals are keyed.
- No signup: users are created by the seed script. Archived openings reject new applications and moves.

### D5: "Rejected" is a timestamp, not a stage
- **Chose:** `applications.rejected_at` (null = live). The `stage` column keeps the stage the candidate was at.
  The `rejected` event also records `from_stage` for the timeline.
- **Rejected:** a `rejected` value in the stage column plus a "previous stage" column or lookup in the event log.
- **Why:** reinstating becomes "clear `rejected_at`", so returning to the *exact* stage cannot go wrong, and the
  stage CHECK stays at exactly the five pipeline stages. (This replaces my earlier plan of reading the
  reinstate target from the rejection event.)

### D6: Alert dismissals are keyed on `stage_entered_at`, not on the stage name
- **Chose:** `PRIMARY KEY (application_id, stage_entered_at)`; the alert is hidden only while the stored
  timestamp equals the application's current `stage_entered_at`.
- **Rejected:** keying on `(application_id, stage)` (my first proposal in the planning message).
- **Why:** with the stage name as key, a reject-then-reinstate into the same stage would stay dismissed forever.
  A timestamp changes on every advance or reinstatement, so the alert re-arms exactly as the brief requires.
- **Later reversed:** yes. I changed my own earlier proposal while designing the schema, before any code used it.

### D7: Let the database enforce interviewer-only panels
- **Chose:** composite foreign key `(interviewer_id, 'interviewer') → users(id, role)`.
- **Rejected:** checking the role only in the assign endpoint, or a trigger.
- **Why:** it cannot be bypassed by a future endpoint, needs no trigger code, and is easy to explain. Cost: a user on a
  panel cannot be changed to recruiter (acceptable; there is no role-change feature).

### D8: Append-only history via triggers plus RESTRICT foreign keys
- **Chose:** BEFORE UPDATE/DELETE/TRUNCATE triggers on `application_events`, and no cascading deletes anywhere.
- **Rejected:** only omitting update/delete endpoints; revoking privileges from the app role.
- **Why:** "even recruiters" must hold against bugs in my own code. Privilege revocation is not available on every
  free host, so triggers are the portable choice.

### D9: Migration runner records checksums and refuses edited files
- **Chose:** `schema_migrations(name, checksum)`, one transaction per file, advisory lock.
- **Rejected:** a migration library (node-pg-migrate), or "run everything with IF NOT EXISTS".
- **Why:** about 40 lines I can explain; the checksum catches the classic mistake of editing an old migration.
  Render's start command runs `npm run migrate` before the server so deploys migrate automatically (untested until deploy).

### D10: Server-side sessions in Postgres, not JWTs
- **Chose:** `express-session` + `connect-pg-simple`; the cookie holds only a signed session id, the row holds `{ userId }`.
- **Rejected:** JWT in a cookie or localStorage.
- **Why:** logout and "user deleted" take effect immediately because the server owns the state; nothing sensitive is in
  the browser; Postgres is already there so no extra service. Cost: one session lookup per request (fine at this scale).

### D11: Read the user and role from the database on every request
- **Chose:** `requireAuth` queries `users` each request; the session stores only the id.
- **Rejected:** copying `role` into the session at login.
- **Why:** a role change or deleted account applies on the very next request, and there is no stale role to attack. Tested.

### D12: No CSRF token; rely on SameSite=Lax and a JSON API
- **Chose:** `SameSite=Lax` cookie, state-changing routes are POST/PUT/PATCH with JSON bodies (cross-site forms can't send
  `application/json` without a CORS preflight, and we send no CORS headers).
- **Rejected:** a CSRF-token library.
- **Why:** same-origin app, same-day scope. Known limit: it is weaker than tokens against same-site attackers and old browsers.
  Logout is a POST for the same reason.

### D13: Interviewers get 404, not 403, on applications they are not assigned to
- **Chose:** `requireApplicationAccess` answers 404 for "not yours" and "does not exist" alike.
- **Rejected:** 403 for unassigned applications.
- **Why:** a 403 would confirm the id exists. 403 is kept for role mistakes (an interviewer calling a recruiter-only route).

### D14: Login rate limit is in-memory, per IP, counts failures only
- **Chose:** `express-rate-limit`, 10 failed attempts per 15 minutes per IP, successful logins don't count.
- **Rejected:** a Postgres-backed limiter, per-account lockout.
- **Why:** simplest thing that blunts password guessing; per-account lockout lets anyone lock out a recruiter.
  Limits: resets on restart, and is per server instance (we run one). Behind Render's proxy `req.ip` comes from `trust proxy`.

### D15: BIGINT columns are parsed to JavaScript numbers
- **Chose:** `pg.types.setTypeParser(INT8, Number)` in `db.js`.
- **Rejected:** leaving ids as strings, or switching ids to INTEGER.
- **Why:** found when a test compared `id` (string) with a number. IDs and counts are far below 2^53, so numbers are safe and
  keep the JSON API clean.

### D16: Archive and restore are separate POST actions, not a PATCH field
- **Chose:** `POST /api/openings/:id/archive` and `/restore`; `PATCH` cannot touch `archived_at` (strict schema rejects it).
- **Rejected:** `PATCH {archived: true}`; `DELETE` as "archive".
- **Why:** archiving is a business action with its own rules (409 when already archived), not a field edit; and keeping
  `DELETE` meaning "delete" avoids surprises. `DELETE` is answered with 405 and a hint.

### D17: Archived openings are read-only until restored
- **Chose:** `PATCH` on an archived opening returns 409 "Restore it first".
- **Rejected:** allowing edits while archived.
- **Why:** the brief says archiving only hides an opening; freezing it keeps "archived" meaning one clear thing. Cheap to relax.

### D18: The database refuses new applications on archived openings (migration 008)
- **Chose:** a BEFORE INSERT trigger on `applications` that locks the opening row (`FOR SHARE`) and raises if it is archived.
- **Rejected:** only checking in the (not yet written) create-application endpoint.
- **Why:** same philosophy as D7/D8: the rule holds even if an endpoint forgets it, and it is testable today.
  Inserts only: existing applications of an archived opening stay. Blocking *moves* on archived openings will be in the
  transition code (step 5). Open question: `status = closed` does **not** block applications; the brief only ties that rule to archiving.

### D19: One guarded UPDATE instead of read-then-write
- **Chose:** `UPDATE ... WHERE id = $1 AND archived_at IS NULL RETURNING ...`; only if no row came back do we query to tell 404 from 409.
- **Rejected:** SELECT, check in JavaScript, then UPDATE.
- **Why:** two requests at once cannot both pass the check. Also less code.

### D20: Dynamic PATCH SQL built only from Zod-validated column names
- **Chose:** `SET col = $n` fragments from `Object.keys(body)` after a *strict* Zod schema (unknown keys are 400); values always parameters.
- **Rejected:** one hard-coded UPDATE that overwrites every column (needs the full object, races with other edits), or an ORM.
- **Why:** true partial updates with parameterised values. The column names can only be the four allowed ones. Explainable in one sentence.

### D21: One endpoint for stage changes: `POST /:id/stage {stage}`, one-step rule enforced on the server
- **Chose:** the client names the target stage and the server accepts it only if it is exactly the next stage.
- **Rejected:** an `/advance` endpoint with no body (it can never be asked to skip, so the "skip must be refused with a message"
  requirement would have no way to be demonstrated or tested).
- **Why:** the brief explicitly wants skip attempts refused with an explanation. The bulk action in step 7 will call the same
  `moveToStage` function, so single and bulk moves share one rule set.

### D22: Refusals are 409 Conflict with a stable `code`
- **Chose:** 409 for every "valid request, wrong state" case (skip, backwards, rejected, archived, duplicate), 400 only for malformed input,
  404 for unknown ids, 422 for assigning a non-interviewer.
- **Rejected:** 400 or 422 for everything.
- **Why:** the same request would succeed in another state, which is what 409 means; a `code` field lets the UI and bulk results
  react without parsing English messages.

### D23: Row lock per application (`SELECT ... FOR UPDATE`) instead of optimistic checks
- **Chose:** every action locks the application row (and read-locks its opening), checks the rules on the locked row, then writes.
- **Rejected:** `UPDATE ... WHERE stage = $expected` retry loops; relying on serialisable isolation.
- **Why:** simplest correct thing: concurrent requests on one application queue up, so each one sees the result of the previous.
  Proven by tests (10 identical simultaneous advances -> exactly one wins) and by a mutation: removing the lock made 3 tests fail.

### D24: Timestamps from `clock_timestamp()` taken after the lock
- **Chose:** `stage_entered_at`, `rejected_at` and event `created_at` use `clock_timestamp()` after acquiring the row lock;
  the event gets the exact same value as the row column.
- **Rejected:** the default `now()`.
- **Why:** `now()` is the transaction's *start* time. Two overlapping requests could then write events whose timestamps are in the
  opposite order to the real changes, and the timeline (sorted by time) would show history out of order. Found by reasoning about
  the lock, not from a failing test: no test reproduces it reliably, so treat the test coverage for this as indirect.

### D25: Reject keeps the stage; reinstating clears the flag (D5 in action) and restarts the stall clock
- **Chose:** `rejected_at` set/cleared; `stage` untouched; reinstate sets `stage_entered_at = clock_timestamp()`; reject does not.
- **Why:** the exact stage can't be lost. A reinstated candidate gets a fresh stall period (they were not "sitting" while rejected).

### D26: Edits are limited to four fields and only log real changes
- **Chose:** `PATCH` accepts name, email, source, notes (strict schema); if nothing differs from the stored values nothing is written and
  no event is created. The event lists the field names (`Updated: candidate_name, notes`), not old/new values.
- **Rejected:** logging full before/after values (notes can be long; more schema); logging no-op edits (noise).
- **Why:** keeps the timeline readable and the event table simple. Cost: the timeline cannot show *what* a name used to be. Stated limit.

### D27: Archived openings freeze their applications completely (except edits and panel changes)
- **Chose:** stage change, reject and reinstate on an archived opening return 409; creating applications is refused (code + DB trigger);
  editing candidate details and changing the panel stay allowed.
- **Why:** the brief only requires blocking creation; blocking *transitions* was your instruction. Details and panel are bookkeeping, not pipeline movement.
  Easy to tighten.

### D28: Interviewers see the whole timeline of an application they are on, including other interviewers' feedback
- **Chose:** one timeline for everyone with access.
- **Rejected:** hiding other interviewers' feedback (blind feedback).
- **Why:** the brief makes feedback part of one shared timeline. Blind feedback would be a reasonable later option.

### D29: Feedback endpoint built now (pulled forward from step 6)
- **Chose:** `POST /:id/feedback`, interviewers on the panel only; recruiters cannot post feedback.
- **Why:** it is one route over the same event writer, and the timeline requirement lists it. Recruiter feedback was not requested.

### D30: Add only `interviewer_id` and `cancelled_at` (plus `updated_at`) to `interviews`; no mode/type
- **Chose:** the minimum the requirements justify: who, and cancel-without-delete.
- **Rejected:** a `mode`/`type` column (video, onsite...) and a stored `status` column.
- **Why:** the brief only needs "interviews scheduled this week"; extra columns are extra things to explain. Status is derived from the data so it cannot go stale.

### D31: "Interviewer is on the panel" is a transactional check, not a foreign key
- **Chose:** inside the scheduling transaction (which holds the application row lock) look the interviewer up in `application_panel`.
  Unassigning someone with an *upcoming* interview is refused (409).
- **Rejected:** a composite FK `interviews -> application_panel`.
- **Why:** the FK would also block removing an interviewer after any past/cancelled interview, which is the wrong rule. The role itself
  (interviewer, not recruiter) *is* enforced by a foreign key. Tested, including a schedule-vs-unassign race.
- **Limit:** the guarantee holds for upcoming interviews. A past interview may legitimately refer to someone no longer on the panel.

### D32: Reschedule and cancel keep history in the timeline, in new event types
- **Chose:** `interview_scheduled/rescheduled/cancelled` events (migration 010) with the times in the body; `cancelled_at` on the row.
- **Rejected:** overwriting `scheduled_at` silently; deleting cancelled interviews; a separate interview-history table.
- **Why:** the brief's "history you cannot rewrite" spirit, with no new table. The body is text (with ISO times) rather than structured columns: simpler, but the timeline cannot be queried by interview time.

### D33: Only upcoming interviews can be changed; scheduling needs a future time
- **Chose:** 400 for a past date at schedule/reschedule; 409 `INTERVIEW_PAST` / `INTERVIEW_CANCELLED` when changing one that is over or cancelled.
- **Why:** an interview that already happened is a fact, not a plan. Tests therefore insert past interviews directly with SQL (time cannot be faked through the API).

### D34: Archived opening and rejected application block scheduling and rescheduling, but not cancelling
- **Chose:** schedule/reschedule: 409 on archived opening (as instructed) and on a rejected application (my addition: scheduling for a rejected candidate is meaningless and would inflate the dashboard count).
  Cancel is always allowed for upcoming interviews: it is clean-up.
- **Not done (stated limit):** rejecting a candidate does not auto-cancel their upcoming interviews; the recruiter cancels them. The dashboard step must decide whether to count interviews of rejected applications.

### D35: Feedback left unchanged
- **Chose:** keep step-5 feedback (assigned interviewers only, appended to the immutable timeline, actor taken from the session, strict body schema).
  Added tests that it lands on the right application, cannot be attributed to someone else through the body, and sits in order with interview events.
- **Rejected:** tying feedback to a specific interview, structured scorecards, blind feedback, letting recruiters post feedback.
- **Why:** no requirement asks for them; the brief lists scorecards as a stretch idea.

### D36: CSV export means "open applications", as decided earlier; Hired is included
- **Chose:** export = not rejected AND opening not archived (Hired included). This preserves the rule written in the "Defaults taken" list at the start of this file. Search, opening, stage, source and sort apply; paging and the `rejected` filter do not exist for the export (400), because they would contradict "open".
- **Rejected:** exporting everything with a status column; also excluding Hired.
- **Why:** the brief says "every open application and its current stage". A snapshot of live pipeline work should not contain rejected candidates. Asking for an archived opening by id still exports nothing.

### D37: One bulk endpoint, always 200, one result per application
- **Chose:** `POST /api/applications/bulk {action, ids}` returning `summary` plus `results[]` with `status` = `succeeded` / `refused` / `error`, a `code` and a human `message`.
- **Rejected:** separate `/bulk/advance` and `/bulk/reject` routes (they would collide with `/:id/reject`), all-or-nothing in one transaction, or a 4xx when some candidates are refused.
- **Why:** the brief wants per-candidate success and refusal, not a failed batch. Refusals are normal outcomes, not request errors; the response is the report. Duplicate ids are processed once.

### D38: Bulk advance reuses the single-transition code; stage change was refactored to one function
- **Chose:** `changeStage(applicationId, actorId, pickTarget)` in `pipeline.js` is the only place a stage changes. `moveToStage` (the `/stage` endpoint) passes "the stage you asked for"; `advanceApplication` (bulk) passes "the next stage". Both then go through the same archived / rejected / same / backwards / skip checks, the same row lock, the same event.
- **Rejected:** a second implementation for bulk, or calling the HTTP endpoint from the server.
- **Why:** "a skip can never be possible" is easier to believe when there is one implementation. This changed step-5 code; all step-5 tests still pass, and removing the skip or rejected check now fails both single and bulk tests (mutation checks).

### D39: Each bulk item is its own transaction, processed in order
- **Chose:** a loop awaiting one transaction per application.
- **Rejected:** one transaction for the batch (one refusal would roll back everything), or `Promise.all` (up to 100 simultaneous transactions; order of events unclear).
- **Why:** independence is the requirement; sequential keeps the load and the order predictable. Cost: 100 items = 100 round trips. Fine here.
- **Limit:** 1 to 100 ids per request (the page-size maximum, so "select all on this page" always fits).

### D40: Filters are validated strictly; sorting is a key into a fixed map
- **Chose:** a Zod strict schema (unknown parameter -> 400, bad sort/order/page/page_size -> 400); the sort expression is chosen from `{created_at, updated_at, stage}`; page_size 1-100, default 25.
- **Rejected:** ignoring unknown parameters; passing the sort column through after a regex check.
- **Why:** a typo like `?stage_filter=offer` silently returning everything is worse than an error, and a whitelist is the only approach that is obviously injection-safe.

### D41: Text search = every word must match name or email, with LIKE characters escaped
- **Chose:** split the search on spaces (max 8 words); each word must be found (ILIKE, case-insensitive) in the name or the email; `%` and `_` are escaped.
- **Rejected:** one substring match of the whole string ("lovelace ada" would find nothing); full-text search; trigram index now.
- **Why:** simple, predictable, finds what people type. Known limit: no index can help `%word%`, see schema.md.

### D42: Archived openings stay out of the default list; naming the opening shows them
- **Chose:** keep the step-5 rule: no `job_opening_id` -> archived openings hidden; with it -> shown. No extra "include archived" flag.
- **Why:** the opening page needs its own archived applications; nothing else in the product needs the flag. The filter drop-downs list only non-archived openings.

### D43: A `filter-options` endpoint for the drop-downs
- **Chose:** `GET /api/applications/filter-options` -> `{openings, sources}` scoped to what the viewer can see.
- **Rejected:** reusing `/api/openings` (interviewers get 403 there, by design) or free-text source input.
- **Why:** interviewers need the same filters without gaining any view of openings they are not on; sources come from real data, so the filter matches what exists. Not in your list of endpoints; added because the UI needs it.

### D44: CSV safety in a tiny module with its own tests
- **Chose:** `csv.js`: quote cells with `, " \r \n`; prefix `'` when a cell starts with `= + - @ TAB CR`; CRLF; UTF-8 BOM.
- **Rejected:** a CSV library; escaping only quotes.
- **Why:** 15 lines I can explain, with unit tests plus end-to-end tests that parse the output as a spreadsheet would. Limits: the leading apostrophe changes the stored text of such cells (deliberate), and an email that legitimately starts with `+` also gets one. The BOM is for Excel; some tools show it as an odd first character.
- **Export size:** more than 10,000 matches is refused (422) instead of silently truncated.

### D45: One clock for the dashboard: UTC, weeks start on Monday, months start on the 1st
- **Chose:** all boundaries in UTC; `period` is returned with every dashboard response; both services take `now` as a parameter.
- **Rejected:** the server's local time or the viewer's time zone.
- **Why:** a recruiter in one zone and a server in another would otherwise disagree about "this week". One documented clock makes numbers reproducible and testable. Cost: a recruiter far from UTC sees weeks that start at an odd local hour.

### D46: KPI definitions as instructed, with the edge cases I had to decide
- **Open positions** = not archived (as instructed). A *closed* but not archived opening counts too. Flip: add `AND status = 'open'`.
- **Active applications** = not rejected, opening not archived (as instructed), so Hired counts. This differs from my very first default (which excluded Hired); the instruction replaced it.
- **Interviews this week** = real, not cancelled interview rows scheduled in the Monday-Sunday week, **including earlier-this-week interviews that already happened**; "scheduled this week" read as "scheduled for this week". The brief listed "past" interviews as excluded; I read that as past *weeks*. Flip: add `AND i.scheduled_at >= now`.
- Interviews of a **rejected application or an archived opening are not counted** (answering the open question left in D34): nothing will happen with them.

### D47: A hire is "moved to Hired this month, and still hired and not rejected"
- **Chose:** `EXISTS` on the `stage_changed -> hired` event inside the month, plus `stage = 'hired' AND rejected_at IS NULL` now.
- **Rejected:** counting by `stage = 'hired'` and `stage_entered_at` (it is reset on reinstatement, so a reinstated hire from last month would look like this month's); counting events without checking the current state (a hire later rejected would still count); a JOIN (double counts).
- **Why:** the event is the proof of *when*; the current row is the proof it is *still true*. A hire later rejected is not a successful hire; one that was rejected then reinstated is. Archived openings are included on purpose. Tested with 10 cases, including month boundaries and a duplicate event.

### D48: The 13-week trend counts every application received, and zero weeks come from `generate_series`
- **Chose:** a generated list of 13 Monday starts LEFT JOINed to applications by `created_at`; rejected and archived-opening applications count.
- **Rejected:** grouping applications and filling gaps in JavaScript; counting only active applications.
- **Why:** "applications received per week" is a statement about the past, not about their present state, and gaps are easier to get right in SQL.

### D49: Stalled means strictly more than 240 hours; Hired is not excluded
- **Chose:** `stage_entered_at < now - 240 hours`; eligibility exactly as instructed (not rejected, opening not archived). `days_stalled` = whole days elapsed.
- **Rejected:** `>=`; a calendar-day interval (`interval '10 days'` shifts around daylight saving in the session's zone); excluding Hired.
- **Why:** the brief says "more than ten days". 240 hours avoids calendar surprises. **Open point (resolved in D54):** a candidate who is Hired for 10+ days also raised an alert, because the eligibility list given had no such exclusion.
- **Later reversed:** the "Hired is not excluded" part, see D54.

### D50: Dismissals copy `stage_entered_at` inside SQL (a bug found by the browser walkthrough)
- **What happened:** the first version read `stage_entered_at` into JavaScript and inserted it back. JavaScript dates have millisecond precision, PostgreSQL's value had microseconds, so the stored copy never equalled the application's value: Dismiss answered 200, but the alert stayed and the badge did not drop. All 277 tests passed because the fixtures used whole-millisecond timestamps.
- **Fix:** `INSERT ... SELECT a.stage_entered_at` runs entirely in PostgreSQL. Two regression tests use a microsecond timestamp and a real `clock_timestamp()` value; they fail on the old code (checked by putting the old code back).
- **Later reversed:** yes. This replaces the first implementation of `dismissAlert`.
- **Lesson recorded:** never round-trip a timestamp that is later compared for equality through JavaScript. (The same truncation exists, harmlessly, where an event's `created_at` is copied from `stage_entered_at`; nothing compares those for equality.)

### D51: Dismissal is global, has no timeline event, and cannot be undone
- **Chose:** one row per (application, stage entry) hides the alert for every recruiter; `dismissed_by` and `dismissed_at` are kept; no un-dismiss, no delete.
- **Rejected:** per-recruiter dismissals; a timeline event per dismissal (the event table would need another type and migration for something the brief does not ask to show on the timeline).
- **Why:** the brief says "a recruiter can dismiss an alert for a specific application" and that it returns after a stage change. Repeating a dismissal is safe (200, `already_dismissed: true`); dismissing when there is no alert is a 409.

### D52: Recruiter guard on each dashboard route, not on the router
- **Chose:** `recruiterOnly` as the first handler of each of the four routes.
- **Rejected:** `router.use(requireRole('recruiter'))` in a router mounted at `/api`.
- **Why:** the router-wide version intercepted every `/api` request registered after it (404 handler, test routes) and turned them into 401/403. Four older tests failed immediately, which is how I found it.

### D53: The alert badge polls a cheap count endpoint every 60 seconds
- **Chose:** `GET /api/alerts/count`, loaded on sign-in, every 60 s, and right after a dismissal.
- **Rejected:** websockets; computing the count from the full list on every poll.
- **Why:** an application becomes stalled just by the clock passing, so something must ask again; a count is cheap. Worst case the badge is a minute behind.

### D54: Hired applications never raise stalled alerts (reverses part of D49)
- **Chose:** add `a.stage <> 'hired'` to the one shared eligibility condition used by the list, the count and the dismissal check.
- **Rejected:** keeping Hired eligible (literal reading of "any application ... more than ten days").
- **Why:** found in the pre-deployment review: a stalled Hired candidate raised an alert after 10 days (confirmed with a probe before changing anything). Hired is the end of the pipeline; there is no next step to chase, so
  every hired candidate would turn into a permanent alert nobody can act on. An application that reaches Hired loses its alert at once; reinstated Hired candidates stay excluded; dismissing one is a 409. Three regression tests fail without the condition.
- **Later reversed:** yes, part of D49 (I had followed the literal eligibility list; the final review corrected it).

### D55: Production hardening found by simulating Render locally (NODE_ENV, dev dependencies, pool errors)
- **`NODE_ENV=production` is now set in `render.yaml`.** Before, nothing set it, so every production-only safeguard (Secure cookie, mandatory `SESSION_SECRET`, mandatory `SEED_PASSWORD`, mandatory `DATABASE_URL`) would have stayed off on Render.
- **The client build installs its dev dependencies explicitly** (`install:all` uses `--include=dev` for the client). With `NODE_ENV=production`, plain `npm install` skips them and `vite build` failed with `vite: not found` (reproduced in a copy of the repo).
- **The database pool has an `error` listener.** Neon closes idle connections when it suspends; without a listener `pg` re-throws that as an uncaught exception. Reproduced: killing the idle connections of the running server crashed the old code and left the new code serving.
- **`DATABASE_URL` missing in production is a clear startup error** instead of a silent fallback to localhost. `DATABASE_SSL=verify` was added as an optional strict mode (`true` stays the default because it works with Neon without extra setup).
- **Why recorded here:** these are the kind of failure that only appears on the host; I preferred to reproduce each one locally rather than discover it in the Render log.

### D56: Demo accounts are created by the start command from environment variables, not by an endpoint
- **Chose:** `npm run start:render` = migrate, then `seed:if-enabled` (runs only when `SEED_DEMO_USERS=true`), then start. The password comes from `SEED_PASSWORD`; production refuses a missing, short (< 10) or well-known development password; the script never prints the password.
- **Rejected:** a public `/seed` or `/admin` endpoint; committing production credentials; running the seed by hand (the free Render plan has no shell).
- **Why:** nothing network-reachable can create accounts; the credential lives only in the Render dashboard; repeating the seed is safe (it updates, never duplicates, never changes roles). Tested by running the real script as a subprocess in production mode.
- **Limit:** with the flag left on, every restart resets the five passwords to `SEED_PASSWORD` (documented in deployment.md).

### D57: Neon: use the direct (non-pooled) connection string
- **Chose:** instruct the direct string. **Why:** the migration runner holds a session-level advisory lock (D9); a transaction-pooling proxy can run the lock and unlock on different server connections. One small server does not need pooling.

### D58: Demo data is a separate, opt-in script behind its own flag, run after the user seed
- **Chose:** `SEED_DEMO_DATA=true`; `seed:demo-data` refuses (exit 1) without it, `seed:demo-data:if-enabled` skips quietly (exit 0). The start command is `migrate -> seed:if-enabled -> seed:demo-data:if-enabled -> start`.
- **Rejected:** folding the data into the user seed; seeding whenever the database is empty; an admin endpoint.
- **Why:** users and content are different decisions (the demo accounts may be wanted without sample data); an explicit flag cannot fire by accident; and an endpoint would be a hole. Missing users fail the start with a clear message and write nothing (tested on a fresh database).

### D59: The seed only ever inserts, and identifies its rows by natural keys
- **Chose:** candidates by `(opening, email at @candidates.demo.test)` using the existing unique index; openings by `(title, department, demo recruiter)`. If a candidate exists, it and its whole history are skipped.
- **Rejected:** a marker column or table (a migration for test data); upsert/refresh of existing rows; deleting and re-creating demo rows.
- **Why:** "never delete, never reset" is easiest to guarantee when the code has no UPDATE or DELETE for existing data. Side effect that I want: a real user's change to a demo candidate (rejecting, moving a stage) survives a re-seed (tested).
- **Limit:** an opening someone else already created with the same title, department *and* creator would be reused; practically impossible for these titles.

### D60: Backdated rows are written directly, but replayed through the real rules first
- **Chose:** explicit INSERTs with past timestamps (the services always stamp "now", so they cannot produce history), after replaying each candidate's script in time order with `nextStage` and the real checks (no skipping, no stage change while rejected, interviewers must be on the panel, no future events, interviews must end up upcoming/past/cancelled as planned).
- **Rejected:** calling the services and then UPDATE-ing timestamps; disabling triggers/constraints for the seed.
- **Why:** an inconsistent demo would be embarrassing and the immutable event table cannot be corrected afterwards. Every constraint and trigger stays on, so the database is a second check. Mutation check: a plan that skips a stage makes the seed fail before writing anything.

### D61: All dates are relative to the database clock and to the dashboard's own UTC boundaries
- **Chose:** `now` = database `clock_timestamp()`; "this month", "this week" moments are interpolated between the dashboard's `month_start`/`week_start` and now (or `week_end`), so they are always inside the right period, even on the first minute of a month or on a Sunday night. Hires this month are built backwards from the hire time so the history before them stays chronological.
- **Rejected:** fixed calendar dates; offsets like "3 days ago" for things that must be inside the current week or month (they would fall outside on a Monday or on the 1st).
- **Limit:** the dates freeze at the first run; they age like real data (D62).

### D62: Demo numbers age, and the only refresh is a fresh database
- **Chose:** accept that "interviews this week" and "hires this month" fall to 0 once the week or month ends, and document it (seed shortly before submitting).
- **Rejected:** re-dating demo rows on every start (needs UPDATEs on existing rows and on immutable events, which the design forbids) or a refresh that deletes.
- **Why:** consistent with "never delete or reset". Cost: a reviewer opening the demo weeks later sees fewer current-period numbers.

### D63: Put the Neon database in the same region as the Render service
- **Chose:** a new Neon project in AWS US West 2 (Oregon), next to the Render web service (Oregon), and the same schema and demo data seeded again.
- **Rejected:** keeping the Singapore database and tuning queries first; adding a connection pooler; moving Render instead (the free plan region is fixed per service).
- **Why:** API calls took 3-15 seconds. Every request makes at least four sequential database round trips (session lookup, user lookup, the handler's queries, the session update), so each trip across the Pacific was multiplied. After the move the same calls took about 0.3-0.9 s. **Later reversed:** my first explanation was wrong (I blamed Render's cold start and the local dev proxy); the region mismatch only became clear after comparing both regions in the dashboards.
- **Cost:** the demo data had to be seeded again (D62 applies from the new seed date). Query tuning (pool options, skipping the session touch, running independent queries together) is left as a documented next step.

### D64: Plain CSS with design tokens for the restyle, no UI library
- **Chose:** one stylesheet using CSS variables (colours, type scale, spacing, radius), a small set of shared React components (badges, avatar, page header, icons), and a mobile card layout for the applications table.
- **Rejected:** Tailwind, a component library (MUI, shadcn), or restyling each page separately.
- **Why:** no new dependency or build step to explain; one place to change the look. The first theme was indigo, which looked generic, so it was changed to a dark green sidebar with a green accent in a single edit of the variables.

### D65: Interviewers go straight to "My applications"
- **Chose:** the home route redirects interviewers to the applications list, and the sidebar shows no separate Home link for them; I also removed the "API health" debug line left over from the scaffold.
- **Rejected:** keeping a welcome page with nothing on it, or building a separate interviewer dashboard.
- **Why:** an interviewer's only job here is their own assigned candidates, and the server already limits what they can see. Less code and nothing to explain beyond the redirect.
