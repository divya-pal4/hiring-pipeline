-- Interview panel: many-to-many between applications and interviewer users.
-- interviewer_role is pinned to 'interviewer' and the composite foreign key points at
-- users(id, role), so the database itself refuses to put a recruiter on a panel.
CREATE TABLE application_panel (
  application_id   BIGINT      NOT NULL REFERENCES applications (id) ON DELETE RESTRICT,
  interviewer_id   BIGINT      NOT NULL,
  interviewer_role TEXT        NOT NULL DEFAULT 'interviewer' CHECK (interviewer_role = 'interviewer'),
  assigned_by      BIGINT      NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  assigned_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, interviewer_id),
  FOREIGN KEY (interviewer_id, interviewer_role) REFERENCES users (id, role) ON DELETE RESTRICT
);

-- "Every application I am on the panel for" (the interviewer's list).
CREATE INDEX application_panel_interviewer_idx ON application_panel (interviewer_id);

-- Minimal scheduling: just "an interview happens at this time". Feeds the dashboard count.
CREATE TABLE interviews (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application_id BIGINT      NOT NULL REFERENCES applications (id) ON DELETE RESTRICT,
  scheduled_at   TIMESTAMPTZ NOT NULL,
  created_by     BIGINT      NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX interviews_scheduled_at_idx ON interviews (scheduled_at);
CREATE INDEX interviews_application_idx  ON interviews (application_id);
