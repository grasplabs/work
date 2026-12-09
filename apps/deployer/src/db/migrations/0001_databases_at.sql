-- Each operation's `progress.databasesAt` (src/hosting/operation.ts): the
-- release whose migrations its client's databases may have, which a move
-- to a release lacking one of them is refused by. Recorded from here on
-- before each migrate step; set here on every operation from before it to
-- the release it is on. The only clients that exist are on staging. Where
-- this isn't exact, it errs toward refusing a move back, and any newer
-- release clears it: a row can't tell more without reading the databases
-- themselves.
UPDATE `client_provisions`
SET `progress` = json_set(coalesce(`progress`, '{}'), '$.databasesAt', `release_id`)
WHERE json_extract(coalesce(`progress`, '{}'), '$.databasesAt') IS NULL;
