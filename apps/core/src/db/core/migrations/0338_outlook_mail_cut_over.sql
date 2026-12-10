-- A person's own Outlook mailbox (Microsoft's feed `mail`, a place per
-- folder) is read by connect's declared sync of the same name from now on
-- (brain-sync.ts `applyBrainPages`), at the same folders, saying each
-- message and attachment under the ID and version the native sync gave
-- it: each folder's row and its items stay under their keys, so nothing
-- is added again or erased. The row becomes a declared sync's: no kind,
-- no cursor, never due, its counters reset, no page of it applied yet.
-- The first page of connect's source of it opens a listing there, whose
-- first complete listing takes out what the folder lost since the native
-- sync last read it; a folder connect's list of them no longer names is
-- dropped and erased (`hideUnpickedPlaces`). The native sync's listing
-- of the folders (place `:places`) goes, and what a relist noted to
-- fetch.
DELETE FROM `brain_sync_catch_ups` WHERE `feed` = 'mail' AND `connection_id` IN (SELECT `connection_id` FROM `brain_sync_sources` WHERE `feed` = 'mail' AND `provider` = 'microsoft');--> statement-breakpoint
DELETE FROM `brain_sync_sources` WHERE `feed` = 'mail' AND `provider` = 'microsoft' AND `place` = ':places';--> statement-breakpoint
UPDATE `brain_sync_sources` SET `kind` = NULL, `cursor` = NULL, `listing_open` = 0, `relist_cursor` = NULL, `relisting` = 0, `relist_catch_up` = 0, `relist_since` = NULL, `seen_in` = NULL, `due_at` = 8640000000000000, `relist_at` = 8640000000000000, `lease_id` = NULL, `lease_until` = NULL, `added` = 0, `changed` = 0, `removed` = 0, `throttled` = 0 WHERE `feed` = 'mail' AND `provider` = 'microsoft';
