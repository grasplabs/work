CREATE TABLE `home_cards` (
	`card_key` text PRIMARY KEY NOT NULL,
	`state` text NOT NULL,
	`claim` text,
	`claimed_at` integer,
	`prepared` text,
	`attempt` integer DEFAULT 0 NOT NULL,
	CONSTRAINT "home_cards_claim" CHECK(("home_cards"."claim" IS NULL) = ("home_cards"."claimed_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE `home_spend` (
	`day` text PRIMARY KEY NOT NULL,
	`micro_dollars` integer NOT NULL
);
