-- A chat's agent: always the platform's assistant since agents left chats
-- (#2947), and read by nothing. PENDING is the release that ships the pull
-- request this one is stacked on (see core's 0308).
-- contract: drop column chats.agent_id: release PENDING removed the last use
ALTER TABLE `chats` DROP COLUMN `agent_id`;