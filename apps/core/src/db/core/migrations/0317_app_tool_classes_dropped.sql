DROP TABLE `app_tool_classes`;--> statement-breakpoint
-- A class on for some teams is on for everyone. This widens nothing: after
-- GRA-2383 nothing reads a class's audience but whether it is on for anyone
-- (tool-classes.ts `classesOn`: which rights Grasp asks a suite for, for every
-- connection, and the gate's check that a suite tool's class is on), which a
-- class on for some teams already was; the rest only shows it (`readToolClasses`).
-- No gate reads it per person any more, Composio's included, and company
-- agents' own class settings are kept apart (`agent_tool_classes`).
UPDATE `tool_class_settings` SET `who` = 'everyone', `teams` = '[]' WHERE `who` = 'teams';
