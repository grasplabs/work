-- By hand, after drizzle-kit's: `teammates` is made again under its own
-- name, as migration 0310 makes `workflow_decisions`. D1 ignores
-- `PRAGMA foreign_keys = OFF`, so the checks wait for the commit, and each
-- row inserted again settles its drafts, its erasures and what is shared of
-- it. Renaming a new table into its place would fail: triggers on other
-- tables name it.
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `__old_teammates` AS SELECT * FROM `teammates`;--> statement-breakpoint
DROP TABLE `teammates`;--> statement-breakpoint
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
	`variant` integer,
	`starter` text,
	`outside_mail` text,
	`erasure_floor` integer DEFAULT 0 NOT NULL,
	`handover_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "teammates_valid_0" CHECK(state in ('active','paused','erased') and generation>0 and erasure_floor>=0),
	CONSTRAINT "teammates_valid_1" CHECK(state!='active' or owner_id is not null),
	CONSTRAINT "teammates_valid_2" CHECK(backup_id is null or (owner_id is not null and backup_id!=owner_id)),
	CONSTRAINT "teammates_valid_3" CHECK((state='erased' and owner_id is null and backup_id is null and name is null and role is null and starter is null and shape is null and variant is null and hue is null and outside_mail is null) or (state!='erased' and name is not null and role is not null and starter is not null and shape is not null and hue is not null and outside_mail is not null)),
	CONSTRAINT "teammates_valid_4" CHECK(starter in ('answers','quotes','demos') and shape in ('orb','oval','squircle','pill','triangle','hex','cloud','drop','mountain','egg','square') and hue in ('espresso','coral','tangerine','amber','leaf','mint','cobalt','violet','rose','slate') and outside_mail in ('review','off') and (variant is null or variant between 0 and 4294967295))
);
--> statement-breakpoint
INSERT INTO `teammates`("id", "create_key", "create_hash", "state", "generation", "owner_id", "backup_id", "name", "role", "hue", "shape", "starter", "outside_mail", "erasure_floor", "handover_at", "created_at", "updated_at") SELECT "id", "create_key", "create_hash", "state", "generation", "owner_id", "backup_id", "name", "role", "hue", "shape", "starter", "outside_mail", "erasure_floor", "handover_at", "created_at", "updated_at" FROM `__old_teammates`;--> statement-breakpoint
DROP TABLE `__old_teammates`;--> statement-breakpoint
CREATE UNIQUE INDEX `teammates_create_key_unique` ON `teammates` (`create_key`);--> statement-breakpoint
CREATE INDEX `teammates_owner_id_state_id_idx` ON `teammates` (`owner_id`,`state`,`id`);--> statement-breakpoint
CREATE INDEX `teammates_backup_id_state_id_idx` ON `teammates` (`backup_id`,`state`,`id`);--> statement-breakpoint
CREATE INDEX `teammates_state_name_id_idx` ON `teammates` (`state`,`name`,`id`);
--> statement-breakpoint
-- The triggers on it went with the table: made again as they were.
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
CREATE TRIGGER teammate_blueprint_withdraw AFTER UPDATE OF state,owner_id ON teammates
WHEN (NEW.state!='active' OR NEW.owner_id IS NOT OLD.owner_id)
  AND EXISTS (SELECT 1 FROM blueprints WHERE teammate_id=NEW.id)
BEGIN
  INSERT INTO audit_outbox(id,event,created_at)
  SELECT event_id,json_object('id',event_id,'at',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'source','core',
    'actor',json_object('type','system'),'action','teammate.changed',
    'target',json_object('type','teammate','id',NEW.id),'provenance',json_array(),
    'detail',json_object('generation',NEW.generation,'field','blueprint','operation','unmarked',
      'blueprint',(SELECT id FROM blueprints WHERE teammate_id=NEW.id))),unixepoch()*1000
  FROM (SELECT lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-8'||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))) event_id LIMIT 1);
  DELETE FROM blueprints WHERE teammate_id=NEW.id;
END;
