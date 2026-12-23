-- Pre-launch hard cut (see AGENTS.md): the unified Vault AAD binds `id`, `scope`, `owner_user_id`, and `revision` to each sealed key, so legacy ciphertexts cannot be migrated in SQL without keeping legacy decryption shims.
DROP TABLE `personal_ai_provider_keys`;--> statement-breakpoint
DELETE FROM `ai_provider_keys`;--> statement-breakpoint
DROP TABLE `ai_provider_keys`;--> statement-breakpoint
CREATE TABLE `ai_provider_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`scope` text NOT NULL,
	`owner_user_id` text,
	`provider` text NOT NULL,
	`label` text,
	`revision` text NOT NULL,
	`sealed` text NOT NULL,
	`mask` text NOT NULL,
	`base_url` text,
	`max_output_tokens` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "ai_provider_keys_scope_owner" CHECK((scope = 'personal') = (owner_user_id IS NOT NULL)),
	CONSTRAINT "ai_provider_keys_compatible_endpoint" CHECK((provider = 'openai-compatible') = (base_url IS NOT NULL AND label IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_provider_keys_org_provider_idx` ON `ai_provider_keys` (`provider`) WHERE scope = 'organization' AND provider <> 'openai-compatible';--> statement-breakpoint
CREATE UNIQUE INDEX `ai_provider_keys_personal_provider_idx` ON `ai_provider_keys` (`owner_user_id`,`provider`) WHERE scope = 'personal' AND provider <> 'openai-compatible';--> statement-breakpoint
CREATE INDEX `ai_provider_keys_owner_idx` ON `ai_provider_keys` (`owner_user_id`);
