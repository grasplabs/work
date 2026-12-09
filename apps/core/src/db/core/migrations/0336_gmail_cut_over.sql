-- A person's own Gmail mailbox (feed `gmail`, place `own`) is read by
-- connect's declared sync from now on (brain-sync.ts `applyBrainPages`),
-- which takes no place (`''`) and says each message and attachment under
-- the ID and version the native sync gave it: each row and its items, a
-- message's attachments with it (`part_of`), move there under the same
-- keys, so nothing is added again or erased. The row becomes a declared
-- sync's: no kind, no cursor, never due, its counters reset, no page of
-- it applied yet. The first page of connect's source of it opens a
-- listing there, whose first complete listing takes out what the mailbox
-- lost since the native sync last read it. What a relist noted to fetch
-- goes. The native sync read the whole mailbox as one place, so it held
-- no removal for a move (`held_since`), and has none to carry.
DELETE FROM `brain_sync_catch_ups` WHERE `feed` = 'gmail';--> statement-breakpoint
UPDATE `brain_sync_items` SET `place` = '' WHERE `feed` = 'gmail' AND `place` = 'own';--> statement-breakpoint
UPDATE `brain_sync_sources` SET `place` = '', `kind` = NULL, `cursor` = NULL, `listing_open` = 0, `relist_cursor` = NULL, `relisting` = 0, `relist_catch_up` = 0, `relist_since` = NULL, `seen_in` = NULL, `due_at` = 8640000000000000, `relist_at` = 8640000000000000, `lease_id` = NULL, `lease_until` = NULL, `added` = 0, `changed` = 0, `removed` = 0, `throttled` = 0 WHERE `feed` = 'gmail' AND `place` = 'own';
