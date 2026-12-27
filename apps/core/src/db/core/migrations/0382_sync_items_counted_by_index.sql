DROP INDEX `brain_sync_items_store_idx`;--> statement-breakpoint
CREATE INDEX `brain_sync_items_store_idx` ON `brain_sync_items` (`connection_id`,`feed`,`store`);