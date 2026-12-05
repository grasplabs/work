-- The hashes that keep erased people out are keyed from ERASURE_KEY now
-- (key version 2, erased-people.ts), which no rotation changes, no
-- longer from the auth secret (version 1). A hash of an address or
-- subject the erasure deleted can't be made again under the new key, so
-- those of version 1 keep nobody out from here on: each erasure keeps its
-- record and its name, without a hash that matches nothing, as a released
-- address has none.
--
-- Applied again after a partial run, it changes nothing more.
UPDATE `person_erasures` SET `email_hash` = NULL WHERE `email_key_version` = 1;
--> statement-breakpoint
DELETE FROM `erased_subjects` WHERE `key_version` = 1;
