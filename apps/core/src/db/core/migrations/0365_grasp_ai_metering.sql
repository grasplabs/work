CREATE TABLE `grasp_ai_months` (
	`period` text PRIMARY KEY NOT NULL,
	`spent_nanos` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `grasp_ai_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`period` text NOT NULL,
	`model` text NOT NULL,
	`prices` text NOT NULL,
	`reserved_nanos` integer NOT NULL,
	`held_nanos` integer NOT NULL,
	`state` text NOT NULL,
	`provider_request_id` text,
	`cache_write_hour_tokens` integer,
	`created_at` integer NOT NULL,
	`ended_at` integer
);
--> statement-breakpoint
CREATE INDEX `grasp_ai_holds_idx` ON `grasp_ai_requests` (`period`,`held_nanos`) WHERE held_nanos > 0;--> statement-breakpoint
CREATE INDEX `grasp_ai_period_idx` ON `grasp_ai_requests` (`period`);--> statement-breakpoint
CREATE INDEX `grasp_ai_created_idx` ON `grasp_ai_requests` (`created_at`);--> statement-breakpoint
ALTER TABLE `model_usage` ADD `cost_nanos` integer;
--> statement-breakpoint
-- Preserve spend already recorded in the open month without promoting any
-- historical overview entry to a reconciled request.
INSERT INTO grasp_ai_months (period, spent_nanos)
SELECT period, sum(CAST(round(cost * 1000000000) AS INTEGER))
FROM model_usage WHERE credential = 'platform' AND feature = 'organization'
GROUP BY period;
--> statement-breakpoint
-- model_usage is append-only until its retention sweep, but for an estimate
-- staff settle (grasp_ai_settled). INSERT OR IGNORE
-- for a replay of a committed response does not fire the insert trigger.
CREATE TRIGGER grasp_ai_spent AFTER INSERT ON model_usage
WHEN NEW.credential = 'platform' AND NEW.feature = 'organization' AND (NEW.estimated = 0 OR NEW.cost_nanos IS NULL)
BEGIN
  INSERT INTO grasp_ai_months(period, spent_nanos)
  VALUES (NEW.period, coalesce(NEW.cost_nanos, CAST(round(NEW.cost * 1000000000) AS INTEGER)))
  ON CONFLICT(period) DO UPDATE SET spent_nanos = spent_nanos + excluded.spent_nanos;
END;
--> statement-breakpoint
-- The one update: staff settle an estimate, which never counted, at the
-- provider's own count (grasp-ai.ts). It counts then, once.
CREATE TRIGGER grasp_ai_settled AFTER UPDATE OF estimated ON model_usage
WHEN NEW.credential = 'platform' AND NEW.feature = 'organization' AND OLD.estimated = 1 AND OLD.cost_nanos IS NOT NULL AND NEW.estimated = 0
BEGIN
  INSERT INTO grasp_ai_months(period, spent_nanos)
  VALUES (NEW.period, NEW.cost_nanos)
  ON CONFLICT(period) DO UPDATE SET spent_nanos = spent_nanos + excluded.spent_nanos;
END;
--> statement-breakpoint
CREATE TRIGGER grasp_ai_expired AFTER DELETE ON model_usage
WHEN OLD.credential = 'platform' AND OLD.feature = 'organization' AND (OLD.estimated = 0 OR OLD.cost_nanos IS NULL)
BEGIN
  UPDATE grasp_ai_months SET spent_nanos = spent_nanos - coalesce(OLD.cost_nanos, CAST(round(OLD.cost * 1000000000) AS INTEGER))
  WHERE period = OLD.period;
END;
--> statement-breakpoint
-- Keep a saved organization configuration on its own source, even
-- when the source used to be implicit. Only staff can grant access.
INSERT OR IGNORE INTO org_settings(kind, value, updated_at)
SELECT 'ai_source', '{"source":"own"}', updated_at FROM org_settings
WHERE kind = 'ai_models';
