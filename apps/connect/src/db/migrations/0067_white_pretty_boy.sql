CREATE TABLE `ai_sign_ins` (
	`user_id` text PRIMARY KEY NOT NULL,
	`sealed` text NOT NULL,
	`access_expires_at` integer NOT NULL,
	`generation` integer NOT NULL,
	`refresh_until` integer
);
