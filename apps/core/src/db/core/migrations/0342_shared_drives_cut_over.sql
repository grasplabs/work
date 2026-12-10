-- The shared drives an admin picked on a shared Google connection (feed
-- `shared-drives`, Google's alone) are read by connect's declared sync of
-- the same name from now on (brain-sync.ts `applyBrainPages`): their
-- places keep their rows and their items, under the same keys and in the
-- shared store, read by the place's group as before, so nothing is added
-- again or erased. Each file keeps its marker: both syncs name a version
-- by Drive's own `version`, and the native sync kept a file's text only at
-- that version (it read the version again after the bytes and gave
-- nothing for a file that changed in between), so a file still at it is
-- held and one changed since is read and added under its key. Each
-- place's row becomes a declared sync's: no kind, no cursor, never due,
-- its counters reset, before any page of it (no source recorded); a place
-- un-picked and not erased yet stays dropped, erased once connect reads it
-- no more. The first page of connect's source of a place opens a listing
-- there, whose first complete listing takes out what the drive lost since
-- the native sync last read it. The picks are connect's, which core's copy
-- follows from the first run on (`syncAtConnect`); the native listing of
-- places and what a relist noted to fetch go.
DELETE FROM `brain_sync_catch_ups` WHERE `feed` = 'shared-drives';--> statement-breakpoint
DELETE FROM `brain_sync_sources` WHERE `feed` = 'shared-drives' AND `place` = ':places';--> statement-breakpoint
UPDATE `brain_sync_sources` SET `kind` = NULL, `cursor` = NULL, `listing_open` = 0, `relist_cursor` = NULL, `relisting` = 0, `relist_catch_up` = 0, `relist_since` = NULL, `seen_in` = NULL, `due_at` = 8640000000000000, `relist_at` = 8640000000000000, `lease_id` = NULL, `lease_until` = NULL, `added` = 0, `changed` = 0, `removed` = 0, `throttled` = 0 WHERE `feed` = 'shared-drives';
