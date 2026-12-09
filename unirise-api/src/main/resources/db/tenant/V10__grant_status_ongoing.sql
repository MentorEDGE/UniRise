-- Grant status (2026-12-07): a sanctioned grant is now "Ongoing" while the project runs, then "Completed".
-- The statuses are Applied, Ongoing, Completed and Not Sanctioned; the Office of Research sets them after approval.
UPDATE record SET data = jsonb_set(data, '{outcome}', '"Ongoing"')
 WHERE kind = 'grants' AND data->>'outcome' = 'Sanctioned';
