-- Shared helper: keeps updated_at honest even if application code forgets to set it.
CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- status (open/closed) and archived_at are independent: closing stops hiring,
-- archiving hides the opening from default views. Neither deletes anything.
CREATE TABLE job_openings (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title       TEXT        NOT NULL CHECK (btrim(title) <> ''),
  department  TEXT        NOT NULL CHECK (btrim(department) <> ''),
  description TEXT        NOT NULL DEFAULT '',
  status      TEXT        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  archived_at TIMESTAMPTZ,
  created_by  BIGINT      NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER job_openings_set_updated_at
  BEFORE UPDATE ON job_openings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX job_openings_status_idx ON job_openings (status) WHERE archived_at IS NULL;
