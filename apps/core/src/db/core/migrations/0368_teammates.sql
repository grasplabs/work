CREATE TABLE `teammate_drafts` (
	`teammate_id` text NOT NULL,
	`draft_id` text NOT NULL,
	`sync_version` integer NOT NULL,
	`state` text NOT NULL,
	`requester_key` text,
	`requested_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`teammate_id`, `draft_id`),
	FOREIGN KEY (`teammate_id`) REFERENCES `teammates`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "teammate_drafts_valid_0" CHECK(sync_version>0 and state in ('writing','review','dismissed','done'))
);
--> statement-breakpoint
CREATE INDEX `teammate_requests_idx` ON `teammate_drafts` (`requester_key`,`requested_at`,`draft_id`);--> statement-breakpoint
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
	CONSTRAINT "teammate_erasures_valid_0" CHECK(kind in ('person','address','teammate','left') and (kind='address')=(key_version is not null)),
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
	`shape` text,
	`starter` text,
	`outside_mail` text,
	`erasure_floor` integer DEFAULT 0 NOT NULL,
	`handover_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "teammates_valid_0" CHECK(state in ('active','paused','erased') and generation>0 and erasure_floor>=0),
	CONSTRAINT "teammates_valid_1" CHECK(state!='active' or owner_id is not null),
	CONSTRAINT "teammates_valid_2" CHECK(backup_id is null or (owner_id is not null and backup_id!=owner_id)),
	CONSTRAINT "teammates_valid_3" CHECK((state='erased' and owner_id is null and backup_id is null and name is null and role is null and starter is null and shape is null and hue is null and outside_mail is null) or (state!='erased' and name is not null and role is not null and starter is not null and shape is not null and hue is not null and outside_mail is not null)),
	CONSTRAINT "teammates_valid_4" CHECK(starter in ('answers','quotes','demos') and shape in ('orb','oval','squircle','pill','triangle','hex','cloud','drop') and hue in ('espresso','coral','tangerine','amber','leaf','mint','cobalt','violet','rose','slate') and outside_mail in ('review','off'))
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
-- The generation goes first: each consent's audit event names the one that
-- follows the loss, as the teammate's own event does. So it does in teammate_ban.
CREATE TRIGGER teammate_member_role AFTER UPDATE OF role ON members
WHEN NEW.role='guest' AND OLD.role!='guest' AND NEW.organization_id='organization'
BEGIN
  UPDATE teammates SET generation=generation+1, updated_at=unixepoch()*1000
    WHERE owner_id=NEW.user_id OR backup_id=NEW.user_id;
  UPDATE permissions SET status='revoked', revoked_at=unixepoch()*1000
    WHERE subject_type='teammate' AND status!='revoked' AND
      (requested_by=NEW.user_id OR subject_id IN (SELECT id FROM teammates WHERE owner_id=NEW.user_id));
  UPDATE teammates SET
    backup_id=NULL, state=CASE WHEN owner_id=NEW.user_id THEN 'paused' ELSE state END,
    owner_id=CASE WHEN owner_id=NEW.user_id THEN NULL ELSE owner_id END
    WHERE owner_id=NEW.user_id OR backup_id=NEW.user_id;
END;
--> statement-breakpoint
-- Only for who was removed: the directory's suspension lifts by itself, and
-- bars them meanwhile as it does everywhere. What their teammates wrote with
-- their access goes too, also at one that is another's by now ('left').
CREATE TRIGGER teammate_ban AFTER UPDATE OF banned,ban_reason ON users
WHEN NEW.banned=1 AND NEW.ban_reason='removed'
  AND (OLD.banned IS NOT 1 OR OLD.ban_reason IS NOT 'removed')
BEGIN
  INSERT INTO teammate_erasures(teammate_id,kind,lookup,phase,operation_id,next_at)
  SELECT teammate_id,'left',NEW.id,'pending','left_'||lower(hex(randomblob(16))),unixepoch()*1000
    FROM teammate_erasures WHERE kind='person' AND lookup=NEW.id
  ON CONFLICT(teammate_id,kind,lookup) DO UPDATE SET phase='pending',
    operation_id=excluded.operation_id, next_at=excluded.next_at, attempts=0, completed_at=NULL;
  UPDATE teammates SET generation=generation+1, updated_at=unixepoch()*1000
    WHERE owner_id=NEW.id OR backup_id=NEW.id;
  UPDATE permissions SET status='revoked', revoked_at=unixepoch()*1000
    WHERE subject_type='teammate' AND status!='revoked' AND
      (requested_by=NEW.id OR subject_id IN (SELECT id FROM teammates WHERE owner_id=NEW.id));
  UPDATE teammates SET
    backup_id=NULL, state=CASE WHEN owner_id=NEW.id THEN 'paused' ELSE state END,
    owner_id=CASE WHEN owner_id=NEW.id THEN NULL ELSE owner_id END
    WHERE owner_id=NEW.id OR backup_id=NEW.id;
END;
--> statement-breakpoint
-- The member and ban triggers run outside profile RPCs. Record their
-- automatic role loss beside the write, without storing the lost identity.
CREATE TRIGGER teammate_role_loss AFTER UPDATE OF owner_id,backup_id ON teammates
WHEN NEW.state!='erased' AND (
  (OLD.owner_id IS NOT NULL AND NEW.owner_id IS NULL) OR
  (OLD.backup_id IS NOT NULL AND NEW.backup_id IS NULL AND NEW.owner_id IS OLD.owner_id
   AND (EXISTS (SELECT 1 FROM users WHERE id=OLD.backup_id AND banned=1 AND ban_reason='removed')
        OR EXISTS (SELECT 1 FROM members WHERE user_id=OLD.backup_id AND organization_id='organization' AND role='guest'))))
BEGIN
  INSERT INTO audit_outbox(id,event,created_at)
  SELECT event_id,json_object('id',event_id,'at',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'source','core',
    'actor',json_object('type','system'),'action','teammate.changed',
    'target',json_object('type','teammate','id',NEW.id),'provenance',json_array(),
    'detail',json_object('generation',NEW.generation,'field',CASE WHEN NEW.owner_id IS NULL THEN 'owner' ELSE 'backup' END)),unixepoch()*1000
  FROM (SELECT lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-8'||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))) event_id LIMIT 1);
END;
--> statement-breakpoint
-- Explicit revocations are recorded by the profile or calendar action.
CREATE TRIGGER teammate_consent_lost AFTER UPDATE OF status ON permissions
WHEN NEW.subject_type='teammate' AND OLD.status!='revoked'
  AND NEW.status='revoked' AND NEW.revoked_by IS NULL
BEGIN
  INSERT INTO audit_outbox(id,event,created_at)
  SELECT event_id,json_object('id',event_id,'at',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'source','core',
    'actor',json_object('type','system'),'action','teammate.changed',
    'target',json_object('type','teammate','id',NEW.subject_id),'provenance',json_array(),
    'detail',json_object('generation',(select generation from teammates where id=NEW.subject_id),'field','calendar')),unixepoch()*1000
  FROM (SELECT lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-8'||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))) event_id LIMIT 1);
END;
