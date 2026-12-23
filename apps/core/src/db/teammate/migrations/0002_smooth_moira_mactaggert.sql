DROP INDEX `messages_person_id_id_idx`;--> statement-breakpoint
CREATE INDEX `messages_input_hash_person_id_idx` ON `messages` (`input_hash`,`person_id`);--> statement-breakpoint
CREATE INDEX `drafts_message_id_idx` ON `drafts` (`message_id`);--> statement-breakpoint
CREATE INDEX `drafts_settled_updated_at_id_idx` ON `drafts` ((settled_at is not null),`updated_at`,`id`);