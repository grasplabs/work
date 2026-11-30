-- Restricted mode is retired (GRA-1940). PENDING stands for the release
-- that ships #2968, which removed the last explicit use; fill it in once
-- that release is published.
-- contract: drop column chats.restricted: release PENDING removed the last use
ALTER TABLE `chats` DROP COLUMN `restricted`;