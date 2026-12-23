CREATE TABLE `__new_blueprints` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text,
	`description` text,
	`tree` text,
	`definition` text NOT NULL,
	`definition_hash` text,
	`app_id` text,
	`version` integer,
	`permissions` text,
	`workflows` text,
	`teammate_id` text,
	`marked_by` text,
	`marked_at` integer NOT NULL,
	FOREIGN KEY (`app_id`) REFERENCES `apps`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`teammate_id`) REFERENCES `teammates`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "blueprints_kind" CHECK((teammate_id is null and definition_hash is null and name is not null and description is not null
        and tree is not null and permissions is not null and workflows is not null)
        or (teammate_id is not null and definition_hash is not null and marked_by is not null
        and json_extract(definition, '$.$schema') is 'https://joingrasp.app/schemas/soul.v1.json'
        and name is null and description is null and app_id is null and version is null
        and tree is null and permissions is null and workflows is null))
);
--> statement-breakpoint
INSERT INTO `__new_blueprints`(id, name, description, tree, definition, app_id, version, permissions, workflows, marked_by, marked_at)
SELECT id, name, description, tree, definition, app_id, version, permissions, workflows, marked_by, marked_at FROM blueprints;
--> statement-breakpoint
DROP TABLE `blueprints`;--> statement-breakpoint
ALTER TABLE `__new_blueprints` RENAME TO `blueprints`;--> statement-breakpoint
CREATE UNIQUE INDEX `blueprints_app_version_idx` ON `blueprints` (`app_id`,`version`);--> statement-breakpoint
CREATE UNIQUE INDEX `blueprints_teammate_idx` ON `blueprints` (`teammate_id`);
--> statement-breakpoint
CREATE INDEX `blueprints_teammate_marked_at_id_idx` ON `blueprints` (`marked_at`,`id`) WHERE teammate_id IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER `blueprints_removed_app_insert` BEFORE INSERT ON `blueprints`
WHEN EXISTS (SELECT 1 FROM `apps` WHERE `id` = NEW.`app_id` AND `removed_at` IS NOT NULL)
BEGIN
	SELECT RAISE(ABORT, 'blueprints: takes nothing new for a removed App');
END;
--> statement-breakpoint
-- Withdrawal also covers the member and ban triggers. Waking a teammate
-- or restoring an owner never republishes an earlier owner's text.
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
