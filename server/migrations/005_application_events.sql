-- Append-only history of an application. Feedback lives here too, so the timeline is one query.
--
-- Column usage per event_type (enforced by the CHECK below):
--   created       to_stage = starting stage
--   stage_changed from_stage -> to_stage, exactly one step forward
--   rejected      from_stage = the stage it was rejected from
--   reinstated    to_stage   = the stage it was restored to
--   feedback      body = the interviewer's text
CREATE TABLE application_events (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application_id BIGINT      NOT NULL REFERENCES applications (id) ON DELETE RESTRICT,
  event_type     TEXT        NOT NULL
                 CHECK (event_type IN ('created', 'stage_changed', 'rejected', 'reinstated', 'feedback')),
  actor_id       BIGINT      NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  from_stage     TEXT CHECK (from_stage IN ('applied', 'screening', 'interview', 'offer', 'hired')),
  to_stage       TEXT CHECK (to_stage   IN ('applied', 'screening', 'interview', 'offer', 'hired')),
  body           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT application_events_shape CHECK (
    (event_type = 'created'
       AND from_stage IS NULL AND to_stage IS NOT NULL AND body IS NULL)
    OR (event_type = 'stage_changed'
       AND from_stage IS NOT NULL AND to_stage IS NOT NULL AND body IS NULL
       -- one step forward only; a second safety net behind the application code
       AND array_position(ARRAY['applied','screening','interview','offer','hired'], to_stage)
         = array_position(ARRAY['applied','screening','interview','offer','hired'], from_stage) + 1)
    OR (event_type = 'rejected'
       AND from_stage IS NOT NULL AND to_stage IS NULL AND body IS NULL)
    OR (event_type = 'reinstated'
       AND from_stage IS NULL AND to_stage IS NOT NULL AND body IS NULL)
    OR (event_type = 'feedback'
       AND from_stage IS NULL AND to_stage IS NULL AND body IS NOT NULL AND btrim(body) <> '')
  )
);

-- The timeline query: all events for one application, oldest first.
CREATE INDEX application_events_timeline_idx ON application_events (application_id, created_at, id);

-- Immutability: nobody (including recruiters, including our own code) can rewrite history.
CREATE FUNCTION application_events_block_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'application_events is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER application_events_no_update_delete
  BEFORE UPDATE OR DELETE ON application_events
  FOR EACH ROW EXECUTE FUNCTION application_events_block_change();

CREATE TRIGGER application_events_no_truncate
  BEFORE TRUNCATE ON application_events
  FOR EACH STATEMENT EXECUTE FUNCTION application_events_block_change();
