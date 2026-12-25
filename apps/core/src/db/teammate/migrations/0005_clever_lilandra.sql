ALTER TABLE `drafts` ADD `lesson` text;--> statement-breakpoint
CREATE INDEX `drafts_lesson_idx` ON `drafts` (`updated_at`) WHERE lesson is not null;--> statement-breakpoint
ALTER TABLE `playbook_versions` ADD `learned` integer DEFAULT 0 NOT NULL;