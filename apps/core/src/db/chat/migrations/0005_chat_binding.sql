CREATE TABLE `app_plan` (
	`slot` integer PRIMARY KEY NOT NULL,
	`call_id` text NOT NULL,
	`app_id` text NOT NULL,
	`base_revision` integer NOT NULL,
	`changed` text NOT NULL,
	`state` text NOT NULL,
	`approved_revision` integer,
	`build_turn_id` text,
	`question` text,
	`continued_turns` text NOT NULL,
	`next_revision` integer,
	CONSTRAINT "app_plan_one" CHECK("app_plan"."slot" = 1)
);
--> statement-breakpoint
CREATE TABLE `binding` (
	`slot` integer PRIMARY KEY NOT NULL,
	`subject_kind` text,
	`subject_id` text,
	`mode` text DEFAULT 'default' NOT NULL,
	CONSTRAINT "binding_one" CHECK("binding"."slot" = 1),
	CONSTRAINT "binding_subject" CHECK(("binding"."subject_kind" IS NULL) = ("binding"."subject_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE `made` (
	`subject_kind` text NOT NULL,
	`subject_id` text NOT NULL,
	`plan_call_id` text,
	`name` text,
	`made` integer NOT NULL,
	PRIMARY KEY(`subject_kind`, `subject_id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `made_part` ON `made` (`plan_call_id`,`subject_kind`);