-- By hand: Grasp has no HTTP connections any more (an outside API an
-- admin added by its origin and a credential). Each goes, with its sealed
-- credential and everything connect kept of it, as migration 0050 took
-- connectors away: no backfill, nothing to add again. First, where there
-- was one, one event saying a release removed them, with how many, how
-- many calls held for a person to confirm and how many calls of unknown
-- outcome went with them, in this same transaction (the outbox, as
-- recordEvents writes it). Core keeps the
-- grants and bindings that named one, as records of what was granted:
-- they bind nothing now (core's resource-connector.ts).
INSERT INTO `audit_outbox` (`id`, `event`, `created_at`) SELECT `event_id`, json_object('id', `event_id`, 'at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'source', 'connect', 'actor', json_object('type', 'system'), 'action', 'connection.http_removed', 'provenance', json_array(), 'detail', json_object('connections', (SELECT count(*) FROM `connections` WHERE `server_kind` = 'http'), 'heldActions', (SELECT count(*) FROM `pending_actions` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'http')), 'unknownCalls', (SELECT count(*) FROM `idempotent_calls` WHERE `state` = 'unknown' AND `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'http')))), CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM (SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))) AS `event_id`) WHERE EXISTS (SELECT 1 FROM `connections` WHERE `server_kind` = 'http');--> statement-breakpoint
-- Children first, for the foreign keys: every table that references a
-- connection.
DELETE FROM `pending_actions` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'http');--> statement-breakpoint
DELETE FROM `idempotent_calls` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'http');--> statement-breakpoint
DELETE FROM `call_changes` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'http');--> statement-breakpoint
DELETE FROM `connector_events` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'http');--> statement-breakpoint
DELETE FROM `event_sources` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'http');--> statement-breakpoint
DELETE FROM `connection_tools` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'http');--> statement-breakpoint
DELETE FROM `connection_tool_choices` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'http');--> statement-breakpoint
DELETE FROM `sync_picks` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'http');--> statement-breakpoint
DELETE FROM `token_revocations` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'http');--> statement-breakpoint
DELETE FROM `given_up_revocations` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'http');--> statement-breakpoint
DELETE FROM `composio_tool_sends` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'http');--> statement-breakpoint
DELETE FROM `connection_tokens` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'http');--> statement-breakpoint
DROP TABLE `http_connections`;--> statement-breakpoint
DELETE FROM `connections` WHERE `server_kind` = 'http';
