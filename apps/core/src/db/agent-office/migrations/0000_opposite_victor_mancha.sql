CREATE TABLE `audit_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`event` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `office_dispatch_jobs` (
	`proposal_id` text PRIMARY KEY NOT NULL,
	`generation` integer NOT NULL,
	`revision` integer NOT NULL,
	`delivery_key` text NOT NULL,
	`attempt` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer NOT NULL,
	`status` text NOT NULL,
	`last_error` text
);
--> statement-breakpoint
CREATE INDEX `office_dispatch_jobs_due_idx` ON `office_dispatch_jobs` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE TABLE `office_erased_people` (
	`person_id` text PRIMARY KEY NOT NULL,
	`email_hash` text,
	`erased_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `office_local_captures` (
	`delivery_key` text PRIMARY KEY NOT NULL,
	`proposal_id` text NOT NULL,
	`from_address` text NOT NULL,
	`to_address` text NOT NULL,
	`subject` text NOT NULL,
	`body` text NOT NULL,
	`message_id` text NOT NULL,
	`captured_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `office_messages` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`thread_id` text NOT NULL,
	`direction` text NOT NULL,
	`sender` text NOT NULL,
	`recipient` text NOT NULL,
	`subject` text NOT NULL,
	`body` text NOT NULL,
	`message_id` text NOT NULL,
	`in_reply_to` text,
	`badge` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `office_messages_id_unique` ON `office_messages` (`id`);--> statement-breakpoint
CREATE INDEX `office_messages_thread_idx` ON `office_messages` (`thread_id`,`seq`);--> statement-breakpoint
CREATE TABLE `office_meta` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`principal` text NOT NULL,
	`generation` integer DEFAULT 1 NOT NULL,
	`erased_at` integer,
	`erased_reason` text
);
--> statement-breakpoint
CREATE TABLE `office_proposals` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`generation` integer NOT NULL,
	`principal` text NOT NULL,
	`sponsor` text NOT NULL,
	`requester_json` text NOT NULL,
	`audience_json` text NOT NULL,
	`status` text NOT NULL,
	`trust_mode` text NOT NULL,
	`effective_trust_mode` text NOT NULL,
	`forced_asks_first_reason` text,
	`thread_id` text NOT NULL,
	`trigger_message_id` text,
	`from_address` text NOT NULL,
	`recipient` text NOT NULL,
	`cc_json` text DEFAULT '[]' NOT NULL,
	`subject` text NOT NULL,
	`draft_body` text NOT NULL,
	`approved_body` text,
	`proposal_hash` text NOT NULL,
	`approved_hash` text,
	`evidence_json` text NOT NULL,
	`receipt_json` text,
	`failure_code` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`decided_at` integer,
	`decided_by` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `office_proposals_id_unique` ON `office_proposals` (`id`);--> statement-breakpoint
CREATE INDEX `office_proposals_status_idx` ON `office_proposals` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `office_proposals_gen_idx` ON `office_proposals` (`generation`,`status`);--> statement-breakpoint
CREATE INDEX `office_proposals_seq_idx` ON `office_proposals` (`seq`,`id`);--> statement-breakpoint
CREATE TABLE `office_threads` (
	`thread_id` text PRIMARY KEY NOT NULL,
	`contact` text NOT NULL,
	`subject` text NOT NULL,
	`known` integer DEFAULT 0 NOT NULL,
	`external` integer DEFAULT 1 NOT NULL,
	`message_count` integer DEFAULT 0 NOT NULL,
	`last_message_at` integer NOT NULL,
	`preview` text DEFAULT '' NOT NULL,
	`follow_up_run_id` text
);
--> statement-breakpoint
CREATE INDEX `office_threads_last_idx` ON `office_threads` (`last_message_at`,`thread_id`);