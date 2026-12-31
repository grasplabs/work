-- The tables that keep connectors say so: an App is one built in Grasp. A
-- rename keeps the rows, keys and the reference to `apps`; indexes and the
-- trigger keep their old names, so they are made again.
ALTER TABLE `app_integrations` RENAME TO `app_connectors`;--> statement-breakpoint
ALTER TABLE `app_requests` RENAME TO `connector_requests`;--> statement-breakpoint
ALTER TABLE `app_request_askers` RENAME TO `connector_request_askers`;--> statement-breakpoint
DROP INDEX `app_requests_name_key_idx`;--> statement-breakpoint
DROP INDEX `app_requests_requested_at_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `connector_requests_name_key_idx` ON `connector_requests` (`name_key`);--> statement-breakpoint
CREATE INDEX `connector_requests_requested_at_idx` ON `connector_requests` (`requested_at`);--> statement-breakpoint
DROP TRIGGER `app_integrations_removed_app_insert`;--> statement-breakpoint
CREATE TRIGGER `app_connectors_removed_app_insert` BEFORE INSERT ON `app_connectors`
WHEN EXISTS (SELECT 1 FROM `apps` WHERE `id` = NEW.`app_id` AND `removed_at` IS NOT NULL)
BEGIN
	SELECT RAISE(ABORT, 'app_connectors: takes nothing new for a removed App');
END;
