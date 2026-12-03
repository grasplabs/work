-- Grasp staff access is the organization's own switch now, on until an
-- admin turns it off (staff-access.ts). An organization whose admin ended
-- the staff window before keeps staff out: the switch is written off for
-- it. The window's opening lived in the deployment's settings, never here,
-- so an end is taken as an end whenever it came. The release before reads
-- nothing of `org_settings`' row and this one does, so the gap between
-- this migration and the upload doesn't matter.
--
-- `onboarding_gate.staff_ended_at` is no longer declared in the schema
-- (this snapshot drops it) but stays in the table: the release before
-- still reads it during the rollout. Follow-up: drop
-- onboarding_gate.staff_ended_at and clients.staff_window once every
-- organisation runs the staff-access-switch release, in a hand-written
-- migration (the snapshot already has neither).
INSERT INTO `org_settings` (`kind`, `value`, `updated_at`)
SELECT 'staff_access', '{"on":false}', CAST(unixepoch('subsec') * 1000 AS INTEGER)
FROM `onboarding_gate`
WHERE `id` = 'gate' AND `staff_ended_at` IS NOT NULL
ON CONFLICT (`kind`) DO NOTHING;
