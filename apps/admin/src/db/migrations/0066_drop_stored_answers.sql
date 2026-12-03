-- The admin keeps no copy of what an organization answers: its pages show
-- the live answer, or that it can't be reached now, never when it last
-- answered (client_admin_reads), and Setup reads how Stephen fares from
-- the organization's snapshot as it opens, not an hourly watch's copy
-- (client_watch).
DROP TABLE `client_admin_reads`;--> statement-breakpoint
DROP TABLE `client_watch`;
