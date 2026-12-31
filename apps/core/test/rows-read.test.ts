import { appIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import {
  appRoleReads,
  appsBuiltBy,
  appsFoundBy,
  stillOpenTo,
} from "../src/apps/access.ts";
import { appAnswerers } from "../src/apps/settings.ts";
import { resultForBookmark } from "../src/brain/source-producers.ts";
import { directoryGroupsRead } from "../src/brain/source-readers.ts";
import { apps } from "../src/db/core/schema.ts";
import { placeMember } from "../src/directory/teams.ts";
import { entra } from "../src/directory/ties.ts";
import { stillBuildsWorkflow } from "../src/workflows/roles.ts";
import { readAnythingOf } from "../src/workflows/run-evidence.ts";
import { rowsReadBy } from "./query-plans.ts";
import { acmeTenant } from "./sign-in-config.ts";

// What a read of a few rows costs in a large company, as D1 counts it: D1
// keeps no statistics of its tables, so SQLite can take an index led by a
// column nearly every row has the same value in, and read them all. No
// answer shows that; its rows read do.

/** Rows of everyone else's, well past what one person's or run's read takes. */
const others = 2000;

/** `query` run with the numbers up to `others`, as `value`, and `values` after. */
const filled = async (query: string, ...values: unknown[]): Promise<void> => {
  await env.DB.prepare(query)
    .bind(
      JSON.stringify(Array.from({ length: others }, (_, at) => at)),
      ...values
    )
    .run();
};

describe("a member the directory lists among thousands", () => {
  beforeAll(async () => {
    await filled(
      "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) SELECT 'u' || value, 'Someone', 'u' || value || '@acme.test', 1, 1, 1 FROM json_each(?1)"
    );
    await filled(
      "INSERT INTO members (id, organization_id, user_id, role, created_at) SELECT 'm' || value, 'organization', 'u' || value, 'user', 1 FROM json_each(?1)"
    );
    await filled(
      "INSERT INTO directory_people (provider, tenant, account_id, department, enabled, user_id) SELECT ?2, ?3, 'a' || value, '', 1, 'u' || value FROM json_each(?1)",
      entra.provider,
      acmeTenant
    );
    // One group lists everyone, as a company's own does.
    await filled(
      "INSERT INTO directory_group_members (provider, tenant, group_id, account_id, read_at) SELECT ?2, ?3, 'everyone', 'a' || value, 1 FROM json_each(?1)",
      entra.provider,
      acmeTenant
    );
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO teams (id, name, organization_id, created_at) VALUES ('everyone', 'Everyone', 'organization', 1)"
      ),
      env.DB.prepare(
        "INSERT INTO directory_group_teams (provider, group_id, team_id, name, kind, members_from, mapped_at, read_at) VALUES (?, 'everyone', 'everyone', 'Everyone', 'security', 'assigned', 1, 1)"
      ).bind(entra.provider),
    ]);
  });

  it("is placed in their group's team without reading who else it lists", async () => {
    const rows = await rowsReadBy(async () => {
      await placeMember(env, entra, "u7");
    });
    const { results } = await env.DB.prepare(
      "SELECT team_id AS team, user_id AS member FROM team_members"
    ).all();
    expect(results).toStrictEqual([{ team: "everyone", member: "u7" }]);
    expect(rows).toBeLessThan(others / 4);
  });

  it("has their groups read without reading anyone else's", async () => {
    let groups: string[] = [];
    const rows = await rowsReadBy(async () => {
      const listed = await directoryGroupsRead(drizzle(env.DB), "u7");
      groups = listed.map(({ group }) => group);
    });
    expect(groups).toStrictEqual(["everyone"]);
    expect(rows).toBeLessThan(others / 4);
  });
});

describe("runs among thousands that triggers started", () => {
  beforeAll(async () => {
    await env.DB.prepare(
      "INSERT INTO workflow_resources (id, name, owner_id, created_at) VALUES ('w', 'Intake', 'owner', 1)"
    ).run();
    await filled(
      "INSERT INTO workflow_start_receipts (id, invoker_type, invoker_id, idempotency_key, workflow_resource_id, workflow_resource_version, manifest_hash, principal_id, authority_generation, input_hash, created_at) SELECT 'r' || value, iif(value < 10, 'person', 'trigger'), 't', value, 'w', 1, 'h', 'owner', 0, 'h', 1 FROM json_each(?1)"
    );
    await filled(
      "INSERT INTO workflow_resource_runs (id, workflow_resource_id, version, manifest_hash, build_hash, principal_id, status, created_at, ended_at) SELECT 'r' || value, 'w', 1, 'h', 'b', 'owner', 'completed', 1, 2 FROM json_each(?1)"
    );
  });

  it("are asked whether they took in anything from outside without reading the other receipts", async () => {
    const byPeople = ["r1", "r2", "r3"];
    let found = new Set<string>();
    const rows = await rowsReadBy(async () => {
      found = await readAnythingOf(env, [...byPeople, "r11"]);
    });
    expect([...found]).toStrictEqual(["r11"]);
    expect(rows).toBeLessThan(others / 4);
  });

  it("give one's result for a bookmark without reading the other completed runs", async () => {
    const rows = await rowsReadBy(async () => {
      await resultForBookmark(env, "owner", "r1");
    }, /"workflow_resource_runs"/u);
    expect(rows).toBeLessThan(others / 4);
  });
});

