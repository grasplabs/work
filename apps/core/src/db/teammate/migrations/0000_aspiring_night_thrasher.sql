CREATE TABLE `audit_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`event` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`message_id` text NOT NULL,
	`state` text NOT NULL,
	`revision` integer NOT NULL,
	`epoch` integer NOT NULL,
	`copied_by` text,
	`copied_at` integer,
	`copied_edited` integer,
	`settled_at` integer,
	`attempt` text,
	`lease_until` integer,
	`body` text,
	`proof` text,
	`reasons` text NOT NULL,
	`failure` text,
	`decided_by` text,
	`sync_version` integer NOT NULL,
	`sync_due` integer,
	`sync_attempts` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`thread_id`,`message_id`) REFERENCES `messages`(`thread_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "drafts_history" CHECK((copied_at is null)=(copied_by is null) and (copied_at is null)=(copied_edited is null) and copied_edited in (0,1) and (state in ('done','dismissed'))=(settled_at is not null)),
	CONSTRAINT "drafts_valid_0" CHECK(state in ('writing','review','dismissed','done') and revision>0 and epoch>0 and sync_version>0 and sync_attempts>=0),
	CONSTRAINT "drafts_valid_1" CHECK((state='writing')=(attempt is not null) and (state='writing')=(lease_until is not null)),
	CONSTRAINT "drafts_valid_2" CHECK(json_valid(reasons) and (proof is null or json_valid(proof)) and (failure is null or failure in ('writing','prices')))
);
--> statement-breakpoint
CREATE INDEX `drafts_state_lease_until_idx` ON `drafts` (`state`,`lease_until`);--> statement-breakpoint
CREATE INDEX `drafts_sync_due_id_idx` ON `drafts` (`sync_due`,`id`);--> statement-breakpoint
CREATE INDEX `drafts_sync_version_idx` ON `drafts` (`sync_version`);--> statement-breakpoint
CREATE INDEX `drafts_thread_id_updated_at_id_idx` ON `drafts` (`thread_id`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `drafts_copied_by_idx` ON `drafts` (`copied_by`);--> statement-breakpoint
CREATE INDEX `drafts_decided_by_idx` ON `drafts` (`decided_by`);--> statement-breakpoint
CREATE UNIQUE INDEX `drafts_open_thread` ON `drafts` (`thread_id`) WHERE state in ('review','writing');--> statement-breakpoint
CREATE TABLE `erasure_cleanup` (
	`kind` text NOT NULL,
	`lookup` text NOT NULL,
	`operation_id` text NOT NULL,
	`floor` integer,
	PRIMARY KEY(`kind`, `lookup`),
	CONSTRAINT "erasure_cleanup_valid_0" CHECK(kind in ('person','address','projection','request'))
);
--> statement-breakpoint
CREATE INDEX `erasure_cleanup_operation_id_idx` ON `erasure_cleanup` (`operation_id`);--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`kind` text NOT NULL,
	`request_key` text NOT NULL,
	`input_hash` text NOT NULL,
	`person_id` text,
	`sender` text,
	`recipient` text,
	`subject` text NOT NULL,
	`body` text NOT NULL,
	`files` text NOT NULL,
	`suggest_times` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "messages_valid_0" CHECK(kind='assignment' and suggest_times in (0,1) and json_valid(files))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `messages_request_key_unique` ON `messages` (`request_key`);--> statement-breakpoint
CREATE INDEX `messages_thread_id_created_at_id_idx` ON `messages` (`thread_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `messages_person_id_id_idx` ON `messages` (`person_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `messages_thread_key` ON `messages` (`thread_id`,`id`);--> statement-breakpoint
CREATE TABLE `meta` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`teammate_id` text NOT NULL,
	`next_version` integer NOT NULL,
	`terminal` integer DEFAULT 0 NOT NULL,
	`prepare_until` integer,
	CONSTRAINT "meta_valid_0" CHECK(singleton=1 and terminal in (0,1) and next_version>=0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `meta_teammate_id_unique` ON `meta` (`teammate_id`);--> statement-breakpoint
CREATE TABLE `playbook_versions` (
	`version` integer PRIMARY KEY NOT NULL,
	`body` text NOT NULL,
	`updated_by` text,
	`created_at` integer NOT NULL,
	CONSTRAINT "playbook_versions_valid_0" CHECK(version>0)
);
--> statement-breakpoint
CREATE INDEX `playbook_versions_updated_by_version_idx` ON `playbook_versions` (`updated_by`,`version`);--> statement-breakpoint
CREATE TABLE `threads` (
	`id` text PRIMARY KEY NOT NULL,
	`contact` text,
	`contact_hash` text,
	`person_id` text,
	`audience` text NOT NULL,
	`subject` text NOT NULL,
	`epoch` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "threads_valid_0" CHECK(epoch>0 and audience in ('member','outside','former')),
	CONSTRAINT "threads_valid_1" CHECK((audience='member')=(person_id is not null) and (audience='former')=(contact is null))
);
--> statement-breakpoint
CREATE INDEX `threads_contact_hash_id_idx` ON `threads` (`contact_hash`,`id`);--> statement-breakpoint
CREATE INDEX `threads_person_id_id_idx` ON `threads` (`person_id`,`id`);--> statement-breakpoint
CREATE INDEX `threads_updated_at_id_idx` ON `threads` (`updated_at`,`id`);