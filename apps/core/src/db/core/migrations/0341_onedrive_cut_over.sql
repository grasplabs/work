-- A person's own OneDrive (Microsoft's feed `drive`, place `own`) is read
-- by connect's declared sync of the same name from now on (brain-sync.ts
-- `applyBrainPages`), which takes no place (`''`) and names each file by
-- the ID the native sync gave it (its driveItem ID): each row and its items
-- move there under the same keys and stores, so a shared file stays with
-- the people it is shared with, and an owner's own file with its owner.
-- The row becomes a declared sync's: no kind, no cursor, never due, its
-- counters reset, no page of it applied yet; its tenant and account stay,
-- and every run writes them again as connect confirms them.
-- Each file keeps its marker: both syncs name a version as the file's
-- eTag, a space, and the SHA-256 in hex of its readers as JSON, by the
-- same rule (drive-sharing.ts `readersOfPermissions`, the owner named by
-- the same Entra object ID), so a file whose eTag and readers are as the
-- native sync last read them is held, its readers set again at the same
-- version, and one changed since, its sharing or a permission's expiry
-- included, is read and added under its key.
-- Nothing is erased for it, and an erase a stopped run owed stays owed.
-- The first page of connect's source of it opens a listing there, whose
-- first complete listing takes out what the drive lost since the native
-- sync last read it. What a relist noted to fetch goes.
DELETE FROM `brain_sync_catch_ups` WHERE `feed` = 'drive' AND `connection_id` IN (SELECT `connection_id` FROM `brain_sync_sources` WHERE `feed` = 'drive' AND `place` = 'own' AND `provider` = 'microsoft');--> statement-breakpoint
UPDATE `brain_sync_items` SET `place` = '' WHERE `feed` = 'drive' AND `place` = 'own' AND `connection_id` IN (SELECT `connection_id` FROM `brain_sync_sources` WHERE `feed` = 'drive' AND `place` = 'own' AND `provider` = 'microsoft');--> statement-breakpoint
UPDATE `brain_sync_sources` SET `place` = '', `kind` = NULL, `cursor` = NULL, `listing_open` = 0, `relist_cursor` = NULL, `relisting` = 0, `relist_catch_up` = 0, `relist_since` = NULL, `seen_in` = NULL, `due_at` = 8640000000000000, `relist_at` = 8640000000000000, `lease_id` = NULL, `lease_until` = NULL, `added` = 0, `changed` = 0, `removed` = 0, `throttled` = 0 WHERE `feed` = 'drive' AND `place` = 'own' AND `provider` = 'microsoft';
