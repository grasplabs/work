DROP INDEX `connectors_server_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `connectors_builtin_server_idx` ON `connectors` (`server`) WHERE "connectors"."version" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `connectors_url_server_idx` ON `connectors` (`server`) WHERE "connectors"."version" IS NOT NULL;