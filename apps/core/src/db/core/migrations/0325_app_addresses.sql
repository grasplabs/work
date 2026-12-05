CREATE TABLE `app_addresses` (
	`host` text PRIMARY KEY NOT NULL,
	`app_id` text NOT NULL,
	`draft` integer NOT NULL,
	FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
-- A removed App gets no address (app-removal.ts deletes its own): an open
-- that races its removal records none.
CREATE TRIGGER `app_addresses_removed_app_insert` BEFORE INSERT ON `app_addresses`
WHEN EXISTS (SELECT 1 FROM `apps` WHERE `id` = NEW.`app_id` AND `removed_at` IS NOT NULL)
BEGIN
	SELECT RAISE(ABORT, 'app_addresses: takes nothing new for a removed App');
END;
