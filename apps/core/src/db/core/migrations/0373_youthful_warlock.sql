ALTER TABLE `teammates` ADD `mail_tag` text;--> statement-breakpoint
-- Each Soul there is gets an address of its own, as a new one does: `s-` and
-- 26 characters of base32, each drawn by itself (`tokenTag`,
-- @grasp-os/shared/inbound-mail).
UPDATE `teammates` SET `mail_tag` = 's-'
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
  || substr('abcdefghijklmnopqrstuvwxyz234567',(random()&31)+1,1)
WHERE `state` != 'erased';--> statement-breakpoint
CREATE UNIQUE INDEX `teammates_mail_tag_unique` ON `teammates` (`mail_tag`);
