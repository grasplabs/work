-- A person's conversations in a chat app (Teams) have their own objects
-- (channel-conversation.ts): the hidden chats the release before kept here
-- for them go, with their rows. Their IDs stay taken (`deleted_chats`), so
-- no chat in Grasp is ever made under one. Their search rows stay, read by
-- nothing: the index itself is made at run time (chat-search-index.ts),
-- so no migration can name it, and a row freed here would hand its old
-- index entry to the next message indexed. A deletion under way
-- (`chat_deletes`) finishes by itself. With them go the columns that told
-- them apart (`via`, `thread`), and whether a deletion records itself
-- (`audited`), which only their forgetting left unset.
-- The messages of the chats kept before each chat's own object (emptied
-- by 0049, read and written by nothing since) still name their chats:
-- emptied again first.
DELETE FROM `chat_messages`;--> statement-breakpoint
INSERT OR IGNORE INTO `deleted_chats` (`id`) SELECT `id` FROM `chats` WHERE `via` <> 'web';--> statement-breakpoint
DELETE FROM `chat_request_keys` WHERE `chat_id` IN (SELECT `id` FROM `chats` WHERE `via` <> 'web');--> statement-breakpoint
DELETE FROM `chats` WHERE `via` <> 'web';--> statement-breakpoint
ALTER TABLE `chat_deletes` DROP COLUMN `audited`;--> statement-breakpoint
ALTER TABLE `chats` DROP COLUMN `via`;--> statement-breakpoint
ALTER TABLE `chats` DROP COLUMN `thread`;
