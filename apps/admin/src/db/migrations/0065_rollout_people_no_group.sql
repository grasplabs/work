-- A rollout takes organizations by how many members may use each, as its
-- core answered the probe after its last deploy: `people`, null until one
-- answers. The rollout group goes: a maintenance window
-- is how an organization takes deploys later.
ALTER TABLE `clients` DROP COLUMN `rollout_group`;--> statement-breakpoint
ALTER TABLE `clients` ADD `people` integer;
