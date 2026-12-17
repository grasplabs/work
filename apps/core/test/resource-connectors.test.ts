import { appIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { callAppFunction } from "../src/app-functions.ts";
import { loadRelease } from "../src/app-releases.ts";
import { approveBinding } from "../src/binding-approvals.ts";
import { bindingApprovals } from "../src/db/core/schema.ts";
import { confirmPendingAction } from "../src/pending-actions.ts";
import { sealGraceMs, sweepReleases } from "../src/release-retention.ts";
import { commitApp } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { inboxHeld } from "./held-in-connect.ts";
import { mockIdpWith } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import { planOf, recordedQueries } from "./query-plans.ts";
import {
  call,
  confirmAll,
  failure,
  heldDraft,
  idp,
  mailerApp,
  mailFiles,
  offersOf,
  outcomeOf,
  sentCount,
  servingEnv,
  someMessages,
  throttleGraph,
  withOutput,
} from "./resource-connectors-harness.ts";
import { newerReleases } from "./sealed-apps.ts";
import { goneFromConnect } from "./test-env.ts";

// An App's connector resources reach an outside system only through
// connect, under a binding an admin approved and the App's own connection
// permission, checked against the generated connector contract both ways
// (spec 12). This runs the real connect and its native Microsoft 365
// connector, with only Microsoft's sign-in and Graph faked.

/** A failed call's code, and whether it names a wait of two minutes at most. */
const rateLimitOf = (result: Awaited<ReturnType<typeof call>>) => {
  if (result.ok) {
    return null;
  }
  const wait = z
    .object({ retryAfterSeconds: z.number() })
    .safeParse(result.error.details).data?.retryAfterSeconds;
  return {
    code: result.error.code,
    waits: typeof wait === "number" && wait > 0 && wait <= 120,
  };
};

mockIdpWith(idp);

describe("connector resource bindings", { timeout: 120_000 }, () => {
  it("read through connect under the App's connection grant", async () => {
    const mailer = await mailerApp();
    expect(outcomeOf(await call(mailer, "mail.inbox", {}))).toBe(0);
  });

  it("answer a call on a connection its vendor asked to wait as rate limited, with what is left of the wait", async () => {
    const mailer = await mailerApp();
    // A wait of none pauses nothing, and is still a rate limit.
    await throttleGraph("team@acme.test", 1, 0);
    const now = await call(mailer, "mail.inbox", {});
    await throttleGraph("team@acme.test", 1, 120);
    const limited = await call(mailer, "mail.inbox", {});
    const paused = await call(mailer, "mail.inbox", {});
    expect({
      now: rateLimitOf(now),
      limited: rateLimitOf(limited),
      paused: rateLimitOf(paused),
    }).toStrictEqual({
      now: { code: "permission.rate_limited", waits: false },
      limited: { code: "permission.rate_limited", waits: true },
      paused: { code: "permission.rate_limited", waits: true },
    });
  });

  it("find a call's approval by the index of active approvals, reading no approvals whole", async () => {
    const mailer = await mailerApp();
    const queries = await recordedQueries(async () => {
      await call(mailer, "mail.inbox", {});
    });
    const plans = await Promise.all(
      queries
        .filter(({ query }) => /from "binding_approvals"/u.test(query))
        .map(async (recorded) => await planOf(recorded))
    );

    expect({
      looked: plans.length > 0,
      // Admission checks event sources by subject. The call resolves its
      // own approval by declaration. Neither may scan the approvals table.
      plans: new Set(
        plans.flat().filter((step) => step.includes("binding_approvals"))
      ),
    }).toStrictEqual({
      looked: true,
      plans: new Set([
        "SEARCH binding_approvals USING INDEX binding_approvals_subject_idx (subject_type=? AND subject_id=?)",
        "SEARCH binding_approvals USING INDEX binding_approvals_declaration_idx (subject_type=? AND subject_id=? AND alias=? AND kind=? AND contract_id=? AND declaration_hash=?)",
        "CORRELATED SCALAR SUBQUERY 3",
        "SEARCH requested USING INDEX sqlite_autoindex_sdk_release_manifests_1 (app_id=? AND version=?)",
        "SEARCH reviewed USING INDEX sqlite_autoindex_sdk_release_manifests_1 (app_id=? AND version=?)",
        "CORRELATED SCALAR SUBQUERY 1",
        "SCAN json_each VIRTUAL TABLE INDEX 3:",
        "CORRELATED SCALAR SUBQUERY 2",
      ]),
    });
  });

  it("hold a side effect for the person, then answer it once, under the call's key", async () => {
    const mailer = await mailerApp();
    // A subject of this test's own: other files' runs send mail through
    // the same Graph fake meanwhile.
    const subject = `Launch ${crypto.randomUUID()}`;
    const input = { to: "ada@acme.test", subject };
    const held = await call(mailer, "mail.draft", input, "launch-1");
    const whileHeld = await sentCount(subject);
    await confirmAll(mailer);
    const answered = await call(mailer, "mail.draft", input, "launch-1");
    const again = await call(mailer, "mail.draft", input, "launch-1");
    expect({
      held: outcomeOf(held),
      sentWhileHeld: whileHeld,
      answered: outcomeOf(answered),
      again: outcomeOf(again),
    }).toStrictEqual({
      held: { failed: "permission.awaiting_confirmation" },
      sentWhileHeld: 0,
      answered: { drafted: true },
      again: { drafted: true },
    });
    // Drafted once, as the person confirmed it: the repeats replayed it.
    await expect(sentCount(subject)).resolves.toBe(1);
  });

  it("refuse arguments the contract doesn't allow before connect sees them", async () => {
    const mailer = await mailerApp();
    const result = await call(mailer, "mail.careless", {});
    const pending = await inboxHeld(mailer.builder);
    expect({ outcome: outcomeOf(result), held: pending.length }).toStrictEqual({
      outcome: { failed: "permission.invalid_args" },
      held: 0,
    });
  });

  it("stop a binding once connect serves another contract than was approved", async () => {
    const mailer = await mailerApp();
    const changed = servingEnv(withOutput("list", someMessages));
    const reshaped = await call(mailer, "mail.inbox", {}, undefined, changed);
    // A connection that is gone serves no contract at all.
    const listed = await mailer.admin.api.connections.list();
    const shared = listed.find((connection) => connection.scope === "shared");
    await mailer.admin.api.connections.disconnect(shared?.id ?? "");
    const disconnected = await call(mailer, "mail.inbox", {});
    // Nor does one connect deleted, as a release deletes every connection
    // of a kind it removes, its App's binding and grant kept as they were.
    const other = await mailerApp();
    await goneFromConnect(other.connectionId);
    const deleted = await call(other, "mail.inbox", {});
    expect({
      reshaped: outcomeOf(reshaped),
      disconnected: outcomeOf(disconnected),
      deleted: outcomeOf(deleted),
    }).toStrictEqual({
      reshaped: { failed: "permission.unavailable" },
      disconnected: { failed: "app.unreadable" },
      deleted: { failed: "app.unreadable" },
    });
  });

  it("refuse an answer outside the contract connect serves", async () => {
    const mailer = await mailerApp({ bind: false });
    const changed = servingEnv(withOutput("list", someMessages));
    // Approved against the stricter contract, which the real answer (no
    // messages) breaks.
    const admin = await mailer.admin.api.whoami();
    await approveBinding(changed, admin, mailer.subject, mailer.approval);
    const result = await call(mailer, "mail.inbox", {}, undefined, changed);
    expect(outcomeOf(result)).toStrictEqual({
      failed: "contract.invalid_permission_result",
    });
  });

  it("carry the connections a call read into its provenance", async () => {
    const mailer = await mailerApp();
    const answered = await callAppFunction(
      env,
      mailer.by,
      mailer.release.manifest.resourceId,
      JSON.stringify({
        reference: { name: "mail.inbox", kind: "action" },
        args: {},
      }),
      "workflow"
    );
    const permissions = await mailer.admin.api.permissions.list();
    const connection = permissions.find(({ id }) => id === mailer.permission);
    expect(answered.provenance?.truncated).toBeFalsy();
    expect(answered.provenance?.connections).toStrictEqual([
      {
        connectionId:
          connection?.object.type === "connection"
            ? connection.object.connectionId
            : "",
        resources: [],
      },
    ]);
  });

  it("hold a side effect of the builder's next version as the last one's, on the access already granted", async () => {
    const mailer = await mailerApp();
    // The builder's next version changes nothing the binding approved.
    await commitApp(mailer.builder.api, mailer.release.manifest.resourceId, {
      "README.md": "Mailer.",
    });
    await makeLive(
      env,
      await mailer.builder.api.whoami(),
      mailer.release.manifest.resourceId,
      2
    );
    const next = {
      ...mailer,
      release: await loadRelease(
        env,
        appIdSchema.parse(mailer.release.manifest.resourceId),
        2
      ),
    };
    // A routine sweep cannot discard the evidence the approval uses
    // to verify this release is identical to the one reviewed.
    const removeNewer = await newerReleases(
      appIdSchema.parse(mailer.release.manifest.resourceId)
    );
    try {
      await sweepReleases(env, new Date(Date.now() + sealGraceMs + 60_000));
    } finally {
      await removeNewer();
    }
    const input = { to: "ada@acme.test", subject: "Next" };
    // The grant and the binding carry over: no admin is asked again.
    const held = await call(next, "mail.draft", input, "next-1");
    expect({
      held: outcomeOf(held),
      sent: await sentCount("Next"),
    }).toStrictEqual({
      held: { failed: "permission.awaiting_confirmation" },
      sent: 0,
    });
  });

  it("require fresh approval for a replacement seal and identical later releases", async () => {
    const mailer = await mailerApp();
    const { admin, builder, subject, approval, by } = mailer;
    // Model an approval that predates the surviving seal of version 1.
    await drizzle(env.DB)
      .update(bindingApprovals)
      .set({ approvedAt: new Date(0) })
      .where(eq(bindingApprovals.id, mailer.binding?.id ?? ""));
    const sameVersion = outcomeOf(await call(mailer, "mail.inbox", {}));
    await commitApp(builder.api, subject.id, { "README.md": "Mailer." });
    await makeLive(env, by, subject.id, 2);
    const next = {
      by,
      release: await loadRelease(env, appIdSchema.parse(subject.id), 2),
    };
    const pending = await offersOf(mailer);
    expect({
      sameVersion,
      laterVersion: outcomeOf(await call(next, "mail.inbox", {})),
      pending: pending.map(({ alias }) => alias),
    }).toStrictEqual({
      sameVersion: { failed: "permission.unavailable" },
      laterVersion: { failed: "permission.unavailable" },
      pending: ["mail"],
    });
    await admin.api.bindingApprovals.approve(subject, {
      ...approval,
      reviewed: { version: 2 },
    });
    expect(outcomeOf(await call(next, "mail.inbox", {}))).toBe(0);
  });

  it("require review after a change of recipient even when the mail binding stays the same", async () => {
    const mailer = await mailerApp();
    const { admin, builder, subject, approval, by } = mailer;
    const input = { to: "ada@acme.test", subject: "Review" };
    await call(mailer, "mail.draft", input, "original");
    const held = await heldDraft(mailer);
    const source = mailFiles().files["server/mail.ts"];
    if (source === undefined) {
      throw new Error("Missing mail action");
    }
    await commitApp(builder.api, subject.id, {
      "server/mail.ts": source.replace(
        "address: args.to",
        'address: "other@acme.test"'
      ),
    });
    await makeLive(env, by, subject.id, 2);
    const next = {
      by,
      release: await loadRelease(env, appIdSchema.parse(subject.id), 2),
    };
    const review = await admin.api.bindingApprovals.review(subject.id);
    const pending = await offersOf(mailer);
    expect({
      state: review.resources[0]?.state,
      pending: pending.map(({ alias }) => alias),
      read: outcomeOf(await call(next, "mail.inbox", {})),
      write: outcomeOf(await call(next, "mail.draft", input, "changed")),
      confirmed: await failure(
        async () =>
          await builder.api.pendingActions.confirm(held.id, held.inputHash)
      ),
      sent: await sentCount(input.subject),
    }).toStrictEqual({
      state: "unbound",
      pending: ["mail"],
      read: { failed: "permission.unavailable" },
      write: { failed: "permission.unavailable" },
      confirmed: "permission.unavailable",
      sent: 0,
    });
    await admin.api.bindingApprovals.approve(subject, {
      ...approval,
      reviewed: { version: 2 },
    });
    expect(outcomeOf(await call(next, "mail.inbox", {}))).toBe(0);
  });

  it("refuse a call key replayed with another payload", async () => {
    const mailer = await mailerApp();
    await call(mailer, "mail.draftFresh", {}, "fresh-1");
    const replayed = await call(mailer, "mail.draftFresh", {}, "fresh-1");
    expect(outcomeOf(replayed)).toStrictEqual({
      failed: "permission.idempotency_conflict",
    });
  });

  it("answer a declined side effect as declined, under its call's key, never sent", async () => {
    const mailer = await mailerApp();
    const input = { to: "ada@acme.test", subject: "Declined" };
    await call(mailer, "mail.draft", input, "declined-1");
    const waiting = await heldDraft(mailer);
    await mailer.builder.api.pendingActions.decline(waiting.id);
    const again = await call(mailer, "mail.draft", input, "declined-1");
    expect({
      again: outcomeOf(again),
      sent: await sentCount("Declined"),
    }).toStrictEqual({
      again: { failed: "permission.declined" },
      sent: 0,
    });
  });

  it("drop a held side effect when its binding is revoked", async () => {
    const mailer = await mailerApp();
    await call(
      mailer,
      "mail.draft",
      { to: "ada@acme.test", subject: "Late" },
      "late-1"
    );
    await mailer.admin.api.bindingApprovals.revoke(
      mailer.subject,
      mailer.binding?.id ?? ""
    );
    const waiting = await inboxHeld(mailer.builder);
    expect({
      waiting: waiting.length,
      sent: await sentCount("Late"),
    }).toStrictEqual({
      waiting: 0,
      sent: 0,
    });
  });

  it("drop a held side effect when its connection permission is revoked, recorded as such", async () => {
    const mailer = await mailerApp();
    await call(
      mailer,
      "mail.draft",
      { to: "ada@acme.test", subject: "Ungranted" },
      "ungranted-1"
    );
    const held = await heldDraft(mailer);
    await mailer.admin.api.permissions.revoke(mailer.permission);
    const waiting = await inboxHeld(mailer.builder);
    const dropped = await vi.waitFor(async () => {
      const events = await allEvents();
      const found = events.find(
        ({ action, detail }) =>
          action === "connection.action.dropped" &&
          detail.pendingActionId === held.id
      );
      if (found === undefined) {
        throw new Error("Its drop isn't in the audit log yet");
      }
      return found;
    }, 10_000);
    expect({
      waiting: waiting.length,
      reason: dropped.detail.reason,
      sent: await sentCount("Ungranted"),
    }).toStrictEqual({
      waiting: 0,
      reason: "permission.revoked",
      sent: 0,
    });
  });

  it("refuse to confirm a held side effect its binding no longer serves, and drop it", async () => {
    const mailer = await mailerApp();
    await call(
      mailer,
      "mail.draft",
      { to: "ada@acme.test", subject: "Stale" },
      "stale-1"
    );
    const held = await heldDraft(mailer);
    // Revoked behind the API's back, so nothing dropped the held action:
    // only the check on confirming stands between it and Graph.
    await drizzle(env.DB)
      .update(bindingApprovals)
      .set({ status: "revoked", revokedAt: new Date(), revokedBy: "test" })
      .where(eq(bindingApprovals.id, mailer.binding?.id ?? ""));
    // Through the session, as the person's client confirms: the refusal
    // reaches it with its code, not redacted.
    const refused = await failure(
      async () =>
        await mailer.builder.api.pendingActions.confirm(held.id, held.inputHash)
    );
    const waiting = await inboxHeld(mailer.builder);
    expect({
      refused,
      sent: await sentCount("Stale"),
      waiting: waiting.length,
    }).toStrictEqual({
      refused: "permission.unavailable",
      sent: 0,
      waiting: 0,
    });
  });

  it("refuse to confirm a held side effect whose contract drifted since", async () => {
    const mailer = await mailerApp();
    await call(
      mailer,
      "mail.draft",
      { to: "ada@acme.test", subject: "Drift" },
      "drift-1"
    );
    const held = await heldDraft(mailer);
    const changed = servingEnv(
      withOutput("create", {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      })
    );
    const refused = await failure(
      async () =>
        await confirmPendingAction(changed, mailer.by, held.id, held.inputHash)
    );
    const waiting = await inboxHeld(mailer.builder);
    expect({
      refused,
      sent: await sentCount("Drift"),
      waiting: waiting.length,
    }).toStrictEqual({
      refused: "permission.unavailable",
      sent: 0,
      waiting: 0,
    });
  });
});
