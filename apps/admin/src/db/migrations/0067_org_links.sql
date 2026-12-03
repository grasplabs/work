-- The admin's own links of each organization to Grasp's Stripe and Attio
-- move out of the deploy pipeline's record (clients) into a table of the
-- admin's own, the links kept as they were.
CREATE TABLE `org_links` (
	`client_id` text PRIMARY KEY NOT NULL,
	`stripe_customer_id` text,
	`attio_company_id` text
);
--> statement-breakpoint
INSERT INTO `org_links` (`client_id`, `stripe_customer_id`, `attio_company_id`)
SELECT `id`, `stripe_customer_id`, `attio_company_id` FROM `clients`
WHERE `stripe_customer_id` IS NOT NULL OR `attio_company_id` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `clients` DROP COLUMN `stripe_customer_id`;--> statement-breakpoint
ALTER TABLE `clients` DROP COLUMN `attio_company_id`;
