DROP INDEX `binding_approvals_declaration_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `binding_approvals_declaration_idx` ON `binding_approvals` (`subject_type`,`subject_id`,`alias`,`kind`,`contract_id`,`declaration_hash`,CASE WHEN subject_type = 'workflow' AND kind = 'connector' THEN reviewed_version ELSE 0 END) WHERE "binding_approvals"."status" = 'active';--> statement-breakpoint
-- Retention used to remove approved seals. A swept App version can be
-- sealed again, so its number alone cannot identify what was reviewed.
-- Each workflow approval survives only for its immutable reviewed version.
-- Previously shared approvals no longer authorize other versions' runs.
UPDATE binding_approvals AS approval
SET status = 'revoked', revoked_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE subject_type = 'app' AND kind = 'connector' AND status = 'active'
  AND NOT EXISTS (SELECT 1 FROM sdk_release_manifests AS reviewed
    WHERE reviewed.app_id = approval.subject_id AND reviewed.version = approval.reviewed_version
      AND reviewed.sealed_at <= approval.approved_at);
--> statement-breakpoint
-- One system event for this migration in the deployment's own audit log.
INSERT INTO audit_outbox(id, event, created_at)
SELECT id, json_object('id', id, 'at', strftime('%Y-%m-%dT%H:%M:%fZ','now'),
  'source', 'core', 'actor', json_object('type','system'),
  'action', 'app.resource_binding.revoked', 'provenance', json_array(),
  'detail', json_object('count', changes(), 'reason', 'reviewed_seal_missing')),
  CAST(unixepoch('subsec') * 1000 AS INTEGER)
FROM (SELECT 'c50ff5eb-f2ec-43b8-b3cc-129be90dc738' AS id) WHERE changes() > 0;
