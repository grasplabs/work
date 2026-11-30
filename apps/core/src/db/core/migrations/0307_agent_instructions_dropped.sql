-- An agent's instructions column: unnamed in the schema, and so neither
-- written nor read, since migration 0266 (#2393, 26.11.604), whose
-- snapshot already lacks it. Its custom drop, as 0266 said.
-- contract: drop column agents.instructions: release 26.11.604 removed the last use
ALTER TABLE `agents` DROP COLUMN `instructions`;
