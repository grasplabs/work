-- A workflow run's side effect is no longer ever held (GRA-1940): only
-- the retired restricted mode held one, and since release 26.11.960 no
-- core signs a call restricted. One still held from before is declined
-- here, its key spent as declined, as a decline in code spends it
-- (held-deletions.ts), so its run's step, run again, fails with
-- `connect.declined`. Pre-launch staging data only: accepted without the
-- `connection.action.dropped` event a decline in code records.
-- contract: change values idempotent_calls: release 26.11.960 removed the last use
-- contract: change values idempotent_calls.state: release 26.11.960 removed the last use
-- contract: change values idempotent_calls.output: release 26.11.960 removed the last use
-- contract: change values idempotent_calls.claimed_at: release 26.11.960 removed the last use
-- contract: change values idempotent_calls.input: release 26.11.960 removed the last use
-- contract: change values idempotent_calls.origin: release 26.11.960 removed the last use
-- contract: delete rows pending_actions: release 26.11.960 removed the last use
INSERT INTO `idempotent_calls` (`subject_type`, `subject_id`, `on_behalf_of`, `connection_id`, `action`, `idempotency_key`, `input_hash`, `state`, `output`, `provenance`, `created_at`, `claimed_at`, `connector_version`, `resource`, `input`, `origin`, `list_id`)
SELECT `subject_type`, `subject_id`, `on_behalf_of`, `connection_id`, `action`, `idempotency_key`, `input_hash`, 'declined', 'restricted.retired', NULL, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000, NULL, `resource`, NULL, NULL, ''
FROM `pending_actions` WHERE `mode` = 'workflow'
ON CONFLICT (`subject_type`, `subject_id`, `on_behalf_of`, `connection_id`, `action`, `idempotency_key`) DO UPDATE SET `state` = excluded.`state`, `output` = excluded.`output`, `claimed_at` = excluded.`claimed_at`, `input` = NULL, `origin` = NULL
WHERE `idempotent_calls`.`state` = 'freed' AND `idempotent_calls`.`input_hash` = excluded.`input_hash`;
--> statement-breakpoint
DELETE FROM `pending_actions` WHERE `mode` = 'workflow';
