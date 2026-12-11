-- Each person's own chat background (own-backdrop.ts), kept on their
-- account so it follows them to every browser: null until they choose.
ALTER TABLE `users` ADD `backdrop` text;
