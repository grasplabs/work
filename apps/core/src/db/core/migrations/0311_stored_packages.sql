CREATE TABLE `stored_packages` (
	`integrity` text PRIMARY KEY NOT NULL,
	`seal_id` text NOT NULL,
	`format` integer NOT NULL,
	`sha256` text NOT NULL,
	`size` integer NOT NULL,
	`index` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `stored_packages_seal_id` ON `stored_packages` (`seal_id`);