-- By hand: drizzle-kit splits an index's expression at its commas, so
-- `connector_trigger_holds_age` is written out whole, as the schema has it.
CREATE INDEX `connector_trigger_holds_age` ON `connector_trigger_holds` (coalesce("settled_at", "held_since"));--> statement-breakpoint
CREATE INDEX `trigger_resources_owner` ON `trigger_resources` (`owner_id`) WHERE "trigger_resources"."deleted_at" IS NULL;
