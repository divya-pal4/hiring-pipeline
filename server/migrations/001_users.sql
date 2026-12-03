-- Accounts. Two roles only; the CHECK keeps junk roles out of the table.
CREATE TABLE users (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email         TEXT        NOT NULL CHECK (btrim(email) <> ''),
  password_hash TEXT        NOT NULL,
  name          TEXT        NOT NULL CHECK (btrim(name) <> ''),
  role          TEXT        NOT NULL CHECK (role IN ('recruiter', 'interviewer')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Lets other tables reference (id, role) so the DB itself can prove "this user is an interviewer".
  CONSTRAINT users_id_role_key UNIQUE (id, role)
);

-- Emails are unique ignoring case: Ana@x.com and ana@x.com are the same person.
CREATE UNIQUE INDEX users_email_lower_key ON users (LOWER(email));
