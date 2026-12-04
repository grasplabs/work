-- A mail never tried because the deployment had no sender (`mail.no_sender`)
-- never went out: what it marked is undone, then it goes. A link it was
-- for, while no account opened it, follows the list's address again; Grasp's
-- own reminder it was can go again.
UPDATE `links` SET `sent_to_email` = NULL WHERE `user_id` IS NULL AND EXISTS (SELECT 1 FROM `mail_outbox` WHERE `mail_outbox`.`reason` = 'mail.no_sender' AND `mail_outbox`.`key` LIKE 'link/%' AND `mail_outbox`.`about` = `links`.`person`);--> statement-breakpoint
UPDATE `links` SET `reminded_at` = NULL WHERE EXISTS (SELECT 1 FROM `mail_outbox` WHERE `mail_outbox`.`reason` = 'mail.no_sender' AND `mail_outbox`.`key` = 'reminder/' || `links`.`person` || '/' || `links`.`sent_at`);--> statement-breakpoint
DELETE FROM `mail_outbox` WHERE `reason` = 'mail.no_sender';
