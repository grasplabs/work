import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { loadRelease } from "../src/apps/versions/releases.ts";
import { personOf } from "../src/connections/person.ts";
import { classesOn } from "../src/connections/tool-classes.ts";
import { testApp } from "./app-definitions.ts";
import { commitApp, publishDefined } from "./apps.ts";
import { chooseAudience } from "./brain-audiences.ts";
import { mockIdpWith } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import {
  call,
  idp,
  outcomeOf,
  recordedRequests,
} from "./resource-connectors-harness.ts";
import { signedInApi } from "./sign-in.ts";

// An App calls a connector generated from its vendor's OpenAPI spec as it
// calls any connector, typed by the tools the spec made. This runs the
// real connect with connect's Pipedrive fixture bundled
// (apps/connect/test/fixtures/pipedrive), whose tools the compiler
// generated from Pipedrive's spec; only Pipedrive is faked, by its
// recorded answers (the fixture's fixtures.json, which connect's build
// replays too).

mockIdpWith(idp);

/** The query and the credentials of every request that listed deals with `token`. */
const listingsOf = async (token: string) =>
  await recordedRequests("/api/v2/deals", "x-api-token", token);

/** Where the recorded first page of deals says the next one starts. */
const recordedNext =
  "eyJmaWVsZCI6ImlkIiwiZmllbGRWYWx1ZSI6Nywic29ydERpcmVjdGlvbiI6ImFzYyIsImlkIjo3fQ";

const dealsFiles = (status: string) =>
  testApp(
    {
      bindings: [
        'binding.connector("crm", {\n  contract: "sample-pipedrive.deals@1",\n  actions: ["list"],\n})',
      ],
    },
    {
      "server/deals.ts": `import { v } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";
import { bindings } from "../grasp.config.ts";

export const crm = bindings.crm;

/** A pipeline's deals with a status, as Pipedrive listed them. */
export const titles = action({
  args: { pipeline: v.number() },
  returns: v.string(),
  handler: async (ctx, args) => {
    const listed = await ctx.connections.crm.list({
      pipeline_id: args.pipeline,
      status: [${JSON.stringify(status)}],
      limit: 1,
    });
    return JSON.stringify({
      titles: listed.items.map((deal) => deal.title ?? ""),
      next: listed.next,
    });
  },
});
`,
    }
  );

/**
 * The Deals App, current, with a grant an admin gave it to list deals
 * through a shared connection to Pipedrive, its `crm` resource bound to it.
 */
const dealsApp = async () => {
  const admin = await signedInApi(idp, "admin");
  const builder = await signedInApi(idp, "builder");
  const created = await builder.api.apps.create({ name: "Deals" });
  await commitApp(builder.api, created.id, dealsFiles("open"));
  await makeLive(env, await builder.api.whoami(), created.id, 1);
  const token = `token-${crypto.randomUUID()}`;
  const { connectionId } = await env.CONNECT.connectWithKey({
    classes: await classesOn(env),
    person: await personOf(env, await admin.api.whoami()),
    provider: "sample-pipedrive",
    scope: "shared",
    key: token,
  });
  await chooseAudience(admin.api, connectionId, { kind: "everyone" });
  const requested = await builder.api.permissions.request({
    subject: { type: "app", appId: created.id },
    object: { type: "connection", connectionId },
    actions: ["deals.list"],
    binding: "CRM",
  });
  await admin.api.permissions.grant(requested.id, { version: 1 });
  await admin.api.bindingApprovals.approve(
    { type: "app", id: created.id },
    {
      alias: "crm",
      target: {
        kind: "connector",
        permissionId: requested.id,
        contract: "sample-pipedrive.deals@1",
      },
      reviewed: { version: 1 },
    }
  );
  return {
    builder,
    app: created.id,
    token,
    by: await builder.api.whoami(),
    release: await loadRelease(env, created.id, 1),
  };
};

describe(
  "a connector generated from an OpenAPI spec, called by an App",
  { timeout: 120_000 },
  () => {
    it("answer the App a page of deals, asked for with the vendor's arguments and the connection's token alone", async () => {
      const crm = await dealsApp();
      const result = await call(crm, "deals.titles", { pipeline: 1 });
      const answered: unknown =
        result.ok && typeof result.value === "string"
          ? JSON.parse(result.value)
          : outcomeOf(result);
      expect({
        answered,
        listings: await listingsOf(crm.token),
      }).toStrictEqual({
        answered: { titles: ["Deal Title"], next: recordedNext },
        listings: [
          {
            query: { pipeline_id: "1", status: "open", limit: "1" },
            credentials: { "x-api-token": crm.token },
          },
        ],
      });
    });

    it("refuse to publish an App that asks with a value the vendor's spec doesn't allow", async () => {
      const crm = await dealsApp();
      await expect(
        publishDefined(env, crm.by, crm.app, dealsFiles("closed"))
      ).rejects.toMatchObject({ code: "app.draft_failed" });
      await expect(
        publishDefined(env, crm.by, crm.app, dealsFiles("won"))
      ).resolves.toMatchObject({ version: 2 });
    });
  }
);
