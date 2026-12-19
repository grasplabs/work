CREATE TABLE `home_sources` (
	`source` text NOT NULL,
	`item` text NOT NULL,
	`kind` text NOT NULL,
	PRIMARY KEY(`source`, `item`, `kind`)
);
--> statement-breakpoint
CREATE INDEX `home_sources_item_idx` ON `home_sources` (`item`,`kind`);
--> statement-breakpoint
-- Earlier briefs and verdicts lack complete provenance. Rebuild only the
-- derived cache. Keep the person's choices, spend and refresh cooldown.
DELETE FROM home_cards;
--> statement-breakpoint
DELETE FROM home_brief_threads;
--> statement-breakpoint
UPDATE home_briefs SET brief = NULL, made_by = NULL, claim = NULL, claimed_at = NULL;
