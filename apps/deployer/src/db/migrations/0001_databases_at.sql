-- Each operation's `progress.databasesAt` (src/hosting/operation.ts): the
-- release whose migrations its client's databases may have, which a move
-- to a release lacking one of them is refused by. Recorded from here on
-- before each migrate step; for an operation from before, it is set as
-- that step would have left it. An operation that reached its migrate step
-- in its last change (done, or recorded at `snapshot` or after) has its
-- own release's; one that stopped before it, the release it went on from;
-- one with neither, a first setup that never migrated, has none.
UPDATE `client_provisions`
SET `progress` = json_set(
  coalesce(`progress`, '{}'),
  '$.databasesAt',
  CASE
    WHEN `status` = 'done'
      OR `step` IN ('snapshot', 'migrations', 'connect', 'core', 'probe', 'route')
    THEN `release_id`
    ELSE `previous_release_id`
  END
)
WHERE json_extract(coalesce(`progress`, '{}'), '$.databasesAt') IS NULL
  AND (
    `status` = 'done'
    OR `step` IN ('snapshot', 'migrations', 'connect', 'core', 'probe', 'route')
    OR `previous_release_id` IS NOT NULL
  );
