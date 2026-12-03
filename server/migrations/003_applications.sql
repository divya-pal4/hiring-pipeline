-- One row per candidate per opening.
-- "Rejected" is NOT a stage: a rejected application keeps its stage and gets rejected_at set.
-- Reinstating just clears rejected_at, so the exact previous stage is preserved by construction.
CREATE TABLE applications (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_opening_id   BIGINT      NOT NULL REFERENCES job_openings (id) ON DELETE RESTRICT,
  candidate_name   TEXT        NOT NULL CHECK (btrim(candidate_name) <> ''),
  candidate_email  TEXT        NOT NULL CHECK (btrim(candidate_email) <> ''),
  source           TEXT        NOT NULL DEFAULT 'other' CHECK (btrim(source) <> ''),
  notes            TEXT        NOT NULL DEFAULT '',
  stage            TEXT        NOT NULL DEFAULT 'applied'
                   CHECK (stage IN ('applied', 'screening', 'interview', 'offer', 'hired')),
  rejected_at      TIMESTAMPTZ,
  -- Denormalised on purpose: when the application entered its current stage (or was reinstated).
  -- Drives the "stalled > 10 days" alerts without scanning the event log on every request.
  stage_entered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by       BIGINT      NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A candidate can apply to a given opening only once (case-insensitive email).
CREATE UNIQUE INDEX applications_opening_email_key
  ON applications (job_opening_id, LOWER(candidate_email));

CREATE TRIGGER applications_set_updated_at
  BEFORE UPDATE ON applications
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Listing / filtering / sorting (goal 6) and the opening detail page.
CREATE INDEX applications_opening_stage_idx ON applications (job_opening_id, stage);
CREATE INDEX applications_stage_idx         ON applications (stage);
CREATE INDEX applications_source_idx        ON applications (source);
CREATE INDEX applications_created_at_idx    ON applications (created_at DESC);
CREATE INDEX applications_updated_at_idx    ON applications (updated_at DESC);
-- Stalled alerts only look at live (not rejected) applications.
CREATE INDEX applications_stalled_idx ON applications (stage_entered_at) WHERE rejected_at IS NULL;
