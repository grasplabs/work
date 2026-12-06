CREATE TABLE `app_addresses` (
	`host` text PRIMARY KEY NOT NULL,
	`app_id` text NOT NULL,
	`kind` text NOT NULL,
	FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `app_frame_codes` (
	`hash` text PRIMARY KEY NOT NULL,
	`use` text NOT NULL,
	`app_id` text NOT NULL,
	`user_id` text NOT NULL,
	`grant` text NOT NULL,
	`key` text,
	`binding` text,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `app_frame_codes_expires_at` ON `app_frame_codes` (`expires_at`);--> statement-breakpoint
CREATE INDEX `app_frame_codes_user_id` ON `app_frame_codes` (`user_id`);--> statement-breakpoint
-- A removed App gets no address (app-removal.ts deletes its own): an open
-- that races its removal records none.
CREATE TRIGGER `app_addresses_removed_app_insert` BEFORE INSERT ON `app_addresses`
WHEN EXISTS (SELECT 1 FROM `apps` WHERE `id` = NEW.`app_id` AND `removed_at` IS NOT NULL)
BEGIN
	SELECT RAISE(ABORT, 'app_addresses: takes nothing new for a removed App');
END;
--> statement-breakpoint
-- Nor a code to open or enter one (app-removal.ts deletes those it had).
CREATE TRIGGER `app_frame_codes_removed_app_insert` BEFORE INSERT ON `app_frame_codes`
WHEN EXISTS (SELECT 1 FROM `apps` WHERE `id` = NEW.`app_id` AND `removed_at` IS NOT NULL)
BEGIN
	SELECT RAISE(ABORT, 'app_frame_codes: takes nothing new for a removed App');
END;
