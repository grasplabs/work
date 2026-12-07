CREATE TABLE `brain_sync_picks` (
	`connection_id` text NOT NULL,
	`feed` text NOT NULL,
	`version` integer NOT NULL,
	`places` text NOT NULL,
	PRIMARY KEY(`connection_id`, `feed`)
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_brain_sync_sources` (
	`connection_id` text NOT NULL,
	`feed` text NOT NULL,
	`place` text NOT NULL,
	`person_id` text,
	`provider` text NOT NULL,
	`tenant` text,
	`account` text,
	`cursor` text,
	`listing` integer NOT NULL,
	`listing_open` integer NOT NULL,
	`due_at` integer NOT NULL,
	`lease_id` text,
	`lease_until` integer,
	`last_success_at` integer,
	`last_error` text,
	`added` integer NOT NULL,
	`changed` integer NOT NULL,
	`removed` integer NOT NULL,
	`relist_cursor` text,
	`relisting` integer NOT NULL,
	`relist_at` integer NOT NULL,
	`relist_since` integer,
	`leaves_owed` integer NOT NULL,
	`kind` text,
	`dropped` integer NOT NULL,
	`relist_catch_up` integer NOT NULL,
	`seen_in` integer,
	`last_error_at` integer,
	`picks_version` integer,
	`throttled` integer DEFAULT 0 NOT NULL,
	`sequence` integer,
	PRIMARY KEY(`connection_id`, `feed`, `place`)
);
--> statement-breakpoint
INSERT INTO `__new_brain_sync_sources`("connection_id", "feed", "place", "person_id", "provider", "tenant", "account", "cursor", "listing", "listing_open", "due_at", "lease_id", "lease_until", "last_success_at", "last_error", "added", "changed", "removed", "relist_cursor", "relisting", "relist_at", "relist_since", "leaves_owed", "kind", "dropped", "relist_catch_up", "seen_in", "last_error_at", "picks_version", "throttled") SELECT "connection_id", "feed", "place", "person_id", "provider", "tenant", "account", "cursor", "listing", "listing_open", "due_at", "lease_id", "lease_until", "last_success_at", "last_error", "added", "changed", "removed", "relist_cursor", "relisting", "relist_at", "relist_since", "leaves_owed", "kind", "dropped", "relist_catch_up", "seen_in", "last_error_at", "picks_version", "throttled" FROM `brain_sync_sources`;--> statement-breakpoint
DROP TABLE `brain_sync_sources`;--> statement-breakpoint
ALTER TABLE `__new_brain_sync_sources` RENAME TO `brain_sync_sources`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `brain_sync_sources_due_idx` ON `brain_sync_sources` (`due_at`);--> statement-breakpoint
CREATE INDEX `brain_sync_sources_person_idx` ON `brain_sync_sources` (`person_id`,`dropped`);--> statement-breakpoint
-- The picked SharePoint libraries (feed `libraries`) are read by connect's
-- declared sync from now on (brain-sync.ts `applyBrainPages`): their
-- places keep their rows and their items, under the same keys, so nothing
-- is added again or erased; each place's row becomes a declared sync's,
-- with no cursor, never due, before any page of it (sequence 0), with a
-- listing open that connect's first listing ends, taking out what the
-- place lost since the native sync last read it; the places listed as
-- picked are kept as the picks core hid by last, under
-- the version it last hid for; the native listing of places and what a
-- relist noted to fetch go.
INSERT INTO `brain_sync_picks` (`connection_id`, `feed`, `version`, `places`) SELECT `place_row`.`connection_id`, `place_row`.`feed`, coalesce((SELECT `listing_row`.`picks_version` FROM `brain_sync_sources` AS `listing_row` WHERE `listing_row`.`connection_id` = `place_row`.`connection_id` AND `listing_row`.`feed` = `place_row`.`feed` AND `listing_row`.`place` = ':places'), 0), json_group_array(`place_row`.`place`) FROM `brain_sync_sources` AS `place_row` WHERE `place_row`.`feed` = 'libraries' AND `place_row`.`place` <> ':places' AND `place_row`.`dropped` = 0 AND `place_row`.`person_id` IS NULL GROUP BY `place_row`.`connection_id`, `place_row`.`feed`;--> statement-breakpoint
DELETE FROM `brain_sync_catch_ups` WHERE `feed` = 'libraries';--> statement-breakpoint
DELETE FROM `brain_sync_sources` WHERE `feed` = 'libraries' AND `place` = ':places';--> statement-breakpoint
UPDATE `brain_sync_sources` SET `sequence` = 0, `kind` = NULL, `cursor` = NULL, `listing` = `listing` + 1, `listing_open` = 1, `relist_cursor` = NULL, `relisting` = 0, `relist_catch_up` = 0, `relist_since` = NULL, `seen_in` = NULL, `due_at` = 8640000000000000, `relist_at` = 8640000000000000, `lease_id` = NULL, `lease_until` = NULL WHERE `feed` = 'libraries';
