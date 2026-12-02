ALTER TABLE `trigger_resources` ADD `event_action` text;--> statement-breakpoint
ALTER TABLE `trigger_resources` ADD `event_description` text;--> statement-breakpoint
-- By hand: a connector trigger made before now keeps its event's read
-- action and description, as connect reports them for its own four types
-- (its graph-events.ts and google-events.ts). No other type could be
-- created before.
UPDATE `trigger_resources` SET
	`event_action` = CASE `event_type`
		WHEN 'm365.mail.received' THEN 'users.messages.list'
		WHEN 'm365.file.created' THEN 'drives.items.children.list'
		WHEN 'google.mail.received' THEN 'gmail.users.messages.list'
		WHEN 'google.file.created' THEN 'drive.files.list'
	END,
	`event_description` = CASE `event_type`
		WHEN 'm365.mail.received' THEN 'New mail arrives in a mailbox'
		WHEN 'm365.file.created' THEN 'A new file is created in a drive'
		WHEN 'google.mail.received' THEN 'New mail arrives in a mailbox'
		WHEN 'google.file.created' THEN 'A new file is created in a shared drive'
	END
WHERE `kind` = 'connector';
