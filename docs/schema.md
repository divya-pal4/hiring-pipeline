# Schema

Answer each of these, in your own words.

- Table by table: what columns and types does each one have?
- Which relationships are one-to-many, and which are many-to-many?
- Which constraints are enforced by the database, and which by application code — and why did you draw the line there?
- What did you deliberately denormalise?
- What would break first if this had 100x the data?

---

# Answers (migrations `server/migrations/001`–`007`)

Plain numbered SQL files, applied in order by `server/src/migrate.js`. Applied files are recorded
in `schema_migrations` (name, checksum, applied_at). Re-running is a no-op; editing an applied file
is refused (add a new numbered file instead). The runner only adds, it never drops data.

## ER diagram

```mermaid
erDiagram
  users ||--o{ job_openings : "created_by"
  users ||--o{ applications : "created_by"
  job_openings ||--o{ applications : "has"
  applications ||--o{ application_panel : "panel"
  users ||--o{ application_panel : "interviewer (role=interviewer only)"
  applications ||--o{ application_events : "timeline"
  users ||--o{ application_events : "actor"
  applications ||--o{ interviews : "scheduled"
  applications ||--o{ alert_dismissals : "dismissed"
  users ||--o{ alert_dismissals : "dismissed_by"
  users ||--o{ interviews : "created_by"
```

## Tables

All ids are `BIGINT GENERATED ALWAYS AS IDENTITY`; all timestamps are `TIMESTAMPTZ`.
All foreign keys are `ON DELETE RESTRICT`: nothing is ever cascaded away.

### users — accounts
| Column | Type | Notes |
|---|---|---|
| id | bigint PK | |
| email | text | unique via `users_email_lower_key` on `LOWER(email)` |
| password_hash | text | bcrypt hash, never the password |
| name | text | non-blank |
| role | text | CHECK `recruiter` or `interviewer` |
| created_at | timestamptz | |

Also `UNIQUE (id, role)`, which exists only so `application_panel` can reference it (see below).

### job_openings — a position being hired for
| Column | Type | Notes |
|---|---|---|
| title, department | text | non-blank |
| description | text | default empty |
| status | text | CHECK `open` / `closed` |
| archived_at | timestamptz null | set = archived (hidden from default views); null = visible. Independent of status |
| created_by | bigint FK users | |
| created_at, updated_at | timestamptz | `updated_at` maintained by a trigger |

### applications — one candidate in one opening
| Column | Type | Notes |
|---|---|---|
| job_opening_id | bigint FK job_openings | every application belongs to exactly one opening |
| candidate_name, candidate_email | text | non-blank |
| source | text | free text (default `other`) so new sources need no migration |
| notes | text | |
| stage | text | CHECK `applied, screening, interview, offer, hired` |
| rejected_at | timestamptz null | null = live; set = rejected. **Rejected is not a stage** |
| stage_entered_at | timestamptz | when it entered the current stage (or was reinstated); drives stall alerts |
| created_by, created_at, updated_at | | `updated_at` trigger-maintained |

Unique: `(job_opening_id, LOWER(candidate_email))`: one application per candidate per opening.

### application_panel — interview panel (many-to-many)
`PRIMARY KEY (application_id, interviewer_id)` plus `assigned_by`, `assigned_at`.
`interviewer_role` is a column fixed to `'interviewer'` by CHECK, and the foreign key
`(interviewer_id, interviewer_role) → users(id, role)` means the database itself refuses a recruiter.
Side effect: a user who is on a panel cannot be changed to recruiter.

### application_events — append-only timeline
| Column | Notes |
|---|---|
| application_id, actor_id | FKs |
| event_type | `created`, `stage_changed`, `rejected`, `reinstated`, `feedback` |
| from_stage, to_stage | nullable stage values (same CHECK as applications.stage) |
| body | feedback text |
| created_at | |

Which columns each type must fill is enforced by one CHECK (`application_events_shape`):
- `created`: `to_stage` only.
- `stage_changed`: `from_stage` and `to_stage`, and `to_stage` must be exactly one step after `from_stage`.
- `rejected`: `from_stage` = the stage it was rejected from.
- `reinstated`: `to_stage` = the stage restored.
- `feedback`: non-blank `body` only.

### interviews — minimal scheduling
`application_id`, `scheduled_at`, `created_by`, `created_at`. The dashboard counts rows whose
`scheduled_at` falls in the current week.

