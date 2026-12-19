CREATE TABLE `__new_opportunity_dismissals` (
    `id` text NOT NULL,
    `routine` text NOT NULL,
    `reason` text,
    `evidence` text NOT NULL,
    `created_at` integer NOT NULL,
    PRIMARY KEY(`routine`, `evidence`)
);
--> statement-breakpoint
INSERT INTO `__new_opportunity_dismissals` (id, routine, reason, evidence, created_at)
SELECT lower(hex(randomblob(16))), routine, reason, evidence, created_at FROM `opportunity_dismissals`;
--> statement-breakpoint
DROP TABLE `opportunity_dismissals`;
--> statement-breakpoint
ALTER TABLE `__new_opportunity_dismissals` RENAME TO `opportunity_dismissals`;
--> statement-breakpoint
CREATE UNIQUE INDEX `opportunity_dismissals_id_idx` ON `opportunity_dismissals` (`id`);
