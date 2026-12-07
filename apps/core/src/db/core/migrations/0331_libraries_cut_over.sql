-- The picked SharePoint libraries (feed `libraries`) are read by connect's
-- declared sync from now on (brain-sync.ts `applyBrainPages`): their
-- places keep their rows and their items, under the same keys, so nothing
-- is added again or erased. Each place's row becomes a declared sync's: no
-- kind, no cursor, never due, before any page of it (no sequence), with a
-- listing open that connect's first listing ends, taking out what the
-- place lost since the native sync last read it. The places listed as
-- picked are kept as the picks core hid by last, under the version it
-- last hid for; the native listing of places and what a relist noted to
-- fetch go.
INSERT INTO `brain_sync_picks` (`connection_id`, `feed`, `version`, `places`) SELECT `place_row`.`connection_id`, `place_row`.`feed`, coalesce((SELECT `listing_row`.`picks_version` FROM `brain_sync_sources` AS `listing_row` WHERE `listing_row`.`connection_id` = `place_row`.`connection_id` AND `listing_row`.`feed` = `place_row`.`feed` AND `listing_row`.`place` = ':places'), 0), json_group_array(`place_row`.`place`) FROM `brain_sync_sources` AS `place_row` WHERE `place_row`.`feed` = 'libraries' AND `place_row`.`place` <> ':places' AND `place_row`.`dropped` = 0 AND `place_row`.`person_id` IS NULL GROUP BY `place_row`.`connection_id`, `place_row`.`feed`;--> statement-breakpoint
DELETE FROM `brain_sync_catch_ups` WHERE `feed` = 'libraries';--> statement-breakpoint
DELETE FROM `brain_sync_sources` WHERE `feed` = 'libraries' AND `place` = ':places';--> statement-breakpoint
UPDATE `brain_sync_sources` SET `kind` = NULL, `cursor` = NULL, `listing` = `listing` + 1, `listing_open` = 1, `relist_cursor` = NULL, `relisting` = 0, `relist_catch_up` = 0, `relist_since` = NULL, `seen_in` = NULL, `due_at` = 8640000000000000, `relist_at` = 8640000000000000, `lease_id` = NULL, `lease_until` = NULL WHERE `feed` = 'libraries';
