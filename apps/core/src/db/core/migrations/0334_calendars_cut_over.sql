-- A person's own calendar (feed `calendar`, place `own`) is read by
-- connect's declared sync from now on (brain-sync.ts `applyBrainPages`),
-- at the place that sync names: none for Microsoft's (`''`), the account's
-- own address for Google's, which is the row's `account` (connect lists
-- it as the account's address, `listSyncSources`). Each row and its items
-- move to that place under the same keys, so nothing is added again or
-- erased: the row becomes a declared sync's (no kind, no cursor, never
-- due, its counters reset, no page of it applied yet), and the first page
-- of connect's source of it opens a listing there, whose first complete
-- listing takes out what the calendar lost since the native sync last
-- read it. A Google row with no address has no place to move to: dropped,
-- so its items are erased once connect answers it reads it no more
-- (`completeDroppedPlaces`). What a relist noted to fetch goes.
DELETE FROM `brain_sync_catch_ups` WHERE `feed` = 'calendar';--> statement-breakpoint
UPDATE `brain_sync_items` SET `place` = (
  SELECT CASE WHEN `brain_sync_sources`.`provider` = 'google' THEN `brain_sync_sources`.`account` ELSE '' END
  FROM `brain_sync_sources`
  WHERE `brain_sync_sources`.`connection_id` = `brain_sync_items`.`connection_id` AND `brain_sync_sources`.`feed` = 'calendar' AND `brain_sync_sources`.`place` = 'own'
) WHERE `feed` = 'calendar' AND `place` = 'own' AND EXISTS (
  SELECT 1 FROM `brain_sync_sources`
  WHERE `brain_sync_sources`.`connection_id` = `brain_sync_items`.`connection_id` AND `brain_sync_sources`.`feed` = 'calendar' AND `brain_sync_sources`.`place` = 'own'
    AND (`brain_sync_sources`.`provider` = 'microsoft' OR (`brain_sync_sources`.`provider` = 'google' AND coalesce(`brain_sync_sources`.`account`, '') <> ''))
);--> statement-breakpoint
UPDATE `brain_sync_sources` SET `place` = CASE WHEN `provider` = 'google' THEN `account` ELSE '' END, `kind` = NULL, `cursor` = NULL, `listing_open` = 0, `relist_cursor` = NULL, `relisting` = 0, `relist_catch_up` = 0, `relist_since` = NULL, `seen_in` = NULL, `due_at` = 8640000000000000, `relist_at` = 8640000000000000, `lease_id` = NULL, `lease_until` = NULL, `added` = 0, `changed` = 0, `removed` = 0, `throttled` = 0 WHERE `feed` = 'calendar' AND `place` = 'own' AND (`provider` = 'microsoft' OR (`provider` = 'google' AND coalesce(`account`, '') <> ''));--> statement-breakpoint
UPDATE `brain_sync_sources` SET `kind` = NULL, `cursor` = NULL, `dropped` = 1, `relisting` = 0, `relist_catch_up` = 0, `due_at` = 8640000000000000, `relist_at` = 8640000000000000, `lease_id` = NULL, `lease_until` = NULL WHERE `feed` = 'calendar' AND `place` = 'own';