### alert_dismissals — stalled-alert dismissals
`PRIMARY KEY (application_id, stage_entered_at)`, plus `stage`, `dismissed_by`, `dismissed_at`.
An alert is hidden only if a dismissal exists whose `stage_entered_at` equals the application's
current one. Advancing (or reinstating) changes `stage_entered_at`, so the old dismissal stops matching
and the alert can return.

### session — connect-pg-simple
`sid` (PK), `sess` json, `expire` timestamp(6), index on `expire`. Same layout as the library's own
`table.sql` (minus the obsolete `WITH (OIDS)`).

## Indexes
- `users_email_lower_key`, `applications_opening_email_key`: uniqueness (above).
- `applications (job_opening_id, stage)`, `(stage)`, `(source)`, `(created_at DESC)`, `(updated_at DESC)`: list filters and sorts.
- `applications (stage_entered_at) WHERE rejected_at IS NULL`: partial index for stall alerts.
- `application_panel (interviewer_id)`: "my applications" (the primary key already covers the other direction).
- `application_events (application_id, created_at, id)`: the timeline query.
- `interviews (scheduled_at)`, `(application_id)`; `job_openings (status) WHERE archived_at IS NULL`.

## Append-only events
Triggers on `application_events` raise an exception on `UPDATE` and `DELETE` (per row) and on
`TRUNCATE` (per statement). Because every foreign key is `RESTRICT`, deleting an application (or user)
that has history also fails, so history cannot be removed indirectly either. Corrections are made by
adding a new event, never by editing an old one. Honest limit: a database superuser/owner could drop
the trigger; the app's DB role should not be able to, and the migration files show the intent.

## Answers to the stub questions
- **One-to-many:** users→job_openings, job_openings→applications, applications→events,
  applications→interviews, applications→dismissals. **Many-to-many:** applications↔interviewers via `application_panel`.
- **In the database:** uniqueness (email, one application per candidate per opening, one panel seat),
  allowed values (roles, status, stages, event types), event shape, one-step stage events, interviewer-only panel,
  no delete of referenced rows, append-only events. **In application code:** who may do what
  (permissions), whether a move is legal *given the current state* (e.g. reject an already-rejected
  application), search/sort whitelists, stall calculation. The line: if a rule can be checked from one
  row or its direct relatives, the DB enforces it; rules needing the caller's identity or business
  workflow live in the server.
- **Denormalised:** `applications.stage`, `rejected_at` and `stage_entered_at` duplicate what the event
  log implies, so lists, filters and stall alerts are single-table queries instead of replaying history.
- **Breaks first at 100x:** the `ILIKE '%text%'` name/email search (it cannot use a normal index; would need `pg_trgm`),
  and `OFFSET` pagination on deep pages. Dashboard aggregates would still be fine with the indexes above.

---

## Update: migration 009 (step 5): more timeline event types

`application_events` gained one nullable column and three event types. The table stays append-only (the migration
only changes constraints and adds a column; it never updates a row).

| event_type | columns used | meaning |
|---|---|---|
| created | to_stage | application created (always `applied`) |
| stage_changed | from_stage, to_stage | exactly one step forward (CHECK) |
| rejected | from_stage | the stage it was in when rejected |
| reinstated | to_stage | the stage restored (= the stage it was rejected from) |
| feedback | body | interviewer feedback |
| **details_updated** | body | `Updated: candidate_name, notes` (names the fields, not the values) |
| **panel_assigned** / **panel_unassigned** | **subject_user_id** | which interviewer was added or removed |

`subject_user_id` (FK users, RESTRICT) is required for the two panel types and forbidden for all others; the single
`application_events_shape` CHECK enforces every combination. `actor_id` is always the person who did it.

