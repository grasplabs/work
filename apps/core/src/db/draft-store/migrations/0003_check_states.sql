CREATE TABLE `check_states` (
	`check` text PRIMARY KEY NOT NULL,
	`base` integer NOT NULL,
	`toolchain` text NOT NULL,
	`request` text NOT NULL,
	`state` blob NOT NULL
);
