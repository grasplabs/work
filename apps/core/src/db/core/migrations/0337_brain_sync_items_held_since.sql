-- No removal is held for a move any more (brain-sync.ts): a message moved
-- to another folder is a removal in one place and an add in another, under
-- keys of their own. A row held until now is settled by its place's next
-- page or complete listing like any other.
ALTER TABLE `brain_sync_items` DROP COLUMN `held_since`;