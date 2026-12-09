-- 2026-12-07: two new kinds of workflow record, approved by the Office of Research like the others:
--   students: research collaborations with PhD and Masters students (display ids STU…)
--   industry: projects done with companies (display ids IND…)
ALTER TABLE record DROP CONSTRAINT IF EXISTS record_kind_check;
ALTER TABLE record ADD CONSTRAINT record_kind_check
  CHECK (kind IN ('publications','grants','seedMoney','fdps','conferences','awards','ipr','students','industry'));

-- Fields added the same day to existing kinds, filled in on older records so every record has the same shape.
-- Awards: photos of the occasion. Conferences: the details of a conference the faculty member conducted.
UPDATE record SET data = jsonb_build_object('photos', '[]'::jsonb) || data WHERE kind = 'awards' AND NOT data ? 'photos';
UPDATE record SET data = jsonb_build_object('organisingRole', '', 'sponsoredBy', '', 'sponsorAmount', 0, 'participants', 0, 'papersPresented', 0, 'reportName', '') || data
 WHERE kind = 'conferences' AND NOT data ? 'organisingRole';
