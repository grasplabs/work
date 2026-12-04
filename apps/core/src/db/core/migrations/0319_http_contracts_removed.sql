-- By hand: the release's catalog contracts for HTTP connections
-- (`grasp/http`, `grasp/http-read`) go with them, the trigger that
-- refuses their delete dropped for it and made again as migration 0080
-- made it, as migration 0315 did. Approvals and grants that named one
-- stay as records: they bind nothing now. Each statement is safe to run
-- again on what a cut-off run left, as the admin may send it again.
DROP TRIGGER IF EXISTS `workflow_catalog_contracts_immutable_delete`;--> statement-breakpoint
DELETE FROM `workflow_catalog_contracts` WHERE `key` IN ('grasp/http', 'grasp/http-read');--> statement-breakpoint
CREATE TRIGGER `workflow_catalog_contracts_immutable_delete` BEFORE DELETE ON `workflow_catalog_contracts` BEGIN
	SELECT RAISE(ABORT, 'workflow_catalog_contracts are immutable');
END;
