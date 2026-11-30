-- The contract of core's tables that nothing reads or writes (expand,
-- then contract): each marker names the first release published from the
-- commit that removed its last reader or writer, by `git log -S` on its
-- drizzle export and its name, and that commit's CI run on main. Children
-- go before their parents.
-- contract: drop table run_evidence_holds: release 26.11.68 removed the last use
-- contract: drop table app_statistic_steps: release 26.11.210 removed the last use
-- contract: drop table app_statistics: release 26.11.210 removed the last use
-- contract: drop table workflow_model_waits: release 26.11.236 removed the last use
-- contract: drop table workflow_emitted_events: release 26.11.237 removed the last use
-- contract: drop table build_leases: release 26.11.273 removed the last use
-- contract: drop table build_receipts: release 26.11.273 removed the last use
-- contract: drop table jwks: release 26.11.274 removed the last use
-- contract: drop table business_store_members: release 26.11.277 removed the last use
-- contract: drop table sdk_store_owners: release 26.11.277 removed the last use
-- contract: drop table workflow_stores: release 26.11.277 removed the last use
-- contract: drop table sdk_artifact_candidates: release 26.11.280 removed the last use
-- contract: drop table sdk_artifact_deletions: release 26.11.280 removed the last use
-- contract: drop table sdk_release_artifacts: release 26.11.280 removed the last use
-- contract: drop table sdk_release_tombstones: release 26.11.280 removed the last use
-- contract: drop table dependency_admission_refusals: release 26.11.284 removed the last use
-- contract: drop table dependency_approvers: release 26.11.284 removed the last use
-- contract: drop table dependency_build_leases: release 26.11.284 removed the last use
-- contract: drop table dependency_locks: release 26.11.284 removed the last use
-- contract: drop table dependency_policy: release 26.11.284 removed the last use
-- contract: drop table package_cleanups: release 26.11.284 removed the last use
-- contract: drop table resource_templates: release 26.11.326 removed the last use
-- contract: drop table brain_capture_intents: release 26.11.347 removed the last use
-- contract: drop table mail_domains: release 26.11.347 removed the last use
-- contract: drop table preview_fixture_stores: release 26.11.347 removed the last use
-- contract: drop table run_mail_calls: release 26.11.347 removed the last use
-- contract: drop table run_mail_stamp_refusals: release 26.11.347 removed the last use
-- contract: drop table run_mail_stamps: release 26.11.347 removed the last use
-- contract: drop table workflow_run_controls: release 26.11.347 removed the last use
-- contract: drop table trigger_resource_versions: release 26.11.471 removed the last use
-- contract: drop table knowledge_signal_computations: release 26.11.682 removed the last use
-- contract: drop table knowledge_signals: release 26.11.682 removed the last use
-- contract: drop table run_brain_evidence: release 26.11.682 removed the last use
-- contract: drop table upload_cleanups: release 26.11.682 removed the last use
-- contract: drop table uploads: release 26.11.682 removed the last use
-- contract: drop table source_reader_pairs: release 26.11.684 removed the last use
-- contract: drop table guest_chats: release 26.11.697 removed the last use
-- contract: drop table guest_messages: release 26.11.697 removed the last use
-- contract: drop table app_visitor_codes: release 26.11.702 removed the last use
-- contract: drop table app_visitor_entries: release 26.11.702 removed the last use
-- contract: drop table app_visitor_grants: release 26.11.702 removed the last use
-- contract: drop table app_visitor_sessions: release 26.11.702 removed the last use
DROP TABLE `app_statistic_steps`;--> statement-breakpoint
DROP TABLE `app_statistics`;--> statement-breakpoint
DROP TABLE `app_visitor_codes`;--> statement-breakpoint
DROP TABLE `app_visitor_entries`;--> statement-breakpoint
DROP TABLE `app_visitor_grants`;--> statement-breakpoint
DROP TABLE `app_visitor_sessions`;--> statement-breakpoint
DROP TABLE `brain_capture_intents`;--> statement-breakpoint
DROP TABLE `build_leases`;--> statement-breakpoint
DROP TABLE `build_receipts`;--> statement-breakpoint
DROP TABLE `business_store_members`;--> statement-breakpoint
DROP TABLE `dependency_admission_refusals`;--> statement-breakpoint
DROP TABLE `dependency_approvers`;--> statement-breakpoint
DROP TABLE `dependency_build_leases`;--> statement-breakpoint
DROP TABLE `dependency_locks`;--> statement-breakpoint
DROP TABLE `dependency_policy`;--> statement-breakpoint
DROP TABLE `guest_messages`;--> statement-breakpoint
DROP TABLE `guest_chats`;--> statement-breakpoint
DROP TABLE `jwks`;--> statement-breakpoint
DROP TABLE `knowledge_signals`;--> statement-breakpoint
DROP TABLE `knowledge_signal_computations`;--> statement-breakpoint
DROP TABLE `mail_domains`;--> statement-breakpoint
DROP TABLE `package_cleanups`;--> statement-breakpoint
DROP TABLE `preview_fixture_stores`;--> statement-breakpoint
DROP TABLE `resource_templates`;--> statement-breakpoint
DROP TABLE `run_brain_evidence`;--> statement-breakpoint
DROP TABLE `run_evidence_holds`;--> statement-breakpoint
DROP TABLE `run_mail_calls`;--> statement-breakpoint
DROP TABLE `run_mail_stamp_refusals`;--> statement-breakpoint
DROP TABLE `run_mail_stamps`;--> statement-breakpoint
DROP TABLE `sdk_artifact_candidates`;--> statement-breakpoint
DROP TABLE `sdk_artifact_deletions`;--> statement-breakpoint
DROP TABLE `sdk_release_artifacts`;--> statement-breakpoint
DROP TABLE `sdk_release_tombstones`;--> statement-breakpoint
DROP TABLE `sdk_store_owners`;--> statement-breakpoint
DROP TABLE `source_reader_pairs`;--> statement-breakpoint
DROP TABLE `trigger_resource_versions`;--> statement-breakpoint
DROP TABLE `upload_cleanups`;--> statement-breakpoint
DROP TABLE `uploads`;--> statement-breakpoint
DROP TABLE `workflow_emitted_events`;--> statement-breakpoint
DROP TABLE `workflow_model_waits`;--> statement-breakpoint
DROP TABLE `workflow_run_controls`;--> statement-breakpoint
DROP TABLE `workflow_stores`;
