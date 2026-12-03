-- Rule from the brief's openings goal: archiving hides an opening, so nobody should add new
-- applications to it. Enforced in the database so no future endpoint can forget the check.
-- Only INSERT is guarded: existing applications of an archived opening are kept untouched.
-- FOR SHARE locks the opening row, so an archive running at the same moment cannot slip past.
CREATE FUNCTION applications_require_unarchived_opening() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  opening_archived_at TIMESTAMPTZ;
BEGIN
  SELECT archived_at INTO opening_archived_at FROM job_openings WHERE id = NEW.job_opening_id FOR SHARE;
  IF opening_archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'cannot add an application to an archived job opening'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER applications_no_insert_on_archived_opening
  BEFORE INSERT ON applications
  FOR EACH ROW EXECUTE FUNCTION applications_require_unarchived_opening();
