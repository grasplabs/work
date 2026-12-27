import { connectErrors } from "@grasp-os/shared/connect";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";

import { reviewAppBindings } from "../src/bindings/resource-bindings.ts";
import { confirmPendingAction } from "../src/connections/held-actions/pending-actions.ts";
import { permissions as permissionRows } from "../src/db/core/schema.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import { withFiles } from "./app-definitions.ts";
import { commitApp } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { inboxHeld } from "./held-in-connect.ts";
import { mockIdpWith } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import {
  archiveFiles,
  askCountingEnv,
  call,
  connectionTo,
  failure,
  heldDraft,
  idp,
  mailFiles,
  mailerApp,
  mailerDefinition,
  offersOf,
  outcomeOf,
  sentCount,
  servingEnv,
  someMessages,
  undeclaredMailFiles,
  unknownContractFiles,
  withOutput,
} from "./resource-connectors-harness.ts";
import type { Mailer } from "./resource-connectors-harness.ts";
import { adminCallSecret, connectDb } from "./test-env.ts";

// An App's connector resources reach an outside system only through
// connect, under a binding an admin approved and the App's own connection
// permission, checked against the generated connector contract both ways
// (spec 12). This runs the real connect and its native Microsoft 365
// connector, with only Microsoft's sign-in and Graph faked.

mockIdpWith(idp);

const refusal = async ({ admin, subject, approval }: Mailer) =>
  await failure(
    async () => await admin.api.bindingApprovals.approve(subject, approval)
  );

/** The Mailer listing a mailbox's messages through Gmail instead. */
const gmailFiles = () =>
  withFiles(
    mailerDefinition([
      connectionTo(
        "mail",
        "google-workspace.gmail.users.messages@1",
        `["list"]`
      ),
    ]),
    {
      "server/mail.ts": `import { v } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";
import { bindings } from "../grasp.config.ts";

export const mail = bindings.mail;

export const inbox = action({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const listed = await ctx.connections.mail.list({ userId: "team@acme.test" });
    return typeof listed === "object" && listed !== null && !Array.isArray(listed) && Array.isArray(listed.items)
      ? listed.items.length
      : -1;
  },
});
`,
    }
  );

