-- A workflow run's side effect is no longer ever held (GRA-1940): only
-- the retired restricted mode held one, and no core signs a call
-- restricted any more. One still held from before is declined
-- here, its key spent as declined, as a decline in code spends it
-- (held-deletions.ts), so its run's step, run again, fails with
-- `connect.declined`. Pre-launch staging data only: accepted without the
-- `connection.action.dropped` event a decline in code records.
INSERT INTO `idempotent_calls` (`subject_type`, `subject_id`, `on_behalf_of`, `connection_id`, `action`, `idempotency_key`, `input_hash`, `state`, `output`, `provenance`, `created_at`, `claimed_at`, `connector_version`, `resource`, `input`, `origin`, `list_id`)
SELECT `subject_type`, `subject_id`, `on_behalf_of`, `connection_id`, `action`, `idempotency_key`, `input_hash`, 'declined', 'restricted.retired', NULL, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000, NULL, `resource`, NULL, NULL, ''
FROM `pending_actions` WHERE `mode` = 'workflow'
ON CONFLICT (`subject_type`, `subject_id`, `on_behalf_of`, `connection_id`, `action`, `idempotency_key`) DO UPDATE SET `state` = excluded.`state`, `output` = excluded.`output`, `claimed_at` = excluded.`claimed_at`, `input` = NULL, `origin` = NULL
WHERE `idempotent_calls`.`state` = 'freed' AND `idempotent_calls`.`input_hash` = excluded.`input_hash`;
--> statement-breakpoint
DELETE FROM `pending_actions` WHERE `mode` = 'workflow';