describe("an App and a workflow shared with thousands", () => {
  const app = appIdSchema.parse("app");
  /** Someone in three teams, of which one shares both; no share is with them alone. */
  const by = {
    userId: "reader",
    name: "Reader",
    email: "reader@acme.test",
    role: "builder",
    staff: false,
    expiresAt: "2999-01-01T00:00:00.000Z",
    teams: ["t1", "t2", "t3"].map((id) => ({ id, name: id })),
  } satisfies Identity;

  beforeAll(async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES ('reader', 'Reader', 'reader@acme.test', 1, 1, 1)"
      ),
      env.DB.prepare(
        "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES ('m-reader', 'organization', 'reader', 'builder', 1)"
      ),
      env.DB.prepare(
        'INSERT INTO teams (id, name, organization_id, created_at) SELECT value, value, \'organization\', 1 FROM json_each(\'["t1", "t2", "t3"]\')'
      ),
      env.DB.prepare(
        "INSERT INTO team_members (id, team_id, user_id, created_at) SELECT 'in ' || value, value, 'reader', 1 FROM json_each('[\"t1\", \"t2\", \"t3\"]')"
      ),
      env.DB.prepare(
        "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES ('app', 'Orders', '', 'owner', 1)"
      ),
      env.DB.prepare(
        "INSERT INTO workflow_resources (id, name, owner_id, created_at) VALUES ('shared', 'Shared', 'owner', 1)"
      ),
      env.DB.prepare(
        "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) VALUES ('app', 'team', 't3', 'builder', 'owner', 1)"
      ),
      env.DB.prepare(
        "INSERT INTO workflow_resource_members (workflow_resource_id, member_type, member_id, role, added_by, added_at) VALUES ('shared', 'team', 't3', 'builder', 'owner', 1)"
      ),
    ]);
    await filled(
      "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) SELECT 'app', 'person', 'p' || value, 'user', 'owner', 1 FROM json_each(?1)"
    );
    await filled(
      "INSERT INTO workflow_resource_members (workflow_resource_id, member_type, member_id, role, added_by, added_at) SELECT 'shared', 'person', 'p' || value, 'user', 'owner', 1 FROM json_each(?1)"
    );
  });

  it("have someone's role in the App read without the shares of everyone else", async () => {
    let shares: unknown[] = [];
    const rows = await rowsReadBy(async () => {
      const db = drizzle(env.DB);
      [shares] = await db.batch(appRoleReads(db, by.userId, app));
    });
    expect(shares).toStrictEqual([
      { memberType: "team", memberId: "t3", role: "builder", guestNow: 0 },
    ]);
    expect(rows).toBeLessThan(others / 4);
  });

  it("list the App to someone in a few teams without the shares of everyone else", async () => {
    let listed: { id: string }[] = [];
    let built = new Set<string>();
    const rows = await rowsReadBy(async () => {
      listed = await drizzle(env.DB)
        .select({ id: apps.id })
        .from(apps)
        .where(appsFoundBy(env, by));
      built = await appsBuiltBy(env, by, [app]);
    });
    expect(listed).toStrictEqual([{ id: "app" }]);
    expect([...built]).toStrictEqual(["app"]);
    expect(rows).toBeLessThan(others / 4);
  });

  it.each([
    ["the App", () => stillOpenTo(env, by, app)],
    ["the workflow", () => stillBuildsWorkflow(env, by.userId, "shared")],
  ])(
    "guard a write to %s without reading the shares of everyone else",
    async (_name, guard) => {
      let answer: { ok: number } | undefined;
      const rows = await rowsReadBy(async () => {
        answer = await drizzle(env.DB).get(sql`SELECT ${guard()} AS ok`);
      });
      expect(answer).toStrictEqual({ ok: 1 });
      expect(rows).toBeLessThan(others / 4);
    }
  );

  it("say who may answer for the App without reading every share for each member", async () => {
    let answerers: unknown[] = [];
    // A few steps for each member there is, never a read of the shares each.
    const { results } = await env.DB.prepare(
      "SELECT count(*) AS members FROM members"
    ).all<{ members: number }>();
    const rows = await rowsReadBy(async () => {
      answerers = await appAnswerers(env, by, app);
    });
    expect(answerers).toStrictEqual([{ id: "reader", name: "Reader" }]);
    expect(rows).toBeLessThan(20 * (results[0]?.members ?? 0) + others / 4);
  });
});
