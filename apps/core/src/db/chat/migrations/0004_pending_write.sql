CREATE TABLE `pending_write` (
	`slot` integer PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`step` text NOT NULL,
	`run_id` text NOT NULL,
	`turn_id` text NOT NULL,
	`state` text NOT NULL,
	`decision` text,
	`reason` text,
	`answer` text,
	`notes` integer NOT NULL,
	`follows` integer NOT NULL,
	CONSTRAINT "pending_write_one" CHECK("pending_write"."slot" = 1)
);
