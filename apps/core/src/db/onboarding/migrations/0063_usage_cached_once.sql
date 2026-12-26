-- Tokens read from a provider's cache were counted twice: among those read
-- new, and on their own. Those read new are now only that
-- (onboarding/took.ts), so what was counted before is put right.
UPDATE `usage` SET `tokens_in` = `tokens_in` - `tokens_cached` WHERE `tokens_cached` > 0;
