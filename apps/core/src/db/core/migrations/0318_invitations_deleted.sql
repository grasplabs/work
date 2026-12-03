-- Grasp has no invitations any more: people join by signing in through
-- their company's Google or Microsoft account. Every invitation goes. The
-- table stays, empty: Better Auth's organization plugin reads it whenever
-- a team is deleted, and none of its routes for invitations is on
-- (auth/routes.ts).
DELETE FROM `invitations`;
