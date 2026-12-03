-- Step 5 needs three more kinds of timeline entry (the brief's timeline lists creation, stage changes,
-- rejections, reinstatements and feedback; the product also wants edits and panel changes visible):
--   details_updated   body = which fields changed, e.g. "Updated: candidate_name, notes"
--   panel_assigned    subject_user_id = the interviewer added
--   panel_unassigned  subject_user_id = the interviewer removed
-- Existing rows are untouched (the table is append-only; this migration only changes its constraints
-- and adds one nullable column, it never UPDATEs a row).
ALTER TABLE application_events
  ADD COLUMN subject_user_id BIGINT REFERENCES users (id) ON DELETE RESTRICT;

ALTER TABLE application_events DROP CONSTRAINT application_events_event_type_check;
ALTER TABLE application_events ADD CONSTRAINT application_events_event_type_check CHECK (
  event_type IN ('created', 'stage_changed', 'rejected', 'reinstated', 'feedback',
                 'details_updated', 'panel_assigned', 'panel_unassigned')
);

ALTER TABLE application_events DROP CONSTRAINT application_events_shape;
ALTER TABLE application_events ADD CONSTRAINT application_events_shape CHECK (
  -- the original five types never use subject_user_id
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
  -- new types
  OR (event_type = 'details_updated'
     AND from_stage IS NULL AND to_stage IS NULL AND body IS NOT NULL AND btrim(body) <> ''
     AND subject_user_id IS NULL)
  OR (event_type IN ('panel_assigned', 'panel_unassigned')
     AND from_stage IS NULL AND to_stage IS NULL AND body IS NULL AND subject_user_id IS NOT NULL)
);
