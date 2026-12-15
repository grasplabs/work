-- By hand: Grasp no longer connects apps through Composio, which held a
-- connection's tokens in its own cloud. Each Composio connection goes,
-- with everything connect kept of it, and Composio's own tables and
-- columns with it: no backfill, nothing to keep. People connect those
-- apps again through a built-in connector where there is one. Core keeps
-- the grants and bindings that named one, as records of what was granted:
-- they bind nothing now (core's resource-connector.ts).
--
-- The admin sends a migration as one query, which D1 doesn't promise to
-- apply whole (apps/deployer/src/cloudflare/workers.ts,
-- `applyD1Migrations`): one cut off part way is applied again from the
-- start. So each statement before the columns are dropped is safe to run
-- again on what any earlier part left.
--
-- First, where there is one, one event saying a release removed them:
-- how many were still connected, how many calls still held for a person
-- to confirm (not those whose day ended, which only decline as expired),
-- and how many calls of unknown outcome, those whose call may still be
-- out included (connect's idempotency.ts `isUnknown`). Written to the
-- outbox, as recordEvents writes it, and only while the outbox doesn't
-- hold it already.
INSERT INTO `audit_outbox` (`id`, `event`, `created_at`) SELECT `event_id`, json_object('id', `event_id`, 'at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'source', 'connect', 'actor', json_object('type', 'system'), 'action', 'connection.toolkits_removed', 'provenance', json_array(), 'detail', json_object('connections', (SELECT count(*) FROM `connections` WHERE `server_kind` = 'composio' AND `status` <> 'disconnected'), 'heldActions', (SELECT count(*) FROM `pending_actions` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'composio') AND (`ends_at` IS NULL OR `ends_at` > CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))), 'unknownCalls', (SELECT count(*) FROM `idempotent_calls` WHERE `state` IN ('unknown', 'running') AND `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'composio')))), CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM (SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))) AS `event_id`) WHERE EXISTS (SELECT 1 FROM `connections` WHERE `server_kind` = 'composio') AND NOT EXISTS (SELECT 1 FROM `audit_outbox` WHERE json_extract(`event`, '$.action') = 'connection.toolkits_removed');--> statement-breakpoint
-- Children first, for the foreign keys: every table that references a
-- connection.
DELETE FROM `pending_actions` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'composio');--> statement-breakpoint
DELETE FROM `idempotent_calls` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'composio');--> statement-breakpoint
DELETE FROM `call_changes` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'composio');--> statement-breakpoint
DELETE FROM `connector_events` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'composio');--> statement-breakpoint
DELETE FROM `event_sources` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'composio');--> statement-breakpoint
DELETE FROM `connection_tools` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'composio');--> statement-breakpoint
DELETE FROM `connection_tool_choices` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'composio');--> statement-breakpoint
DELETE FROM `sync_picks` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'composio');--> statement-breakpoint
DELETE FROM `brain_listed_places` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'composio');--> statement-breakpoint
DELETE FROM `brain_listings` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'composio');--> statement-breakpoint
DELETE FROM `token_revocations` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'composio');--> statement-breakpoint
DELETE FROM `given_up_revocations` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'composio');--> statement-breakpoint
DELETE FROM `connection_tokens` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'composio');--> statement-breakpoint
-- Composio's own: its flows under way, the tool lists sent to it, and
-- what connect still had to delete at Composio, which is left for Grasp
-- to delete there by hand.
DROP TABLE IF EXISTS `composio_tool_sends`;--> statement-breakpoint
DROP TABLE IF EXISTS `composio_cleanups`;--> statement-breakpoint
DROP TABLE IF EXISTS `composio_flows`;--> statement-breakpoint
DELETE FROM `connections` WHERE `server_kind` = 'composio';--> statement-breakpoint
-- Last, the columns only Composio connections used: the index naming one
-- goes first, as SQLite drops no column an index names.
DROP INDEX IF EXISTS `connections_key_toolkit_idx`;--> statement-breakpoint
ALTER TABLE `connections` DROP COLUMN `composio_server_id`;--> statement-breakpoint
ALTER TABLE `connections` DROP COLUMN `composio_session_id`;--> statement-breakpoint
ALTER TABLE `connections` DROP COLUMN `composio_auth_config_id`;--> statement-breakpoint
ALTER TABLE `connections` DROP COLUMN `composio_auth`;--> statement-breakpoint
ALTER TABLE `connections` DROP COLUMN `tools`;--> statement-breakpoint
ALTER TABLE `connections` DROP COLUMN `tools_sent_seq`;--> statement-breakpoint
ALTER TABLE `connections` DROP COLUMN `tools_settled_seq`;--> statement-breakpoint
ALTER TABLE `connections` DROP COLUMN `tools_sync_failures`;--> statement-breakpoint
ALTER TABLE `connections` DROP COLUMN `tools_sync_retry_at`;