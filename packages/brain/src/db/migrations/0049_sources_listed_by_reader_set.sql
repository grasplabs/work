DROP INDEX `source_versions_reader_set_idx`;--> statement-breakpoint
CREATE INDEX `source_versions_reader_set_added_idx` ON `source_versions` (`reader_set`,`added_at`,`source`);