CREATE TABLE `home_briefs` (
	`id` integer PRIMARY KEY NOT NULL,
	`claim` text,
	`claimed_at` integer,
	`brief` text,
	`made_by` text,
	CONSTRAINT "home_briefs_one_row" CHECK("home_briefs"."id" = 1),
	CONSTRAINT "home_briefs_claim" CHECK(("home_briefs"."claim" IS NULL) = ("home_briefs"."claimed_at" IS NULL)),
	CONSTRAINT "home_briefs_made_by" CHECK(("home_briefs"."brief" IS NULL) = ("home_briefs"."made_by" IS NULL))
);
