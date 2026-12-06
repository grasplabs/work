CREATE TABLE `alert_channels` (
	`channel` text PRIMARY KEY NOT NULL,
	`on` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `alerts` (
	`key` text PRIMARY KEY NOT NULL,
	`failing` integer NOT NULL,
	`event` text NOT NULL,
	`changed_at` integer NOT NULL,
	`pending` text NOT NULL,
	`attempts` integer NOT NULL,
	`told` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `api_budget` (
	`token` text PRIMARY KEY NOT NULL,
	`remaining` integer NOT NULL,
	`reset_at` integer NOT NULL,
	`blocked_until` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `audit_events` (
	`id` text PRIMARY KEY NOT NULL,
	`at` integer NOT NULL,
	`actor` text NOT NULL,
	`action` text NOT NULL,
	`client_id` text,
	`target` text,
	`detail` text
);
--> statement-breakpoint
CREATE INDEX `audit_events_at_idx` ON `audit_events` (`at`);--> statement-breakpoint
CREATE INDEX `audit_events_client_idx` ON `audit_events` (`client_id`,`at`);--> statement-breakpoint
CREATE INDEX `audit_events_action_idx` ON `audit_events` (`action`,`target`);--> statement-breakpoint
CREATE TABLE `channels` (
	`id` text PRIMARY KEY NOT NULL,
	`release_id` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`release_id`) REFERENCES `releases`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `client_deploys` (
	`client_id` text PRIMARY KEY NOT NULL,
	`release_id` text NOT NULL,
	`run_id` text NOT NULL,
	`status` text NOT NULL,
	`error` text,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`rollout_id` text,
	`platform_faults` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`client_id`) REFERENCES `clients`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`release_id`) REFERENCES `releases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`rollout_id`) REFERENCES `rollouts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `client_placements` (
	`client_id` text PRIMARY KEY NOT NULL,
	`deployment_id` text NOT NULL,
	`destination_id` text NOT NULL,
	`placed_by` text NOT NULL,
	`placed_at` integer NOT NULL,
	FOREIGN KEY (`client_id`) REFERENCES `clients`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`destination_id`) REFERENCES `hosting_destinations`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `client_placements_deployment_id_unique` ON `client_placements` (`deployment_id`);--> statement-breakpoint
CREATE TABLE `client_provisions` (
	`id` text PRIMARY KEY NOT NULL,
	`client_id` text NOT NULL,
	`release_id` text NOT NULL,
	`previous_release_id` text,
	`status` text NOT NULL,
	`step` text,
	`error` text,
	`progress` text,
	`run_id` text,
	`sending` text,
	`change` integer DEFAULT 0 NOT NULL,
	`what` text,
	`started_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`client_id`) REFERENCES `clients`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`release_id`) REFERENCES `releases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`previous_release_id`) REFERENCES `releases`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `client_provisions_client_id_unique` ON `client_provisions` (`client_id`);--> statement-breakpoint
CREATE TABLE `client_resources` (
	`client_id` text NOT NULL,
	`role` text NOT NULL,
	`kind` text NOT NULL,
	`destination_id` text NOT NULL,
	`physical_name` text NOT NULL,
	`provider_id` text,
	`create_requested_by` text,
	`jurisdiction` text NOT NULL,
	`owner` text NOT NULL,
	`operation_id` text NOT NULL,
	`lifecycle` text DEFAULT 'allocated' NOT NULL,
	`deleted_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`client_id`, `role`),
	FOREIGN KEY (`client_id`) REFERENCES `clients`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`destination_id`) REFERENCES `hosting_destinations`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `client_resources_physical_idx` ON `client_resources` (`destination_id`,`kind`,`physical_name`);--> statement-breakpoint
CREATE TABLE `client_runs` (
	`client_id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`claimed_at` integer NOT NULL,
	`kind` text NOT NULL,
	`attempt` integer DEFAULT 0 NOT NULL,
	`attempt_key` text,
	`step` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `client_sealed_secrets` (
	`client_id` text NOT NULL,
	`name` text NOT NULL,
	`sealed` text NOT NULL,
	`set_by` text NOT NULL,
	`set_at` integer NOT NULL,
	PRIMARY KEY(`client_id`, `name`),
	FOREIGN KEY (`client_id`) REFERENCES `clients`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `client_workers` (
	`client_id` text NOT NULL,
	`worker` text NOT NULL,
	`script_name` text NOT NULL,
	`release_id` text,
	`version_id` text,
	`deployed_at` integer,
	`startup_time_ms` integer,
	PRIMARY KEY(`client_id`, `worker`),
	FOREIGN KEY (`client_id`) REFERENCES `clients`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`release_id`) REFERENCES `releases`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `clients` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`generation` integer DEFAULT 1 NOT NULL,
	`rotated_at` integer,
	`rotation_live_at` integer,
	`channel` text DEFAULT 'stable' NOT NULL,
	`status` text DEFAULT 'provisioning' NOT NULL,
	`offboarded_at` integer,
	`created_by` text,
	`sign_in` text,
	`teams_bot` text,
	`config_changed_at` integer,
	`hosting` text DEFAULT 'grasp_cloud' NOT NULL,
	`jurisdiction` text DEFAULT 'eu' NOT NULL,
	`starting_flow` text,
	`closed_from` integer,
	`people` integer,
	`pinned_release_id` text,
	`maintenance_window` text,
	`outside_window_release_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`pinned_release_id`) REFERENCES `releases`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `clients_status_channel_idx` ON `clients` (`status`,`channel`);--> statement-breakpoint
CREATE TABLE `hosting_destinations` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text,
	`namespace` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `reconciler_lease` (
	`id` text PRIMARY KEY NOT NULL,
	`holder` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `release_import_failures` (
	`release_id` text PRIMARY KEY NOT NULL,
	`attempts` integer NOT NULL,
	`failed_at` integer NOT NULL,
	`next_attempt_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `release_import_progress` (
	`release_id` text PRIMARY KEY NOT NULL,
	`manifest_sha256` text NOT NULL,
	`verified_blobs` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `releases` (
	`id` text PRIMARY KEY NOT NULL,
	`commit_sha` text NOT NULL,
	`notes` text NOT NULL,
	`manifest_sha256` text NOT NULL,
	`built_at` integer NOT NULL,
	`imported_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `releases_built_at_idx` ON `releases` (`built_at`,`id`);--> statement-breakpoint
CREATE INDEX `releases_imported_at_idx` ON `releases` (`imported_at`);--> statement-breakpoint
CREATE TABLE `rollouts` (
	`id` text PRIMARY KEY NOT NULL,
	`channel` text NOT NULL,
	`release_id` text NOT NULL,
	`status` text NOT NULL,
	`started_by` text NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`halted_reason` text,
	`resumed_at` integer,
	`done` integer DEFAULT 0 NOT NULL,
	`failed` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`release_id`) REFERENCES `releases`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rollouts_live_channel_idx` ON `rollouts` (`channel`) WHERE "rollouts"."status" in ('running', 'halted');--> statement-breakpoint
CREATE INDEX `rollouts_release_channel_idx` ON `rollouts` (`release_id`,`channel`);