Timestamps note: event rows and `stage_entered_at` / `rejected_at` are written with `clock_timestamp()` *after* the
application row is locked (not `now()`, which is the transaction's start time), so for one application the timestamps
always follow the real order of changes even when requests overlap. The timeline sorts by `(created_at, id)`.

Derived rules in `applications`: rejected = `rejected_at IS NOT NULL`; the "application date" is `created_at`.

---

## Update: migration 010 (step 6): interview scheduling

The step-2 `interviews` table only had `application_id`, `scheduled_at`, `created_by`, `created_at`. It had no interviewer, no
type/mode and no way to cancel. Migration 010 adds only what the requirements need:

| Column | Type | Purpose |
|---|---|---|
| interviewer_id | bigint NOT NULL | who conducts the interview |
| interviewer_role | text, CHECK = 'interviewer' | with a composite FK `(interviewer_id, interviewer_role) -> users(id, role)`: a recruiter cannot be an interviewer, enforced by the database (same technique as `application_panel`) |
| cancelled_at | timestamptz null | cancelling keeps the row; null = not cancelled |
| updated_at | timestamptz | set by the shared trigger |

- **Not added:** an interview "type/mode" column. The brief does not ask for one.
- **Status is derived, not stored:** `cancelled_at` set -> `cancelled`; else `scheduled_at > now()` -> `upcoming`; else `past`. A stored status could disagree with the clock.
- **Why no foreign key to `application_panel`:** it would also block removing an interviewer after any past or cancelled interview. "On the panel" is checked by the server inside the transaction that locks the application, and removing an interviewer who still has an *upcoming* interview is refused (409).
- **Timeline:** three new event types `interview_scheduled`, `interview_rescheduled`, `interview_cancelled`. The CHECK requires `subject_user_id` (the interviewer) and a non-blank `body` (the text, with ISO times, e.g. `Interview rescheduled from <old> to <new>`). That is where reschedule/cancel *history* lives: the `interviews` row only holds the current state.
- Index `interviews (interviewer_id, scheduled_at)` added; the step-2 indexes remain.
- The step-2 test "interviews require an existing application" had to be updated to pass an interviewer, because `interviewer_id` is now NOT NULL. The assertion (foreign key failure on the application) is unchanged.

---

## Update: step 7 (search, bulk, export): no schema change

No migration was needed. How the existing indexes serve the new queries:
- filters by opening / stage / source and the sorts on `created_at`, `updated_at`: the step-2 indexes on `applications` (`(job_opening_id, stage)`, `(stage)`, `(source)`, `(created_at DESC)`, `(updated_at DESC)`).
- the interviewer's scope: `application_panel` primary key / `(interviewer_id)` index.
- sort by stage uses `array_position(...)` (pipeline order). It is computed per row and cannot use an index; fine at this size.
- source matching is `LOWER(source) = LOWER($n)`, which does not use the plain `source` index.
- **text search is `ILIKE '%word%'` on name and email and cannot use a normal index**: it scans the matching rows. This is the first thing to fix at scale: the `pg_trgm` extension with GIN indexes on `candidate_name` and `candidate_email` (not added now: it needs the extension on the host and the data is small).
- `OFFSET` paging gets slower on very deep pages; keyset paging would be the fix, not needed for this size.

---

## Update: step 8 (dashboard and alerts): no schema change

`alert_dismissals(application_id, stage_entered_at, stage, dismissed_by, dismissed_at)` with `PRIMARY KEY (application_id, stage_entered_at)` (migration 006) is used as designed.
- Dismissals are **append-only by convention**: nothing in the application updates or deletes them, and there is no endpoint that could. (Unlike `application_events`, there is no trigger; they are not part of the immutable-history requirement.)
- A dismissal is global (any recruiter's dismissal hides the alert for all recruiters); `dismissed_by` records who.
- The `stage` column is a readable copy; matching uses `stage_entered_at`.
- **Precision matters.** `stage_entered_at` is `timestamptz` with *microseconds*; a JavaScript `Date` keeps only milliseconds. The dismissal is therefore copied with `INSERT ... SELECT a.stage_entered_at` inside PostgreSQL. Reading it into JS and writing it back would store a rounded value that never equals the application's value again.
- Indexes used: `applications_stalled_idx (stage_entered_at) WHERE rejected_at IS NULL` serves the stall filter; the dismissal primary key serves the NOT EXISTS check; `application_events_timeline_idx (application_id, created_at, id)` serves the hires check; `interviews_scheduled_at_idx` serves the weekly interview count.
- The hires KPI relies on the `stage_changed` event (to_stage = 'hired') being the only way to reach Hired, which the one-step rule guarantees.

---

## Update: demo-data seed (no schema change)
Demo candidates are recognised by their email domain (`@candidates.demo.test`) and the existing unique index `(job_opening_id, LOWER(candidate_email))`, which also makes the seed repeatable (`ON CONFLICT DO NOTHING`). Nothing new is stored to mark them.
The seed writes rows in their final state with explicit `created_at` / `stage_entered_at` / `updated_at`, so (unlike real transitions) `updated_at` is the time of the last timeline event rather than the time of the insert. Every constraint and trigger is active during the seed.
