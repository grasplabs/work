-- Whose places a row is: a person's own connection's listed places (a
-- mailbox's folders) are kept as that person's, an admin's picks on a
-- shared connection as no one's. Every row kept until now is an admin's
-- picks, as nothing kept a person's listed places before: no person.
ALTER TABLE `brain_sync_picks` ADD `person_id` text;
