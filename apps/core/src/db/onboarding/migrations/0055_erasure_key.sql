-- The hashes that keep erased people's addresses off the list are keyed
-- from core's ERASURE_KEY now (erased-people.ts), no longer from its auth
-- secret. Every hash here was made under the old key: it matches no
-- address hashed now, and can't be made again under the new one, as the
-- address is gone. Run once as the store wakes, before anything writes a
-- hash under the new key.
DELETE FROM `erased_addresses`;--> statement-breakpoint
DELETE FROM `left_addresses`;