describe("connector resource bindings", { timeout: 120_000 }, () => {
  it("refuse to confirm a held side effect once a version widened its declaration", async () => {
    const mailer = await mailerApp();
    await call(
      mailer,
      "mail.draft",
      { to: "ada@acme.test", subject: "Wider" },
      "wider-1"
    );
    const held = await heldDraft(mailer);
    const app = mailer.release.manifest.resourceId;
    await commitApp(
      mailer.builder.api,
      app,
      mailFiles("microsoft-365.users.messages@1", `["create", "list", "get"]`)
    );
    // The connection stays granted: only the binding, approved for the
    // narrower declaration, is stale.
    await makeLive(env, await mailer.builder.api.whoami(), app, 2);
    const refused = await failure(
      async () =>
        await confirmPendingAction(env, mailer.by, held.id, held.inputHash)
    );
    const waiting = await inboxHeld(mailer.builder);
    expect({
      refused,
      sent: await sentCount("Wider"),
      waiting: waiting.length,
    }).toStrictEqual({
      refused: "permission.unavailable",
      sent: 0,
      waiting: 0,
    });
  });

  it("leave a dropped held call's key free: the same call is asked again, never answered as declined", async () => {
    const mailer = await mailerApp();
    const input = { to: "ada@acme.test", subject: "Again" };
    await call(mailer, "mail.draft", input, "again-1");
    // Approved again: the binding is replaced, its held call dropped.
    await mailer.admin.api.bindingApprovals.approve(
      mailer.subject,
      mailer.approval
    );
    const afterReplace = await call(mailer, "mail.draft", input, "again-1");
    // Revoked, then approved anew: dropped again.
    const [current] = await mailer.admin.api.bindingApprovals.list(
      mailer.subject
    );
    await mailer.admin.api.bindingApprovals.revoke(
      mailer.subject,
      current?.id ?? ""
    );
    await mailer.admin.api.bindingApprovals.approve(
      mailer.subject,
      mailer.approval
    );
    const afterRevoke = await call(mailer, "mail.draft", input, "again-1");
    expect({
      afterReplace: outcomeOf(afterReplace),
      afterRevoke: outcomeOf(afterRevoke),
      sent: await sentCount("Again"),
    }).toStrictEqual({
      afterReplace: { failed: "permission.awaiting_confirmation" },
      afterRevoke: { failed: "permission.awaiting_confirmation" },
      sent: 0,
    });
  });

  it("refuse to confirm a held call whose stored binding no longer reads", async () => {
    const mailer = await mailerApp();
    await call(
      mailer,
      "mail.draft",
      { to: "ada@acme.test", subject: "Garbled" },
      "garbled-1"
    );
    const held = await heldDraft(mailer);
    await connectDb()
      .prepare("UPDATE pending_actions SET binding = ? WHERE id = ?")
      .bind("not a binding", held.id)
      .run();
    const refused = await failure(
      async () =>
        await mailer.builder.api.pendingActions.confirm(held.id, held.inputHash)
    );
    expect({ refused, sent: await sentCount("Garbled") }).toStrictEqual({
      refused: "permission.unavailable",
      sent: 0,
    });
  });

  it("refuse to confirm a held call once the current version no longer declares its alias", async () => {
    const mailer = await mailerApp();
    await call(
      mailer,
      "mail.draft",
      { to: "ada@acme.test", subject: "Unused" },
      "unused-1"
    );
    const held = await heldDraft(mailer);
    const app = mailer.release.manifest.resourceId;
    await commitApp(mailer.builder.api, app, undeclaredMailFiles());
    await makeLive(env, await mailer.builder.api.whoami(), app, 2);
    const refused = await failure(
      async () =>
        await mailer.builder.api.pendingActions.confirm(held.id, held.inputHash)
    );
    expect({ refused, sent: await sentCount("Unused") }).toStrictEqual({
      refused: "permission.unavailable",
      sent: 0,
    });
  });

  it.each([
    "connect.server_unavailable",
    "connect.connection_inactive",
  ] as const)(
    "keep a held call waiting, mark its binding unchecked and refuse a call for now while connect can't read its contract (%s): its server is down, or its connection must be connected again",
    async (code) => {
      const mailer = await mailerApp();
      await call(
        mailer,
        "mail.draft",
        { to: "ada@acme.test", subject: `Unread ${code}` },
        `unread-${code}`
      );
      const held = await heldDraft(mailer);
      // What connect answers for the contract of a connection it can't
      // read now: one whose server is down, or one that must be connected
      // again (its sign-in ended, or a release moved its built-in's
      // address), as connect's own tests show it answering.
      const unread = servingEnv(() => {
        throw connectErrors.create(code);
      });
      const refused = await failure(
        async () =>
          await confirmPendingAction(unread, mailer.by, held.id, held.inputHash)
      );
      const review = await reviewAppBindings(
        unread,
        await mailer.admin.api.whoami(),
        mailer.release.manifest.resourceId
      );
      const live = await call(mailer, "mail.inbox", {}, undefined, unread);
      const waiting = await inboxHeld(mailer.builder);
      const events = await vi.waitFor(async () => {
        const all = await allEvents();
        const about = all.filter(
          ({ detail }) => detail.pendingActionId === held.id
        );
        if (
          !about.some(
            ({ action }) => action === "connection.action.confirm_refused"
          )
        ) {
          throw new Error("The refusal is not in the audit log yet");
        }
        return about;
      }, 10_000);
      expect({
        refused,
        states: review.resources.map(({ state }) => state),
        live: outcomeOf(live),
        waiting: waiting.map(({ id }) => id),
        sent: await sentCount(`Unread ${code}`),
        events: events
          .filter(({ action }) => action !== "connection.call")
          .map(({ action, detail }) => [action, detail.reason]),
      }).toStrictEqual({
        refused: "permission.unavailable",
        states: ["unchecked"],
        live: { failed: "permission.unavailable" },
        waiting: [held.id],
        sent: 0,
        events: [
          ["connection.action.confirm_refused", "permission.unavailable"],
        ],
      });
    }
  );

  it("expose no binding, key or token to App code", async () => {
    const mailer = await mailerApp();
    const result = await call(mailer, "mail.probe", {});
    const seen =
      result.ok && typeof result.value === "string" ? result.value : "";
    const names = new Set(seen.split(","));
    // Core's and connect's bindings and secrets, by name and by value.
    const bindings = [
      "CONNECT",
      "DB",
      "LOADER",
      "APPS",
      "DATA_STORES",
      "FILES",
      "WORKSPACES",
      "MODEL_GATEWAY",
      "CAPABILITY_SIGNING_KEY",
      "TOKEN_ENCRYPTION_KEY",
      "env",
    ];
    const secrets = [
      env.CAPABILITY_SIGNING_KEY,
      env.BETTER_AUTH_SECRET,
      adminCallSecret(),
      "access.",
      "refresh.",
      "Bearer",
    ];
    expect({
      probed: seen.length > 0,
      bindings: bindings.filter((name) => names.has(name)),
      secrets: secrets.filter((secret) => seen.includes(secret)),
    }).toStrictEqual({ probed: true, bindings: [], secrets: [] });
  });

  it("stop when the connection permission is revoked", async () => {
    const mailer = await mailerApp();
    await mailer.admin.api.permissions.revoke(mailer.permission);
    expect(outcomeOf(await call(mailer, "mail.inbox", {}))).toStrictEqual({
      failed: "permission.unavailable",
    });
  });

  it("stop while an admin has the connector turned off, and serve again once it is on, under the same approval", async () => {
    const mailer = await mailerApp();
    const { connections } = mailer.admin.api;
    await connections.setOffered("native", "microsoft", false);
    const off = await call(mailer, "mail.inbox", {});
    await connections.setOffered("native", "microsoft", true);
    expect({
      off: outcomeOf(off),
      on: outcomeOf(await call(mailer, "mail.inbox", {})),
    }).toStrictEqual({ off: { failed: "permission.unavailable" }, on: 0 });
  });

  it("bind only a contract the connection serves, for tools it allows", async () => {
    const narrow = await mailerApp({
      tools: ["users.messages.list"],
      bind: false,
    });
    const google = await mailerApp({
      files: gmailFiles(),
      contract: "google-workspace.gmail.users.messages@1",
      bind: false,
    });
    expect({
      // The permission doesn't allow `users.messages.create`.
      narrow: await refusal(narrow),
      // A Microsoft connection serves no Google contract.
      google: await refusal(google),
      // No connector generates it: its version doesn't build.
      unknown: await failure(
        async () =>
          await mailerApp({ files: unknownContractFiles(), bind: false })
      ),
    }).toStrictEqual({
      narrow: "binding.invalid",
      google: "binding.invalid",
      unknown: "version.build_failed",
    });
  });

  it("offer an admin only the connection permissions that serve the declared actions", async () => {
    const narrow = await mailerApp({
      tools: ["users.messages.list"],
      bind: false,
    });
    const full = await mailerApp({ bind: false });
    const db = drizzle(env.DB);
    const granted = await db
      .select()
      .from(permissionRows)
      .where(eq(permissionRows.id, full.permission))
      .get();
    const connectionId = granted?.objectId ?? "";
    // On the same connection, the Mailer also holds a permission that
    // doesn't allow `users.messages.create`, and a copy of its full one that holds in
    // one chat only: neither is offered, nor is the other App's.
    const listOnly = await full.builder.api.permissions.request({
      subject: { type: "app", appId: full.release.manifest.resourceId },
      object: { type: "connection", connectionId },
      actions: ["users.messages.list"],
      binding: "MAIL_LIST",
    });
    await full.admin.api.permissions.grant(listOnly.id, { version: 1 });
    if (granted !== undefined) {
      await db.insert(permissionRows).values({
        ...granted,
        id: crypto.randomUUID(),
        workspaceId: personalWorkspaceId(granted.requestedBy),
        chatId: chatIdSchema.parse(crypto.randomUUID()),
      });
    }
    const listed = await full.admin.api.connections.list();
    const shared = listed.find(({ id }) => id === connectionId);
    expect({
      narrow: await offersOf(narrow),
      full: await offersOf(full),
    }).toStrictEqual({
      // The permission doesn't allow `users.messages.create`, which the App declares.
      narrow: [{ alias: "mail", offered: [] }],
      full: [
        {
          alias: "mail",
          offered: [
            {
              target: full.approval.target,
              label: `MAIL: microsoft-365.users.messages@1 (${shared?.accountName ?? ""} on Microsoft 365)`,
            },
          ],
        },
      ],
    });
  });

  it("ask connect once per connection and contract in a review, however many bindings name it", async () => {
    // A second alias of the same contract, bound to the same permission.
    const mailer = await mailerApp({ files: archiveFiles() });
    const app = mailer.release.manifest.resourceId;
    await mailer.admin.api.bindingApprovals.approve(mailer.subject, {
      ...mailer.approval,
      alias: "archive",
    });
    const counted = askCountingEnv();
    const review = await reviewAppBindings(
      counted.env,
      await mailer.admin.api.whoami(),
      app
    );
    expect({
      states: review.resources.map(({ alias, state }) => [alias, state]),
      asks: counted.asks(),
    }).toStrictEqual({
      states: [
        ["archive", "served"],
        ["mail", "served"],
      ],
      asks: 1,
    });
  });

  it("never report a connector binding served when the review's asks run out", async () => {
    const mailer = await mailerApp();
    const counted = askCountingEnv();
    const review = await reviewAppBindings(
      counted.env,
      await mailer.admin.api.whoami(),
      mailer.release.manifest.resourceId,
      0
    );
    expect({
      states: review.resources.map(({ state }) => state),
      asks: counted.asks(),
    }).toStrictEqual({
      states: ["unchecked"],
      asks: 0,
    });
  });

  it("name a connector binding's own connection for the App's builder", async () => {
    const mailer = await mailerApp();
    const review = await mailer.builder.api.bindingApprovals.review(
      mailer.release.manifest.resourceId
    );
    const listed = await mailer.builder.api.connections.list();
    const granted = await drizzle(env.DB)
      .select({ objectId: permissionRows.objectId })
      .from(permissionRows)
      .where(eq(permissionRows.id, mailer.permission))
      .get();
    const connection = listed.find(({ id }) => id === granted?.objectId);
    expect(
      review.resources.map(({ approval }) => approval?.label)
    ).toStrictEqual([
      {
        connection: {
          account: connection?.accountName ?? null,
          name: "Microsoft 365",
        },
        teams: null,
      },
    ]);
  });

  it("say a connector binding no longer serves once its contract changed or its connection is gone", async () => {
    const mailer = await mailerApp();
    const admin = await mailer.admin.api.whoami();
    const app = mailer.release.manifest.resourceId;
    const stateIn = async (reviewEnv: Env) => {
      const review = await reviewAppBindings(reviewEnv, admin, app);
      return review.resources.map(({ state }) => state);
    };
    const served = await stateIn(env);
    const reshaped = await stateIn(
      servingEnv(withOutput("list", someMessages))
    );
    const listed = await mailer.admin.api.connections.list();
    const shared = listed.find((connection) => connection.scope === "shared");
    await mailer.admin.api.connections.disconnect(shared?.id ?? "");
    expect({
      served,
      reshaped,
      disconnected: await stateIn(env),
    }).toStrictEqual({
      served: ["served"],
      reshaped: ["contract_changed"],
      disconnected: ["grant_lost"],
    });
  });
});
