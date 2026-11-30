-- Restricted mode is retired (GRA-1940). PENDING stands for the release
-- that ships #2968, which removed the last explicit use; fill it in once
-- that release is published.
-- contract: drop column pending_actions.restricted: release PENDING removed the last use
ALTER TABLE `pending_actions` DROP COLUMN `restricted`;