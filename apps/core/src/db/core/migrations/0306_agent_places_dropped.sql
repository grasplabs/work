-- The places an admin set for an agent: nothing has read or written them
-- since agents left chats and Teams (#2947, 26.11.976).
-- contract: drop table agent_places: release 26.11.976 removed the last use
DROP TABLE `agent_places`;
