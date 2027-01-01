CREATE TABLE `addressed_threads` (
	`thread_id` text PRIMARY KEY NOT NULL,
	`contact_hash` text,
	`person_id` text,
	CONSTRAINT "addressed_threads_valid_0" CHECK(contact_hash is not null or person_id is not null)
);
--> statement-breakpoint
CREATE INDEX `addressed_threads_contact_hash_idx` ON `addressed_threads` (`contact_hash`);--> statement-breakpoint
CREATE INDEX `addressed_threads_person_id_idx` ON `addressed_threads` (`person_id`);