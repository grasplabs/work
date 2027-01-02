import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { appSharesRead } from "../src/apps/access.ts";
import { appAnswerers, openTo } from "../src/apps/settings.ts";
import { activeMember, rowsOfNow } from "../src/auth/membership-sql.ts";
import {
  appMembers,
  apps,
  workflowResourceMembers,
} from "../src/db/core/schema.ts";
import { rowsOf } from "../src/organization/sharing.ts";

// The conditions that find someone's shares are written for SQLite to look
// each one up by its key (rows-read.test.ts counts what they read). Here
// each is held to its rule said plainly, for everyone, over shares drawn
// at random: the same rows, whoever asks.

/** Numbers from 0 to below `below`, drawn from a fixed seed. */
const drawn = (seed: number): ((below: number) => number) => {
  let state = seed;
  return (below) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
};

/**
 * Who may ask: members of every role, a guest, one suspended, one banned,
 * one of another organization alone, one removed from it with their teams
 * and shares left behind, and one nobody knows.
 */
const people = [
  { id: "admin", role: "admin" },
  { id: "builder", role: "builder" },
  { id: "builder-1", role: "builder" },
  { id: "builder-2", role: "builder" },
  { id: "builder-3", role: "builder" },
  { id: "user-1", role: "user" },
  { id: "user-2", role: "user" },
  { id: "user-3", role: "user" },
  { id: "guest", role: "guest" },
  { id: "banned", role: "user" },
  { id: "elsewhere", role: undefined },
  { id: "removed", role: undefined },
] as const;
const asking = [...people.map(({ id }) => id), "unknown"];

/** Teams: three here, one named as a person is, one of another organization, one deleted. */
const teamsHere = ["team-1", "team-2", "user-1"];
const teamsMade = [...teamsHere, "team-elsewhere"];
const teamsShared = [...teamsMade, "team-deleted"];

const appIds = ["app-1", "app-2", "app-3", "app-4", "app-5"];

const statement = (query: string, ...values: unknown[]): D1PreparedStatement =>
  env.DB.prepare(query).bind(...values);

/** The tables of shares, and each one's column of what is shared. */
const tables = [
  { table: appMembers, of: appMembers.appId },
  {
    table: workflowResourceMembers,
    of: workflowResourceMembers.workflowResourceId,
  },
];

/** The rows of `table` that `condition` finds, each as one text, sorted. */
const found = async (
  { table, of }: (typeof tables)[number],
  condition: SQL
): Promise<string[]> => {
  const rows = await drizzle(env.DB).all<{ row: string }>(
    sql`SELECT ${of} || ' ' || ${table.memberType} || ' ' || ${table.memberId} || ' ' || ${table.role} AS "row" FROM ${table} WHERE ${condition}`
  );
  return rows.map(({ row }) => row).toSorted();
};

/** The IDs of the teams `userId` is in, of this organization alone if `here`. */
const teamsOf = async (userId: string, here: boolean): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT team_id AS team FROM team_members JOIN teams ON teams.id = team_id WHERE user_id = ? AND (NOT ? OR organization_id = 'organization')"
  )
    .bind(userId, here ? 1 : 0)
    .all<{ team: string }>();
  return results.map(({ team }) => team);
};

/** The rule said plainly: a row with the person, or with one of `teams`. */
const plainly = (
  table: (typeof tables)[number]["table"],
  userId: string,
  teams: readonly string[]
): SQL =>
  sql`((${table.memberType} = 'person' AND ${table.memberId} = ${userId}) OR (${table.memberType} = 'team' AND ${table.memberId} IN (SELECT value FROM json_each(${JSON.stringify(teams)}))))`;

/** Whom each of `rows` shares with, sorted. */
const named = (
  rows: readonly { memberType: string; memberId: string }[]
): string[] =>
  rows
    .map(({ memberType, memberId }) => `${memberType} ${memberId}`)
    .toSorted();

