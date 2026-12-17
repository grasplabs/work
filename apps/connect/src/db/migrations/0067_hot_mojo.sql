CREATE TABLE `autonomous_fences` (
	`principal` text NOT NULL,
	`responsibility` text NOT NULL,
	`generation` integer NOT NULL,
	PRIMARY KEY(`principal`, `responsibility`)
);
