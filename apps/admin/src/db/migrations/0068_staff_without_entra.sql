-- Grasp's staff sign in through Google Workspace, never Entra: the staff
-- list keeps no Entra object id.
ALTER TABLE `staff` DROP COLUMN `entra_oid`;
