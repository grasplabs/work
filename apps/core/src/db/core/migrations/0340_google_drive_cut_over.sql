-- A person's own Google Drive (Google's feed `drive`, place `own`) is read
-- by connect's declared sync from now on (brain-sync.ts `applyBrainPages`),
-- which takes no place (`''`) and names each file by the ID the native
-- sync gave it (Drive's file ID): each row and its items move there under
-- the same keys and stores, so a shared file stays with the people it is
-- shared with, and an owner's own file with its owner. Only Google's:
-- Microsoft's OneDrive is feed `drive` at place `own` too, and stays on
-- its native sync. The row becomes a declared sync's: no kind, no cursor,
-- never due, its counters reset, no page of it applied yet; its tenant and
-- account stay, and every run writes them again as connect confirms them.
-- Each file keeps its marker: both syncs name a version by Drive's own
-- `version`, and the native sync kept a file's text only at the version
-- its readers were read at (it read the version again after the bytes),
-- so a file still at that version is held, its readers set again at the
-- same version, and one changed since is read and added under its key.
-- Nothing is erased for it, and an erase a stopped run owed stays owed. The first page of connect's source of it opens a listing there,
-- whose first complete listing takes out what the Drive lost since the
-- native sync last read it. What a relist noted to fetch goes.
DELETE FROM `brain_sync_catch_ups` WHERE `feed` = 'drive' AND `connection_id` IN (SELECT `connection_id` FROM `brain_sync_sources` WHERE `feed` = 'drive' AND `place` = 'own' AND `provider` = 'google');--> statement-breakpoint
UPDATE `brain_sync_items` SET `place` = '' WHERE `feed` = 'drive' AND `place` = 'own' AND `connection_id` IN (SELECT `connection_id` FROM `brain_sync_sources` WHERE `feed` = 'drive' AND `place` = 'own' AND `provider` = 'google');--> statement-breakpoint
UPDATE `brain_sync_sources` SET `place` = '', `kind` = NULL, `cursor` = NULL, `listing_open` = 0, `relist_cursor` = NULL, `relisting` = 0, `relist_catch_up` = 0, `relist_since` = NULL, `seen_in` = NULL, `due_at` = 8640000000000000, `relist_at` = 8640000000000000, `lease_id` = NULL, `lease_until` = NULL, `added` = 0, `changed` = 0, `removed` = 0, `throttled` = 0 WHERE `feed` = 'drive' AND `place` = 'own' AND `provider` = 'google';
