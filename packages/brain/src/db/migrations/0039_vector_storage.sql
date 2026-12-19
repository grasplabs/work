DROP TABLE `vector_files`;--> statement-breakpoint
CREATE INDEX `vector_codes_tail_idx` ON `vector_codes` (`model`,`reader_set`) WHERE block IS NULL;