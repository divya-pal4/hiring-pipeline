-- Step 6. The step-2 `interviews` table only knew (application, time, creator). Scheduling needs:
--   * interviewer_id : who conducts it. Pinned to role 'interviewer' by a composite foreign key (same trick as
--                      application_panel), so the database itself refuses a recruiter here.
--                      NOT NULL: this fails loudly if rows already exist, which is safe because nothing could write
--                      to this table before this step.
--   * cancelled_at   : cancelling keeps the row (history); null = not cancelled.
--   * updated_at     : maintained by the shared trigger.
-- No "mode / type" column: not required by the brief, so not added.
-- "Interviewer must be on the application's panel" is checked by the server inside the same transaction that
-- locks the application (a foreign key to application_panel would block removing an interviewer after any
-- past or cancelled interview, which is the wrong rule).
ALTER TABLE interviews
  ADD COLUMN interviewer_id   BIGINT      NOT NULL,
  ADD COLUMN interviewer_role TEXT        NOT NULL DEFAULT 'interviewer' CHECK (interviewer_role = 'interviewer'),
  ADD COLUMN cancelled_at     TIMESTAMPTZ,
  ADD COLUMN updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD CONSTRAINT interviews_interviewer_fkey
    FOREIGN KEY (interviewer_id, interviewer_role) REFERENCES users (id, role) ON DELETE RESTRICT;

CREATE TRIGGER interviews_set_updated_at
  BEFORE UPDATE ON interviews
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX interviews_interviewer_idx ON interviews (interviewer_id, scheduled_at);

-- Timeline entries for interview actions (history of reschedules and cancellations is kept there, since the
-- interviews row itself only holds the current state).
--   interview_scheduled / interview_rescheduled / interview_cancelled
--   subject_user_id = the interviewer, body = what happened, including the times (ISO 8601).
ALTER TABLE application_events DROP CONSTRAINT application_events_event_type_check;
ALTER TABLE application_events ADD CONSTRAINT application_events_event_type_check CHECK (
  event_type IN ('created', 'stage_changed', 'rejected', 'reinstated', 'feedback',
                 'details_updated', 'panel_assigned', 'panel_unassigned',
                 'interview_scheduled', 'interview_rescheduled', 'interview_cancelled')
);

ALTER TABLE application_events DROP CONSTRAINT application_events_shape;
ALTER TABLE application_events ADD CONSTRAINT application_events_shape CHECK (
  (event_type = 'created'
     AND from_stage IS NULL AND to_stage IS NOT NULL AND body IS NULL AND subject_user_id IS NULL)
  OR (event_type = 'stage_changed'
     AND from_stage IS NOT NULL AND to_stage IS NOT NULL AND body IS NULL AND subject_user_id IS NULL
     AND array_position(ARRAY['applied','screening','interview','offer','hired'], to_stage)
       = array_position(ARRAY['applied','screening','interview','offer','hired'], from_stage) + 1)
  OR (event_type = 'rejected'
     AND from_stage IS NOT NULL AND to_stage IS NULL AND body IS NULL AND subject_user_id IS NULL)
  OR (event_type = 'reinstated'
     AND from_stage IS NULL AND to_stage IS NOT NULL AND body IS NULL AND subject_user_id IS NULL)
  OR (event_type = 'feedback'
     AND from_stage IS NULL AND to_stage IS NULL AND body IS NOT NULL AND btrim(body) <> ''
     AND subject_user_id IS NULL)
  OR (event_type = 'details_updated'
     AND from_stage IS NULL AND to_stage IS NULL AND body IS NOT NULL AND btrim(body) <> ''
     AND subject_user_id IS NULL)
  OR (event_type IN ('panel_assigned', 'panel_unassigned')
     AND from_stage IS NULL AND to_stage IS NULL AND body IS NULL AND subject_user_id IS NOT NULL)
  -- new in 010
  OR (event_type IN ('interview_scheduled', 'interview_rescheduled', 'interview_cancelled')
     AND from_stage IS NULL AND to_stage IS NULL AND body IS NOT NULL AND btrim(body) <> ''
     AND subject_user_id IS NOT NULL)
);
