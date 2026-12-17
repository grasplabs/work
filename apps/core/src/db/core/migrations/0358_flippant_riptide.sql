CREATE TABLE `teammate_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`sponsor` text NOT NULL,
	`digest` text NOT NULL,
	`status` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `teammate_mailboxes` (
	`address` text PRIMARY KEY NOT NULL,
	`principal` text NOT NULL,
	`display` text NOT NULL,
	`retired` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `teammate_mailboxes_principal_unique` ON `teammate_mailboxes` (`principal`);--> statement-breakpoint
CREATE TABLE `teammate_principals` (
	`id` text PRIMARY KEY NOT NULL,
	`sponsor` text NOT NULL,
	`role` text NOT NULL,
	`suffix` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`generation` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `teammate_principals_role_unique` ON `teammate_principals` (`role`);--> statement-breakpoint
CREATE TABLE `teammate_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`principal` text NOT NULL,
	`generation` integer NOT NULL,
	`status` text NOT NULL,
	`sequence` integer DEFAULT -1 NOT NULL
);
