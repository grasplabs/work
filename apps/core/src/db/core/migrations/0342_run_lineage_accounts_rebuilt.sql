-- By hand: `run_lineage_accounts` keeps only a workflow's account, keyed
-- by the lineage and the workflow (`app_id` renamed `workflow_id`). The
-- rows of kinds `joined` and `rejoined` (App runs' accounts, gone with
-- them), which nothing reads, go with `kind`. Its triggers go with the
-- table it was on and are made again as migration 0112 made them.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_run_lineage_accounts` (
	`root_run_id` text NOT NULL,
	`workflow_id` text NOT NULL,
	`account_run_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`root_run_id`, `workflow_id`),
	FOREIGN KEY (`root_run_id`) REFERENCES `run_lineages`(`root_run_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_run_lineage_accounts`("root_run_id", "workflow_id", "account_run_id", "created_at") SELECT "root_run_id", "app_id", "account_run_id", "created_at" FROM `run_lineage_accounts` WHERE "kind" = 'triggered';--> statement-breakpoint
DROP TABLE `run_lineage_accounts`;--> statement-breakpoint
ALTER TABLE `__new_run_lineage_accounts` RENAME TO `run_lineage_accounts`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE TRIGGER `run_lineage_accounts_kept` BEFORE UPDATE ON `run_lineage_accounts`
BEGIN
	SELECT RAISE(ABORT, 'a lineage account is never changed');
END;
--> statement-breakpoint
CREATE TRIGGER `run_lineage_accounts_not_deleted` BEFORE DELETE ON `run_lineage_accounts`
BEGIN
	SELECT RAISE(ABORT, 'a lineage account is never deleted');
END;
