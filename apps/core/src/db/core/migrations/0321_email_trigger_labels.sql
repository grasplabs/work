-- An email trigger's name is its label in the app, never part of its
-- address: anyone can guess a name. Each live email trigger keeps the
-- address its builder chose as its label, `trigger-invoices` included;
-- one core named itself, exactly `trigger-` and 32 hex digits, gets no
-- label. Each gets an address of its own, `t-` and 26 characters from
-- base32's alphabet: 104 random bits here (hex mapped onto base32
-- letters), 128 for triggers made from now on
-- (workflows/email-addresses.ts). Its old address takes no more mail: the
-- address form changed with it.
ALTER TABLE `trigger_resources` ADD `label` text;
--> statement-breakpoint
UPDATE `trigger_resources`
SET
  `label` = CASE WHEN `email_address` GLOB 'trigger-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]' THEN NULL ELSE `email_address` END,
  `email_address` = 't-' || replace(replace(replace(replace(
    substr(lower(hex(randomblob(16))), 1, 26),
    '0', 'q'), '1', 'r'), '8', 's'), '9', 'w')
WHERE `kind` = 'email' AND `email_address` IS NOT NULL;
