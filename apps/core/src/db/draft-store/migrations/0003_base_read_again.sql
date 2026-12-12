-- By hand: the version a draft is over, kept here only so it isn't read
-- again (draft-store.ts `#tree`), is read again. A workflow's version
-- holds its definition now, not a `workflow.json` file, so a base kept
-- before holds what its version no longer reads as.
DELETE FROM `base_files`;--> statement-breakpoint
DELETE FROM `base`;
