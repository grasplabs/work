CREATE TABLE `teammate_erasures` (
	`principal` text PRIMARY KEY NOT NULL,
	`address` text NOT NULL,
	`erased_by` text NOT NULL,
	`reason` text NOT NULL,
	`erased_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `teammate_follow_up_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`principal` text NOT NULL,
	`thread_id` text NOT NULL,
	`contact` text NOT NULL,
	`contact_hash` text,
	`subject` text NOT NULL,
	`context_note` text,
	`generation` integer NOT NULL,
	`status` text NOT NULL,
	`sequence` integer DEFAULT 0 NOT NULL,
	`outcome` text,
	`proposal_id` text,
	`wait_until` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`principal`) REFERENCES `teammate_principals`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `teammate_follow_up_thread_idx` ON `teammate_follow_up_runs` (`principal`,`thread_id`,`status`);--> statement-breakpoint
CREATE INDEX `teammate_follow_up_contact_hash_idx` ON `teammate_follow_up_runs` (`contact_hash`);--> statement-breakpoint
CREATE TABLE `teammate_pending_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`principal` text NOT NULL,
	`sponsor` text NOT NULL,
	`generation` integer NOT NULL,
	`revision` integer NOT NULL,
	`status` text NOT NULL,
	`payload` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`principal`) REFERENCES `teammate_principals`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `teammate_pending_sponsor_idx` ON `teammate_pending_proposals` (`sponsor`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `teammate_pending_principal_idx` ON `teammate_pending_proposals` (`principal`,`generation`);--> statement-breakpoint
CREATE TABLE `teammate_principals` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`handle` text NOT NULL,
	`role` text NOT NULL,
	`address` text NOT NULL,
	`sponsor` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`erasure_pending` integer DEFAULT 0 NOT NULL,
	`generation` integer DEFAULT 1 NOT NULL,
	`trust_mode` text DEFAULT 'asks_first' NOT NULL,
	`clean_approvals` integer DEFAULT 0 NOT NULL,
	`recent_rejections` integer DEFAULT 0 NOT NULL,
	`external_disclosure_policy` text DEFAULT 'confirm_each' NOT NULL,
	`playbook_skill_name` text NOT NULL,
	`playbook_version` integer DEFAULT 1 NOT NULL,
	`calendar_connection_ids` text DEFAULT '[]' NOT NULL,
	`look` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `teammate_principals_address_idx` ON `teammate_principals` (`address`);--> statement-breakpoint
CREATE UNIQUE INDEX `teammate_principals_active_handle_idx` ON `teammate_principals` (`handle`) WHERE "teammate_principals"."status" <> 'erased';--> statement-breakpoint
CREATE INDEX `teammate_principals_sponsor_idx` ON `teammate_principals` (`sponsor`,`status`);