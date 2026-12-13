CREATE TABLE `home_preferences` (
	`id` integer PRIMARY KEY NOT NULL,
	`enabled_connection_ids` text NOT NULL,
	`focus_rules` text NOT NULL,
	`mute_rules` text NOT NULL,
	`version` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "home_preferences_one_row" CHECK("home_preferences"."id" = 1),
	CONSTRAINT "home_preferences_version" CHECK("home_preferences"."version" >= 1)
);