describe("someone's shares", () => {
  beforeAll(async () => {
    const draw = drawn(4711);
    const subjects = [
      ...asking.map((id) => ["person", id]),
      ...teamsShared.map((id) => ["team", id]),
      // No kind of share there is: it reaches nobody.
      ["everyone", "user-2"],
      ["everyone", ""],
    ];
    await env.DB.batch([
      statement(
        "INSERT INTO organizations (id, name, slug, created_at) VALUES ('other', 'Other', 'other', 1)"
      ),
      ...people.map(({ id }) =>
        statement(
          "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?1, ?1, ?1 || '@acme.test', 1, 1, 1)",
          id
        )
      ),
      ...people.flatMap(({ id, role }) =>
        role === undefined
          ? []
          : statement(
              "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES ('m-' || ?1, 'organization', ?1, ?2, 1)",
              id,
              role
            )
      ),
      statement(
        "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES ('m-other', 'other', 'elsewhere', 'admin', 1)"
      ),
      statement("UPDATE users SET banned = 1 WHERE id = 'banned'"),
      ...teamsMade.map((team) =>
        statement(
          "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?1, ?1, ?2, 1)",
          team,
          teamsHere.includes(team) ? "organization" : "other"
        )
      ),
      ...teamsMade.flatMap((team) =>
        people.flatMap(({ id }) =>
          draw(2) === 0
            ? statement(
                "INSERT INTO team_members (id, team_id, user_id, created_at) VALUES (?1 || ' ' || ?2, ?1, ?2, 1)",
                team,
                id
              )
            : []
        )
      ),
      ...appIds.flatMap((id) => [
        statement(
          "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES (?1, ?1, '', ?2, 1)",
          id,
          asking[draw(asking.length)]
        ),
        statement(
          "INSERT INTO workflow_resources (id, name, owner_id, created_at) VALUES (?1, ?1, 'admin', 1)",
          id
        ),
        ...subjects.flatMap(([type, subject]) =>
          [
            "app_members (app_id",
            "workflow_resource_members (workflow_resource_id",
          ].flatMap((table) =>
            draw(5) < 2
              ? statement(
                  `INSERT INTO ${table}, member_type, member_id, role, added_by, added_at) VALUES (?, ?, ?, ?, 'admin', 1)`,
                  id,
                  type,
                  subject,
                  draw(2) === 0 ? "user" : "builder"
                )
              : []
          )
        ),
      ]),
    ]);
  });

  it("are drawn so that people and teams both have some, and neither has all", async () => {
    const { results } = await env.DB.prepare(
      "SELECT member_type AS type, count(*) AS shares FROM app_members GROUP BY member_type ORDER BY member_type"
    ).all<{ type: string; shares: number }>();
    expect(results.map(({ type }) => type)).toStrictEqual([
      "everyone",
      "person",
      "team",
    ]);
    const shares = new Map(results.map((row) => [row.type, row.shares]));
    expect(shares.get("person")).toBeGreaterThan(5);
    expect(shares.get("person")).toBeLessThan(asking.length * appIds.length);
    expect(shares.get("team")).toBeGreaterThan(5);
    expect(shares.get("team")).toBeLessThan(teamsShared.length * appIds.length);
  });

  it.each(asking)(
    "of one App are read as theirs and every team's, of no other App: %s",
    async (userId) => {
      await Promise.all(
        [...appIds, "app-unknown"].map(async (app) => {
          const read = await appSharesRead(drizzle(env.DB), userId, app);
          const { results } = await statement(
            "SELECT member_type AS memberType, member_id AS memberId, role FROM app_members WHERE app_id = ? AND ((member_type = 'person' AND member_id = ?) OR member_type = 'team')",
            app,
            userId
          ).all<{ memberType: string; memberId: string; role: string }>();
          expect(named(read)).toStrictEqual(named(results));
          const roles = new Map(
            results.map((row) => [named([row])[0], row.role])
          );
          for (const row of read) {
            expect(row.role).toBe(roles.get(named([row])[0]));
            expect(row.guestNow).toBe(userId === "guest" ? 1 : 0);
          }
        })
      );
    }
  );

  it.each(asking)(
    "are found by the teams a session names, few or many: %s",
    async (userId) => {
      const theirs = await teamsOf(userId, false);
      const many = Array.from({ length: 12 }, (_, at) => `more-${at}`);
      await Promise.all(
        [[], theirs, [...theirs, ...many]].flatMap((teams) =>
          tables.map(async (shares) => {
            const by = { userId, teams: teams.map((id) => ({ id, name: id })) };
            const [read, plain] = await Promise.all([
              found(shares, rowsOf(shares.table, by)),
              found(shares, plainly(shares.table, userId, teams)),
            ]);
            expect(read).toStrictEqual(plain);
          })
        )
      );
    }
  );

  it.each(asking)(
    "are found by the teams of this organization they are in now: %s",
    async (userId) => {
      const teams = await teamsOf(userId, true);
      await Promise.all(
        tables.map(async (shares) => {
          const [read, plain] = await Promise.all([
            found(shares, rowsOfNow(shares.table, userId)),
            found(shares, plainly(shares.table, userId, teams)),
          ]);
          expect(read).toStrictEqual(plain);
        })
      );
    }
  );

  it.each(asking)(
    "open the Apps they reach, and no other: %s",
    async (userId) => {
      const teams = await teamsOf(userId, false);
      const db = drizzle(env.DB);
      const [open, plain] = await Promise.all([
        db.all<{ id: string }>(
          sql.join(
            appIds.map(
              (app) =>
                sql`SELECT ${app} AS id WHERE ${openTo(env, userId, app)}`
            ),
            sql` UNION ALL `
          )
        ),
        db.all<{ id: string }>(
          sql`SELECT ${apps.id} AS id FROM ${apps} WHERE ${activeMember(env, userId, ["admin"])} OR ${apps.ownerId} = ${userId} OR ${apps.id} IN (SELECT ${appMembers.appId} FROM ${appMembers} WHERE ${plainly(appMembers, userId, teams)}) ORDER BY ${apps.id}`
        ),
      ]);
      expect(open).toStrictEqual(plain);
    }
  );

  it.each(appIds)(
    "let whoever builds an App that isn't live yet answer for it, and no one else: %s",
    async (app) => {
      const answerers = await appAnswerers(
        env,
        {
          userId: "admin",
          email: "admin@acme.test",
          name: "admin",
          role: "admin",
          teams: [],
          staff: false,
          expiresAt: "9999-12-31T00:00:00.000Z",
        },
        app
      );
      const { results: shares } = await statement(
        "SELECT member_type AS type, member_id AS id, role FROM app_members WHERE app_id = ?",
        app
      ).all<{ type: string; id: string; role: string }>();
      const owner = await statement(
        "SELECT owner_id FROM apps WHERE id = ?",
        app
      ).first<string>("owner_id");
      const qualified = await Promise.all(
        people.map(async ({ id, role }) => {
          const teams = await teamsOf(id, false);
          const theirs = shares.filter((share) =>
            share.type === "person"
              ? share.id === id
              : share.type === "team" && teams.includes(share.id)
          );
          const builds =
            role === "admin" ||
            (role === "builder" &&
              (owner === id ||
                theirs.some((share) => share.role === "builder")));
          const acts = role !== undefined && id !== "banned";
          return acts && builds ? [id] : [];
        })
      );
      expect(answerers.map(({ id }) => id)).toStrictEqual(
        qualified.flat().toSorted()
      );
    }
  );
});
