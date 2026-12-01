CREATE TABLE `connector_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`connector` text NOT NULL,
	`source` text NOT NULL,
	`code` text NOT NULL,
	`manifest` text NOT NULL,
	`provenance` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `connector_versions_connector_idx` ON `connector_versions` (`connector`);--> statement-breakpoint
-- A connector made from a URL before this release has no version, which
-- this release reads it by: it goes, with its connections and all kept of
-- them, for an admin to add again (no backfill). Children first, for the
-- foreign keys. `composio_tool_sends` and `http_connections` can hold rows
-- only for Composio and HTTP connections: they are named so the list
-- covers every table that references a connection.
DELETE FROM `connector_blocked_tools` WHERE `connector_id` IN (SELECT `id` FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\');--> statement-breakpoint
DELETE FROM `pending_actions` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'connector' AND `server` IN (SELECT `id` FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\'));--> statement-breakpoint
DELETE FROM `idempotent_calls` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'connector' AND `server` IN (SELECT `id` FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\'));--> statement-breakpoint
DELETE FROM `call_changes` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'connector' AND `server` IN (SELECT `id` FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\'));--> statement-breakpoint
DELETE FROM `connector_events` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'connector' AND `server` IN (SELECT `id` FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\'));--> statement-breakpoint
DELETE FROM `event_sources` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'connector' AND `server` IN (SELECT `id` FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\'));--> statement-breakpoint
DELETE FROM `connection_tools` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'connector' AND `server` IN (SELECT `id` FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\'));--> statement-breakpoint
DELETE FROM `sync_picks` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'connector' AND `server` IN (SELECT `id` FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\'));--> statement-breakpoint
DELETE FROM `token_revocations` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'connector' AND `server` IN (SELECT `id` FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\'));--> statement-breakpoint
DELETE FROM `given_up_revocations` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'connector' AND `server` IN (SELECT `id` FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\'));--> statement-breakpoint
DELETE FROM `composio_tool_sends` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'connector' AND `server` IN (SELECT `id` FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\'));--> statement-breakpoint
DELETE FROM `http_connections` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'connector' AND `server` IN (SELECT `id` FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\'));--> statement-breakpoint
DELETE FROM `connection_tokens` WHERE `connection_id` IN (SELECT `id` FROM `connections` WHERE `server_kind` = 'connector' AND `server` IN (SELECT `id` FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\'));--> statement-breakpoint
DELETE FROM `connections` WHERE `server_kind` = 'connector' AND `server` IN (SELECT `id` FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\');--> statement-breakpoint
DELETE FROM `oauth_flows` WHERE `provider` IN (SELECT `id` FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\');--> statement-breakpoint
DELETE FROM `connectors` WHERE `id` LIKE 'mcp\_%' ESCAPE '\';--> statement-breakpoint
-- The rows left are built-ins', and `server`, which every writer sets,
-- holds no null: the table is built again, its rows taken out and put
-- back. D1 runs a migration in one transaction with foreign keys on, and
-- checks them, deferred, as it ends: by then each blocked tool's
-- connector is back.
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `__old_connectors` AS SELECT * FROM `connectors`;--> statement-breakpoint
DROP TABLE `connectors`;--> statement-breakpoint
CREATE TABLE `connectors` (
	`id` text PRIMARY KEY NOT NULL,
	`url` text NOT NULL,
	`server` text NOT NULL,
	`version` text,
	`resource` text,
	`auth` text NOT NULL,
	`header` text,
	`issuer` text,
	`authorization_endpoint` text,
	`token_endpoint` text,
	`revocation_endpoint` text,
	`scopes` text,
	`iss_parameter` integer,
	`registration` text,
	`client_id` text,
	`client_secret` text,
	`client_authentication` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`version`) REFERENCES `connector_versions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
-- Each row's URL is its manifest's, as the URL parser writes it with no
-- query or fragment: `mcpServerKey` of it is the URL, its path's trailing
-- slashes trimmed.
INSERT INTO `connectors`("id", "url", "resource", "auth", "header", "issuer", "authorization_endpoint", "token_endpoint", "revocation_endpoint", "scopes", "iss_parameter", "registration", "client_id", "client_secret", "client_authentication", "created_by", "created_at", "server") SELECT "id", "url", "resource", "auth", "header", "issuer", "authorization_endpoint", "token_endpoint", "revocation_endpoint", "scopes", "iss_parameter", "registration", "client_id", "client_secret", "client_authentication", "created_by", "created_at", rtrim("url", '/') FROM `__old_connectors`;--> statement-breakpoint
DROP TABLE `__old_connectors`;--> statement-breakpoint
CREATE UNIQUE INDEX `connectors_server_idx` ON `connectors` (`server`);
