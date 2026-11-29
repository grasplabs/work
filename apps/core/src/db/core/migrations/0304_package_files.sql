CREATE TABLE `package_files` (
	`key` text NOT NULL,
	`name` text NOT NULL,
	`package` text NOT NULL,
	`sha256` text NOT NULL,
	`bytes` integer NOT NULL,
	`gzip` integer NOT NULL,
	`imports` text NOT NULL,
	`lazy` text NOT NULL,
	`kit` text NOT NULL,
	`has_default` integer NOT NULL,
	`built_at` integer NOT NULL,
	PRIMARY KEY(`key`, `name`)
);
--> statement-breakpoint
CREATE TABLE `package_keys` (
	`key` text NOT NULL,
	`graph_hash` text NOT NULL,
	PRIMARY KEY(`key`, `graph_hash`)
);
