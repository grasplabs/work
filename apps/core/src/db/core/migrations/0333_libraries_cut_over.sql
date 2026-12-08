-- The picked SharePoint libraries (feed `libraries`) are read by connect's
-- declared sync from now on (brain-sync.ts `applyBrainPages`): their
-- places keep their rows and their items, under the same keys, so nothing
-- is added again or erased. Each place's row becomes a declared sync's: no
-- kind, no cursor, never due, its counters reset, before any page of it
-- (no source recorded). The first page of connect's source of it opens a
-- listing there, as any source core hasn't applied a page of does, and
-- that source's first listing takes out what the place lost since the
-- native sync last read it. The picks are connect's, which core's copy
-- follows from the first run on (`syncAtConnect`); the native listing of
-- places and what a relist noted to fetch go.
DELETE FROM `brain_sync_catch_ups` WHERE `feed` = 'libraries';--> statement-breakpoint
DELETE FROM `brain_sync_sources` WHERE `feed` = 'libraries' AND `place` = ':places';--> statement-breakpoint
UPDATE `brain_sync_sources` SET `kind` = NULL, `cursor` = NULL, `listing_open` = 0, `relist_cursor` = NULL, `relisting` = 0, `relist_catch_up` = 0, `relist_since` = NULL, `seen_in` = NULL, `due_at` = 8640000000000000, `relist_at` = 8640000000000000, `lease_id` = NULL, `lease_until` = NULL, `added` = 0, `changed` = 0, `removed` = 0, `throttled` = 0 WHERE `feed` = 'libraries';
