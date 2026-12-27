import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import { activeMember, organizationId } from "./auth/membership-sql.ts";

// Who may use an App now, as SQL: what admits a start by the App
// (workflows/starts.ts) and what keeps the result of a run an App started
// readable in its person's Brain (brain/run-access.ts). A module of its
// own, so the Brain's reads can ask it without importing the Brain back.

/** That `person` is an active member of the organization, as SQL. */
const activeSql = (
  env: Pick<Env, "SIGN_IN">,
  person: string | SQLiteColumn
): SQL => activeMember(env, person);

/**
 * That App `app` lets `person` in now, as SQL, beside their role
 * (`appRoleSql`): never an archived App, and one not live yet only for its
 * builders, in a role that builds. Stricter than `stillOpenTo`
 * (app-access.ts), which lets an archived App's builders manage it: this is
 * for what runs in the App.
 */
const appStatusAdmitsSql = (
  env: Pick<Env, "SIGN_IN">,
  person: string | SQLiteColumn,
  app: string | SQLiteColumn
): SQL => sql`(
  EXISTS (SELECT 1 FROM apps AS lived
    WHERE lived.id = ${app} AND lived.archived_at IS NULL)
  AND (EXISTS (SELECT 1 FROM apps AS out
      WHERE out.id = ${app} AND out.current_version IS NOT NULL)
    OR (${activeMember(env, person, ["admin", "builder"])}
      AND (${activeMember(env, person, ["admin"])}
        OR EXISTS (SELECT 1 FROM apps AS owned
          WHERE owned.id = ${app} AND owned.owner_id = ${person})
        OR EXISTS (SELECT 1 FROM app_members AS shared
          WHERE shared.app_id = ${app} AND shared.role = 'builder'
            AND shared.member_type = 'person' AND shared.member_id = ${person})
        OR EXISTS (SELECT 1 FROM app_members AS shared
          JOIN teams ON teams.id = shared.member_id
            AND teams.organization_id = ${organizationId}
          JOIN team_members ON team_members.team_id = shared.member_id
            AND team_members.user_id = ${person}
          WHERE shared.app_id = ${app} AND shared.role = 'builder'
            AND shared.member_type = 'team')))))`;

/**
 * That `person` has a role in App `app` now, as SQL: an admin of the
 * organization, its owner, or someone it is shared with, as a person or
 * through a team they are in now, while the App lets them in
 * (`appStatusAdmitsSql`). Only while they are an active member.
 */
export const appRoleSql = (
  env: Pick<Env, "SIGN_IN">,
  person: string | SQLiteColumn,
  app: string | SQLiteColumn
): SQL => sql`(${activeSql(env, person)}
  AND (${activeMember(env, person, ["admin"])}
    OR EXISTS (SELECT 1 FROM apps AS owned
      WHERE owned.id = ${app} AND owned.owner_id = ${person})
    OR EXISTS (SELECT 1 FROM app_members AS shared
      WHERE shared.app_id = ${app}
        AND shared.member_type = 'person' AND shared.member_id = ${person})
    OR EXISTS (SELECT 1 FROM app_members AS shared
      JOIN teams ON teams.id = shared.member_id
        AND teams.organization_id = ${organizationId}
      JOIN team_members ON team_members.team_id = shared.member_id
        AND team_members.user_id = ${person}
      WHERE shared.app_id = ${app} AND shared.member_type = 'team'))
  AND ${appStatusAdmitsSql(env, person, app)})`;
