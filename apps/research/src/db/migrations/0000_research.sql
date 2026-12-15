CREATE TABLE `access_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`interview_id` text,
	`staff_email` text NOT NULL,
	`action` text NOT NULL,
	`accessed_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `access_log_interview_idx` ON `access_log` (`interview_id`,`accessed_at`);--> statement-breakpoint
CREATE INDEX `access_log_accessed_at_idx` ON `access_log` (`accessed_at`);--> statement-breakpoint
CREATE TABLE `audio_clips` (
	`object_key` text PRIMARY KEY NOT NULL,
	`interview_id` text,
	`clip_id` text,
	`attempt` integer,
	`status` text NOT NULL,
	`channels` integer,
	`duration_ms` integer,
	`size_bytes` integer,
	`sha256` text,
	`recorded_at` integer,
	`cleanup_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `audio_clips_interview_clip_idx` ON `audio_clips` (`interview_id`,`clip_id`);--> statement-breakpoint
CREATE INDEX `audio_clips_cleanup_at_idx` ON `audio_clips` (`cleanup_at`) WHERE "audio_clips"."cleanup_at" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `benchmarks` (
	`id` text PRIMARY KEY NOT NULL,
	`data_json` text NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `interviewer_versions` (
	`label` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`prompt_version` text NOT NULL,
	`model` text NOT NULL,
	`voice` text NOT NULL,
	`conversation_settings` text NOT NULL,
	`provider_recording_off` integer NOT NULL,
	`provider_retention_days` integer NOT NULL,
	`created_at` integer NOT NULL,
	`created_by` text NOT NULL,
	`archived_at` integer,
	`archived_by` text,
	CONSTRAINT "interviewer_versions_recording_off" CHECK("interviewer_versions"."provider_recording_off" = 1),
	CONSTRAINT "interviewer_versions_retention" CHECK("interviewer_versions"."provider_retention_days" BETWEEN 0 AND 30)
);
--> statement-breakpoint
CREATE TABLE `interviews` (
	`id` text PRIMARY KEY NOT NULL,
	`seq` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`contact_expires_at` integer,
	`review_due_at` integer,
	`recipient_email` text,
	`row_rev` integer NOT NULL,
	`row_json` text NOT NULL,
	`record_json` text NOT NULL,
	`voice_pass` text,
	`voice_until` integer,
	`voice_deadline` integer,
	`upload_pass` text,
	`upload_until` integer,
	`speech_characters` integer NOT NULL,
	`recorded_ms` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `interviews_seq_unique` ON `interviews` (`seq`);--> statement-breakpoint
CREATE INDEX `interviews_expires_at_idx` ON `interviews` (`expires_at`);--> statement-breakpoint
CREATE INDEX `interviews_contact_expires_at_idx` ON `interviews` (`contact_expires_at`) WHERE "interviews"."contact_expires_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `interviews_review_due_at_idx` ON `interviews` (`review_due_at`) WHERE "interviews"."review_due_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `interviews_recipient_email_idx` ON `interviews` (`recipient_email`) WHERE "interviews"."recipient_email" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `persona_revisions` (
	`persona_id` text NOT NULL,
	`version` integer NOT NULL,
	`data_json` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`persona_id`, `version`),
	FOREIGN KEY (`persona_id`) REFERENCES `personas`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `personas` (
	`id` text PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`archived_at` integer
);
--> statement-breakpoint
CREATE TABLE `rate_limits` (
	`key` text PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `rate_limits_expires_at_idx` ON `rate_limits` (`expires_at`);--> statement-breakpoint
CREATE TABLE `settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`paused` integer NOT NULL,
	`registration_open` integer NOT NULL,
	`active_versions_json` text NOT NULL,
	`retention_days` integer NOT NULL,
	`daily_limit` integer NOT NULL,
	`updated_at` integer,
	`updated_by` text,
	CONSTRAINT "settings_singleton" CHECK("settings"."id" = 1)
);
