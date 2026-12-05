-- The hashes that keep erased people out are keyed from ERASURE_KEY now
-- (key version 2, erased-people.ts), which no rotation changes, no
-- longer from the auth secret (version 1). A hash of an address or
-- subject the erasure deleted can't be made again under the new key, so
-- those of version 1 keep nobody out from here on: each erasure keeps its
-- record and its name, without a hash that matches nothing, as a released
-- address has none.
--
-- First, it refuses to run while an erasure's `interview` or `channels`
-- area is still pending: those find the staff list's entries and the
-- invitations under the address that was theirs by its hash, which this
-- clears, so they would leave both behind. The deploy fails before core
-- changes; the running version's clock finishes them, and the next deploy
-- goes on. Its check is a table of its own, gone once it passed.
--
-- Applied again after a partial run, it checks again and changes nothing
-- more.
CREATE TABLE IF NOT EXISTS `erasure_key_cutover` (
	`pending` integer NOT NULL,
	CONSTRAINT `finish_pending_erasures_first` CHECK(`pending` = 0)
);
--> statement-breakpoint
INSERT INTO `erasure_key_cutover` SELECT count(*) FROM `person_erasure_areas` WHERE `area` IN ('interview', 'channels') AND `state` = 'pending';
--> statement-breakpoint
DROP TABLE `erasure_key_cutover`;
--> statement-breakpoint
UPDATE `person_erasures` SET `email_hash` = NULL WHERE `email_key_version` = 1;
--> statement-breakpoint
DELETE FROM `erased_subjects` WHERE `key_version` = 1;
