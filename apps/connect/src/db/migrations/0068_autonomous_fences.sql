-- A local installation may have applied this table under the branch's
-- original 0067 before main assigned that number to web_search_usage.
CREATE TABLE IF NOT EXISTS `autonomous_fences` (
	`principal` text NOT NULL,
	`responsibility` text NOT NULL,
	`generation` integer NOT NULL,
	PRIMARY KEY(`principal`, `responsibility`)
);
