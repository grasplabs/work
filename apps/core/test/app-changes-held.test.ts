import type { Identity } from "@grasp-os/shared/rpc";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { createApp } from "../src/apps/apps.ts";
import { markBlueprint, unmarkBlueprint } from "../src/apps/blueprints.ts";
import { addIntegration, removeIntegration } from "../src/apps/integrations.ts";
import { addMember, removeMember } from "../src/apps/members.ts";
import { removeApp } from "../src/apps/removal.ts";
import { updateApp } from "../src/apps/settings.ts";
import { setArchived } from "../src/apps/status.ts";
import { addWebhook, removeWebhook } from "../src/apps/webhooks.ts";
import { testApp } from "./app-definitions.ts";
import { setRole } from "./apps.ts";
import { appWith, failure, person } from "./sealed-apps.ts";
import { auditedDuring } from "./sign-in.ts";

// Every change of an App, asked by someone whose rights were taken away
// after their session was read: each write holds the right itself, so none
// lands, whatever the session still says, and it is refused as any call of
// theirs would be. A publish holds it too (app-publish.test.ts), as does a
// copy from a blueprint (app-blueprints.test.ts).

const url = "https://hooks.acme.test/grasp";
const integration = { source: "native", id: "slack" };

/** An App with one of everything its builders change, and whom to share it with. */
const appWithEverything = async () => {
  const { owner, app } = await appWith(testApp({ tables: {} }));
  const [shared, other] = await Promise.all([person("user"), person("user")]);
  const member = { type: "person" as const, id: shared.userId };
  await addMember(env, owner, app, { ...member, role: "user" });
  await addIntegration(env, owner, app, integration);
  const { webhook } = await addWebhook(env, owner, app, {
    url,
    events: ["changed"],
  });
  const { id: blueprint } = await markBlueprint(env, owner, app, 1);
  return { owner, app, member, other, webhook: webhook.id, blueprint };
};

/** Everything the changes below write of App `app`. */
const storedOf = async (app: string): Promise<unknown> => {
  const read = async (table: string, column: string) => {
    const { results } = await env.DB.prepare(
      `SELECT * FROM ${table} WHERE ${column} = ?`
    )
      .bind(app)
      .all();
    return results;
  };
  return {
    app: await read("apps", "id"),
    members: await read("app_members", "app_id"),
    integrations: await read("app_integrations", "app_id"),
    webhooks: await read("app_webhooks", "app_id"),
    blueprints: await read("blueprints", "app_id"),
  };
};

type Everything = Awaited<ReturnType<typeof appWithEverything>>;

/** Each change of the App `on`, as `by` asks it. */
const changes: Record<
  string,
  (by: Identity, on: Everything) => Promise<unknown>
> = {
  settings: async (by, { app }) =>
    await updateApp(env, by, app, { name: "Taken over" }),
  archive: async (by, { app }) => await setArchived(env, by, app, true),
  share: async (by, { app, other }) =>
    await addMember(env, by, app, {
      type: "person",
      id: other.userId,
      role: "user",
    }),
  unshare: async (by, { app, member }) => {
    await removeMember(env, by, app, member);
  },
  addIntegration: async (by, { app }) => {
    await addIntegration(env, by, app, { source: "native", id: "notion" });
  },
  removeIntegration: async (by, { app }) => {
    await removeIntegration(env, by, app, integration);
  },
  addWebhook: async (by, { app }) =>
    await addWebhook(env, by, app, { url: `${url}/2`, events: ["changed"] }),
  removeWebhook: async (by, { app, webhook }) => {
    await removeWebhook(env, by, app, webhook);
  },
  unmarkBlueprint: async (by, { blueprint }) => {
    await unmarkBlueprint(env, by, blueprint);
  },
};

describe("a change of an App by someone whose rights were just taken away", () => {
  it("lands for nobody demoted since their session was read, its owner or an admin", async () => {
    const on = await appWithEverything();
    // Two, as the organization keeps one.
    const [admin] = await Promise.all([person("admin"), person("admin")]);
    const before = await storedOf(on.app);
    await setRole(on.owner.userId, "user");
    await setRole(admin.userId, "builder");
    const refused: Record<string, string[]> = {};
    const audited = await auditedDuring(async () => {
      for (const [name, change] of Object.entries(changes)) {
        refused[name] = [
          // oxlint-disable-next-line no-await-in-loop -- one at a time
          await failure(async () => await change(on.owner, on)),
          // oxlint-disable-next-line no-await-in-loop -- one at a time
          await failure(async () => await change(admin, on)),
        ];
      }
    });
    // Not live, the App is there for its builders alone.
    const gone = ["app.not_found", "app.not_found"];
    expect({
      refused,
      audited,
      changed:
        JSON.stringify(await storedOf(on.app)) !== JSON.stringify(before),
    }).toStrictEqual({
      refused: Object.fromEntries(
        Object.keys(changes).map((name) => [name, gone])
      ),
      audited: [],
      changed: false,
    });
  });

  it("marks no blueprint, restores or removes no archived App, and creates none", async () => {
    const [marked, archived] = await Promise.all([
      appWith(testApp({ tables: {} })),
      appWith(testApp({ tables: {} })),
    ]);
    const { owner } = archived;
    const [admin] = await Promise.all([person("admin"), person("admin")]);
    await addMember(env, owner, archived.app, {
      type: "person",
      id: admin.userId,
      role: "builder",
    });
    await setArchived(env, owner, archived.app, true);
    const before = await storedOf(archived.app);
    await setRole(owner.userId, "user");
    await setRole(marked.owner.userId, "user");
    // Still one of its builders, but no longer an admin, nor its owner.
    await setRole(admin.userId, "builder");
    const refused: Record<string, string> = {};
    const audited = await auditedDuring(async () => {
      refused.mark = await failure(
        async () => await markBlueprint(env, marked.owner, marked.app, 1)
      );
      refused.restore = await failure(
        async () => await setArchived(env, owner, archived.app, false)
      );
      refused.remove = await failure(async () => {
        await removeApp(env, owner, archived.app);
      });
      refused.removeAsAdmin = await failure(async () => {
        await removeApp(env, admin, archived.app);
      });
      refused.create = await failure(
        async () => await createApp(env, owner, { name: "One more" })
      );
    });
    expect({
      refused,
      audited,
      archived: await storedOf(archived.app),
    }).toStrictEqual({
      refused: {
        mark: "app.not_found",
        restore: "app.not_found",
        remove: "app.not_found",
        removeAsAdmin: "app.remove_forbidden",
        create: "role.forbidden",
      },
      audited: [],
      archived: before,
    });
  });
});
