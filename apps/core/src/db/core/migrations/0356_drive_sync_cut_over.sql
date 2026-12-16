-- Connect starts a fresh listing of each drive. Keep the feed, item IDs,
-- keys, generations, stores and any outstanding erasure. In particular a
-- picked shared drive keeps its place and audience. OneDrive's whole
-- account moves from 'own' to the SDK's empty place. Its old version
-- included a readers digest, so the first listing reads the bytes again.
-- Only a complete listing may sweep an item the new source did not see.
DELETE FROM `brain_sync_catch_ups`
WHERE (`feed` = 'shared-drives' AND `connection_id` IN (SELECT `connection_id` FROM `brain_sync_sources` WHERE `provider` = 'google' AND `feed` = 'shared-drives'))
   OR (`feed` = 'drive' AND `place` = 'own' AND `connection_id` IN (SELECT `connection_id` FROM `brain_sync_sources` WHERE `provider` = 'microsoft' AND `feed` = 'drive' AND `place` = 'own'));--> statement-breakpoint
DELETE FROM `brain_sync_sources` WHERE `provider` = 'google' AND `feed` = 'shared-drives' AND `place` = ':places';--> statement-breakpoint
UPDATE `brain_sync_items` SET `place` = '' WHERE `feed` = 'drive' AND `place` = 'own' AND `connection_id` IN (SELECT `connection_id` FROM `brain_sync_sources` WHERE `provider` = 'microsoft' AND `feed` = 'drive' AND `place` = 'own');--> statement-breakpoint
UPDATE `brain_sync_sources` SET
  `place` = CASE WHEN `feed` = 'drive' THEN '' ELSE `place` END,
  `kind` = NULL, `cursor` = NULL, `listing_open` = 0, `relist_cursor` = NULL,
  `relisting` = 0, `relist_catch_up` = 0, `relist_since` = NULL, `seen_in` = NULL,
  `due_at` = 8640000000000000,
  `relist_at` = coalesce(`relist_since`, `relist_at`),
  `lease_id` = NULL, `lease_until` = NULL,
  `added` = 0, `changed` = 0, `removed` = 0, `throttled` = 0
WHERE (`provider` = 'google' AND `feed` = 'shared-drives' AND `kind` IS NOT NULL)
   OR (`provider` = 'microsoft' AND `feed` = 'drive' AND `place` = 'own');--> statement-breakpoint
-- Until Connect delivers the next listing, give existing SDK sources
-- without a deadline one day from their last successful page.
UPDATE `brain_sync_sources` SET `relist_at` = `last_success_at` + 86400000
WHERE `kind` IS NULL AND `dropped` = 0 AND `last_success_at` IS NOT NULL
  AND `relist_at` = 8640000000000000;
