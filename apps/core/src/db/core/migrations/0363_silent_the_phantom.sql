CREATE TABLE `teammate_drafts` (
	`teammate_id` text NOT NULL,
	`draft_id` text NOT NULL,
	`sync_version` integer NOT NULL,
	`state` text NOT NULL,
	`failure` text,
	`due_at` integer,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`teammate_id`, `draft_id`),
	FOREIGN KEY (`teammate_id`) REFERENCES `teammates`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "teammate_drafts_valid_0" CHECK(sync_version>0 and state in ('writing','review','dismissed') and (failure is null or failure='writing'))
);
--> statement-breakpoint
CREATE INDEX `teammate_drafts_teammate_id_state_updated_at_draft_id_idx` ON `teammate_drafts` (`teammate_id`,`state`,`updated_at`,`draft_id`);--> statement-breakpoint
CREATE TABLE `teammate_erasures` (
	`teammate_id` text NOT NULL,
	`kind` text NOT NULL,
	`lookup` text NOT NULL,
	`key_version` integer,
	`phase` text NOT NULL,
	`operation_id` text,
	`next_at` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	`completed_at` integer,
	PRIMARY KEY(`teammate_id`, `kind`, `lookup`),
	FOREIGN KEY (`teammate_id`) REFERENCES `teammates`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "teammate_erasures_valid_0" CHECK(kind in ('person','address','teammate') and (kind='address')=(key_version is not null)),
	CONSTRAINT "teammate_erasures_valid_1" CHECK(phase in ('touched','pending','done') and attempts>=0 and (phase='pending')=(next_at is not null) and (phase='done')=(completed_at is not null) and (phase='touched')=(operation_id is null))
);
--> statement-breakpoint
CREATE INDEX `teammate_erasures_kind_lookup_teammate_id_idx` ON `teammate_erasures` (`kind`,`lookup`,`teammate_id`);--> statement-breakpoint
CREATE INDEX `teammate_erasures_phase_next_at_teammate_id_idx` ON `teammate_erasures` (`phase`,`next_at`,`teammate_id`);--> statement-breakpoint
CREATE INDEX `teammate_erasures_operation_id_phase_idx` ON `teammate_erasures` (`operation_id`,`phase`);--> statement-breakpoint
CREATE TABLE `teammates` (
	`id` text PRIMARY KEY NOT NULL,
	`create_key` text NOT NULL,
	`create_hash` text NOT NULL,
	`state` text NOT NULL,
	`generation` integer NOT NULL,
	`owner_id` text,
	`backup_id` text,
	`name` text,
	`role` text,
	`hue` text,
	`starter` text,
	`outside_mail` text,
	`erasure_floor` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "teammates_valid_0" CHECK(state in ('active','paused','erased') and generation>0 and erasure_floor>=0),
	CONSTRAINT "teammates_valid_1" CHECK(state!='active' or owner_id is not null),
	CONSTRAINT "teammates_valid_2" CHECK(backup_id is null or (owner_id is not null and backup_id!=owner_id)),
	CONSTRAINT "teammates_valid_3" CHECK((state='erased' and owner_id is null and backup_id is null and name is null and role is null and starter is null and hue is null and outside_mail is null) or (state!='erased' and name is not null and role is not null and starter is not null and hue is not null and outside_mail is not null)),
	CONSTRAINT "teammates_valid_4" CHECK(starter in ('answers','quotes','demos') and hue in ('meadow','coral','ocean','iris','amber','rose') and outside_mail in ('review','off'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `teammates_create_key_unique` ON `teammates` (`create_key`);--> statement-breakpoint
CREATE INDEX `teammates_owner_id_state_id_idx` ON `teammates` (`owner_id`,`state`,`id`);--> statement-breakpoint
CREATE INDEX `teammates_backup_id_state_id_idx` ON `teammates` (`backup_id`,`state`,`id`);--> statement-breakpoint
CREATE INDEX `teammates_state_name_id_idx` ON `teammates` (`state`,`name`,`id`);--> statement-breakpoint
UPDATE org_settings SET kind='member_teammates' WHERE kind='own_agents';
--> statement-breakpoint
UPDATE apps SET link=NULL WHERE link='teammates';

--> statement-breakpoint
-- Both directory sync and the identity provider may remove team membership.
-- Rejoining must never revive an earlier calendar consent.
CREATE TRIGGER teammate_calendar_membership AFTER DELETE ON team_members
BEGIN
  UPDATE permissions SET status='revoked', revoked_at=unixepoch()*1000
  WHERE subject_type='teammate' AND status!='revoked'
    AND EXISTS (
      SELECT 1 FROM teammates t WHERE t.id=permissions.subject_id
      AND OLD.user_id IN (t.owner_id, permissions.requested_by)
      AND t.owner_id<>permissions.requested_by
      AND NOT EXISTS (
        SELECT 1 FROM team_members a JOIN team_members b ON a.team_id=b.team_id
        WHERE a.user_id=t.owner_id AND b.user_id=permissions.requested_by
      )
    );
END;
--> statement-breakpoint
CREATE TRIGGER teammate_member_role AFTER UPDATE OF role ON members
WHEN NEW.role='guest' AND OLD.role!='guest' AND NEW.organization_id='organization'
BEGIN
  UPDATE permissions SET status='revoked', revoked_at=unixepoch()*1000
    WHERE subject_type='teammate' AND status!='revoked' AND
      (requested_by=NEW.user_id OR subject_id IN (SELECT id FROM teammates WHERE owner_id=NEW.user_id));
  UPDATE teammates SET generation=generation+1, updated_at=unixepoch()*1000,
    backup_id=NULL, state=CASE WHEN owner_id=NEW.user_id THEN 'paused' ELSE state END,
    owner_id=CASE WHEN owner_id=NEW.user_id THEN NULL ELSE owner_id END
    WHERE owner_id=NEW.user_id OR backup_id=NEW.user_id;
END;
