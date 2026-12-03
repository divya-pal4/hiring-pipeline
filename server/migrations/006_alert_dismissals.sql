-- A recruiter dismisses the stalled alert for an application.
-- The dismissal is tied to stage_entered_at (a copy of applications.stage_entered_at at dismissal time).
-- If the application later advances (or is reinstated) its stage_entered_at changes, the old
-- dismissal no longer matches, and the alert returns once it stalls again.
CREATE TABLE alert_dismissals (
  application_id   BIGINT      NOT NULL REFERENCES applications (id) ON DELETE RESTRICT,
  stage_entered_at TIMESTAMPTZ NOT NULL,
  stage            TEXT        NOT NULL CHECK (stage IN ('applied', 'screening', 'interview', 'offer', 'hired')),
  dismissed_by     BIGINT      NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  dismissed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, stage_entered_at)
);
