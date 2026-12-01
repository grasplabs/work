CREATE TABLE `connection_tool_choices` (
	`connection_id` text NOT NULL,
	`tool` text NOT NULL,
	`choice` text NOT NULL,
	`chosen_by` text NOT NULL,
	`chosen_at` integer NOT NULL,
	PRIMARY KEY(`connection_id`, `tool`),
	FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON UPDATE no action ON DELETE no action
);
