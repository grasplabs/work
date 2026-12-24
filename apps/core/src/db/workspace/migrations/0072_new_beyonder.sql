ALTER TABLE `routines` ADD `typed` text DEFAULT '' NOT NULL;--> statement-breakpoint
-- Until now a person wrote every one in the form themselves.
UPDATE `routines` SET `typed` = `task`;
