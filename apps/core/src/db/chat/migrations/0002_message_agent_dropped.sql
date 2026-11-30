-- The agent of an answer: neither written nor read since agents left
-- chats (#2947). PENDING is the release that ships the pull request this
-- one is stacked on (see core's 0308).
-- contract: drop column messages.agent_id: release PENDING removed the last use
ALTER TABLE `messages` DROP COLUMN `agent_id`;