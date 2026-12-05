CREATE TABLE `app_addresses` (
	`host` text PRIMARY KEY NOT NULL,
	`app_id` text NOT NULL,
	`draft` integer NOT NULL,
	FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE cascade
);
