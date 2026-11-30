CREATE TABLE `build_records` (
	`key` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`text` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `gate_results` (
	`revision` integer PRIMARY KEY NOT NULL,
	`base` integer,
	`toolchain` text NOT NULL,
	`approval` text,
	`outcome` text NOT NULL,
	`builds` text NOT NULL
);
