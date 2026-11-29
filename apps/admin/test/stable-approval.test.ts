import { env } from "cloudflare:workers";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { fetchChannels } from "../src/admin/platform-data.ts";
import { adminDatabase } from "../src/db/act.ts";
import { alerts, auditEvents, channels, rollouts } from "../src/db/schema.ts";
import {
  approvePromotion,
  declinePromotion,
  promoteRelease,
  requestLapseMs,
} from "../src/rollout/channels.ts";
import { RolloutError } from "../src/rollout/errors.ts";
import {
  approvePromotionFn,
  promoteReleaseFn,
} from "../src/rollout/functions.ts";
import { rolloutPass } from "../src/rollout/scheduler.ts";
import { channelReleases } from "../src/rollout/targets.ts";
import { mockAccess } from "./access.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { promoteToStable, releaseToEdge, stableRequest } from "./edge.ts";
import { approver, db, staff } from "./hosting.ts";
import { callServerFn } from "./pages.ts";
import { placedRelease } from "./placed.ts";
import { racingDb } from "./racing-db.ts";
import { useStoreSecrets } from "./secrets-store.ts";

// The two-person rule for Stable (src/rollout/channels.ts): promoting to
// Stable asks, and Stable moves only once another staff member approves.
// How it can fail, each tried below:
// - one person moving Stable alone: approving their own request, under
//   another case of their address, or Stable moving on the request itself;
// - a request deploying anything before it's approved;
// - an approval that skips a check the promotion ran (a release whose
//   rollout before halted since it was asked), or lands twice at once;
// - two requests of Stable at once, or one no one can take back;
// - a request that never lapses, or one approved after it did;
// - a request or its decision without its audit event, or naming one
//   person but not the other; a request nobody is told of;
// - an older admin, during one deploy, moving Stable while a request
//   waits, leaving it without its rollout.

const token = "test-deployer-token-stable-approval-5c1e8d";
mockCloudflareApi(token);
// After the fake API: Access's keys are served, the rest goes to the fake.
mockAccess();

/** The refusal's code `task` answers, or null when it went through. */
const refusalOf = async (task: Promise<void>): Promise<string | null> => {
  try {
    await task;
    return null;
  } catch (error) {
    if (error instanceof RolloutError) {
      return error.code;
    }
    throw error;
  }
};

/** A new release, taken to Edge and Beta as staff do. */
const onBeta = async (notes: string): Promise<string> => {
  const release = await placedRelease(notes);
  await releaseToEdge(env, [release]);
  await promoteRelease(env, staff, { channel: "beta", releaseId: release });
  return release;
};

/** Stable's rollouts, oldest first: release, status, who started and who approved it. */
const stableRollouts = async () =>
  await db
    .select({
      releaseId: rollouts.releaseId,
      status: rollouts.status,
      startedBy: rollouts.startedBy,
      approvedBy: rollouts.approvedBy,
    })
    .from(rollouts)
    .where(eq(rollouts.channel, "stable"))
    .orderBy(asc(rollouts.startedAt), asc(sql`rowid`));

const detailSchema = z.record(z.string(), z.unknown());

/** The audit events of `actions` about Stable, oldest first: who did what, and its detail. */
const stableEventsOf = async (...actions: string[]) => {
  const rows = await db
    .select({
      actor: auditEvents.actor,
      action: auditEvents.action,
      detail: auditEvents.detail,
    })
    .from(auditEvents)
    .where(inArray(auditEvents.action, actions))
    .orderBy(asc(auditEvents.at), asc(sql`rowid`));
  return rows
    .map(({ detail, ...event }) => ({
      ...event,
      detail: detailSchema.parse(JSON.parse(detail ?? "{}")),
    }))
    .filter(({ detail }) => detail.channel === "stable");
};

/** The release Stable points at; null for none. */
const stableRelease = async (): Promise<string | null> => {
  const pointing = await channelReleases(db);
  return pointing.stable;
};

/** Stable's move that waits, as `email` reads the Platform page: its release, who asked, and whether it's theirs. */
const waitingAs = async (email: string) => {
  const read = await callServerFn(fetchChannels, undefined, { email });
  const request = read.find(({ channel }) => channel === "stable")?.request;
  return request === null || request === undefined
    ? null
    : {
        releaseId: request.releaseId,
        requestedBy: request.requestedBy,
        yours: request.yours,
        lapsesIn: request.lapsesAt.getTime() - request.requestedAt.getTime(),
      };
};

describe("moving Stable takes two people", () => {
  useStoreSecrets({ deployer: token });
  beforeEach(async () => {
    await db.delete(rollouts);
    await db.delete(channels);
    await db.delete(auditEvents);
    await db.delete(alerts);
  });

  it("asks for a promotion to Stable, refused to whoever asked, and moves Stable once a second staff member approves it, both named", async () => {
    const release = await onBeta("feat(core): approved by two");

    const asked = await callServerFn(promoteReleaseFn, {
      channel: "stable",
      releaseId: release,
    });
    const beforeApproval = {
      stable: await stableRelease(),
      asker: await waitingAs(staff.email),
      other: await waitingAs(approver.email),
    };
    const ownApproval = await callServerFn(
      approvePromotionFn,
      await stableRequest(env),
      { email: staff.email }
    );
    // The same person, under another case of the same address.
    const shouted = await callServerFn(
      approvePromotionFn,
      await stableRequest(env),
      { email: staff.email.toUpperCase() }
    );
    // The same mailbox, by a `+tag` of its address.
    const tagged = await callServerFn(
      approvePromotionFn,
      await stableRequest(env),
      { email: "staff+review@grasp.test" }
    );
    const [waiting] = await stableRollouts();
    const approved = await callServerFn(
      approvePromotionFn,
      await stableRequest(env),
      { email: approver.email }
    );
    const told = await db.select({ event: alerts.event }).from(alerts);
    const asking = await db
      .select({ id: rollouts.id, startedAt: rollouts.startedAt })
      .from(rollouts)
      .where(eq(rollouts.channel, "stable"))
      .get();

    expect({
      asked,
      beforeApproval,
      ownApproval,
      shouted,
      tagged,
      approved,
      waiting: waiting?.status,
      stable: await stableRelease(),
      after: await waitingAs(approver.email),
      rollouts: await stableRollouts(),
      events: await stableEventsOf("rollout.request", "channel.promote"),
      told: told.map(({ event }) => detailSchema.parse(JSON.parse(event))),
    }).toStrictEqual({
      asked: { done: true, refused: null },
      beforeApproval: {
        stable: null,
        asker: {
          releaseId: release,
          requestedBy: staff.email,
          yours: true,
          lapsesIn: requestLapseMs,
        },
        other: {
          releaseId: release,
          requestedBy: staff.email,
          yours: false,
          lapsesIn: requestLapseMs,
        },
      },
      ownApproval: { done: false, refused: "own_request" },
      shouted: { done: false, refused: "own_request" },
      tagged: { done: false, refused: "own_request" },
      approved: { done: true, refused: null },
      waiting: "pending",
      stable: release,
      after: null,
      rollouts: [
        {
          releaseId: release,
          // No company follows Stable here: the pass the approval ran
          // finds its rollout done at once.
          status: "done",
          startedBy: staff.email,
          approvedBy: approver.email,
        },
      ],
      events: [
        {
          actor: staff.email,
          action: "rollout.request",
          detail: { channel: "stable", release, back: false },
        },
        {
          actor: approver.email,
          action: "channel.promote",
          detail: {
            channel: "stable",
            back: false,
            rollout: asking?.id,
            requestedBy: staff.email,
          },
        },
      ],
      told: [
        {
          kind: "approval_waiting",
          rolloutId: asking?.id,
          channel: "stable",
          releaseId: release,
          requestedBy: staff.email,
          back: false,
          lapsesAt: (asking?.startedAt.getTime() ?? 0) + requestLapseMs,
        },
      ],
    });
  });

  it("lets one move of Stable wait at a time, declined by anyone else and withdrawn by whoever asked, each audited with who asked", async () => {
    const first = await onBeta("feat(core): asked first");
    const second = await onBeta("feat(core): asked second");

    await promoteRelease(env, staff, { channel: "stable", releaseId: first });
    const another = await refusalOf(
      promoteRelease(env, approver, { channel: "stable", releaseId: second })
    );
    await declinePromotion(env, approver, await stableRequest(env));
    const afterDecline = await waitingAs(staff.email);
    await promoteRelease(env, staff, { channel: "stable", releaseId: second });
    await declinePromotion(env, staff, await stableRequest(env));
    const approvingNone = await refusalOf(
      approvePromotion(env, approver, await stableRequest(env))
    );
    const decliningNone = await refusalOf(
      declinePromotion(env, approver, await stableRequest(env))
    );

    expect({
      another,
      afterDecline,
      approvingNone,
      decliningNone,
      stable: await stableRelease(),
      left: await stableRollouts(),
      decisions: await stableEventsOf("rollout.decline"),
    }).toStrictEqual({
      another: "approval_pending",
      afterDecline: null,
      approvingNone: "no_request",
      decliningNone: "no_request",
      stable: null,
      left: [],
      decisions: [
        {
          actor: approver.email,
          action: "rollout.decline",
          detail: {
            channel: "stable",
            release: first,
            requestedBy: staff.email,
          },
        },
        {
          actor: staff.email,
          action: "rollout.decline",
          detail: {
            channel: "stable",
            release: second,
            requestedBy: staff.email,
          },
        },
      ],
    });
  });

  it("asks for a rollback of Stable too, and leaves Edge and Beta moving at once", async () => {
    const before = await onBeta("feat(core): Stable's before");
    await promoteToStable(env, before);
    const release = await onBeta("feat(core): Stable's now");
    await promoteToStable(env, release);

    await promoteRelease(env, staff, { channel: "stable", releaseId: before });
    const waiting = await waitingAs(approver.email);
    const pointing = await channelReleases(db);
    await approvePromotion(env, approver, await stableRequest(env));
    const requests = await stableEventsOf("rollout.request");

    expect({
      waiting: waiting?.releaseId,
      pointing,
      after: await channelReleases(db),
      back: requests.at(-1)?.detail.back,
    }).toStrictEqual({
      waiting: before,
      // Beta took each release at once; Stable waited.
      pointing: { edge: release, beta: release, stable: release },
      after: { edge: release, beta: release, stable: before },
      back: true,
    });
  });

  it("runs every check again on approval: refused while the release's Beta rollout is halted, then approved once it runs", async () => {
    const release = await onBeta("feat(core): halted on Beta");
    await promoteRelease(env, staff, { channel: "stable", releaseId: release });
    const beta = and(
      eq(rollouts.channel, "beta"),
      eq(rollouts.releaseId, release)
    );
    await db.update(rollouts).set({ status: "halted" }).where(beta);

    const halted = await refusalOf(
      approvePromotion(env, approver, await stableRequest(env))
    );
    const stillWaiting = await waitingAs(approver.email);
    await db.update(rollouts).set({ status: "running" }).where(beta);
    const approved = await refusalOf(
      approvePromotion(env, approver, await stableRequest(env))
    );

    expect({
      halted,
      stillWaiting: stillWaiting?.releaseId,
      approved,
      stable: await stableRelease(),
    }).toStrictEqual({
      halted: "previous_channel_halted",
      stillWaiting: release,
      approved: null,
      stable: release,
    });
  });

  it("moves Stable once when two staff members approve at once", async () => {
    const release = await onBeta("feat(core): approved twice");
    await promoteRelease(env, staff, { channel: "stable", releaseId: release });
    const other = { email: "another@grasp.test", sub: "sub-another" };

    const outcomes = await Promise.all([
      refusalOf(approvePromotion(env, approver, await stableRequest(env))),
      refusalOf(approvePromotion(env, other, await stableRequest(env))),
    ]);
    const rows = await stableRollouts();
    const promotions = await stableEventsOf("channel.promote");

    expect({
      approved: outcomes.filter((outcome) => outcome === null).length,
      // The one after finds nothing waiting, or Stable moved as it read.
      refused: outcomes.filter(
        (outcome) => outcome === "channel_changed" || outcome === "no_request"
      ).length,
      rollouts: rows.map(({ status }) => status),
      promotions: promotions.length,
    }).toStrictEqual({
      approved: 1,
      refused: 1,
      rollouts: ["running"],
      promotions: 1,
    });
  });

  it("refuses an approval or a decline of a request that changed since it was looked at: withdrawn, and asked again to set Stable back", async () => {
    const before = await onBeta("feat(core): Stable's before");
    await promoteToStable(env, before);
    const release = await onBeta("feat(core): Stable's now");
    await promoteToStable(env, release);
    const newer = await onBeta("feat(core): asked first");
    await promoteRelease(env, staff, { channel: "stable", releaseId: newer });
    // What the approver's dialog holds.
    const seen = await stableRequest(env);
    await declinePromotion(env, staff, seen);
    await promoteRelease(env, staff, { channel: "stable", releaseId: before });

    const approved = await refusalOf(approvePromotion(env, approver, seen));
    const declined = await refusalOf(declinePromotion(env, approver, seen));
    const waiting = await waitingAs(approver.email);

    expect({
      approved,
      declined,
      stable: await stableRelease(),
      waiting: waiting?.releaseId,
    }).toStrictEqual({
      approved: "request_changed",
      declined: "request_changed",
      stable: release,
      // The new request stands, for someone to look at.
      waiting: before,
    });
  });

  it("refuses an approval whose request was withdrawn, or lapsed, between its checks and the batch that moves Stable, moving nothing", async () => {
    const release = await onBeta("feat(core): withdrawn as approved");
    await promoteRelease(env, staff, { channel: "stable", releaseId: release });
    const seen = await stableRequest(env);
    const withdrawing = racingDb(async (database) => {
      await adminDatabase(database)
        .delete(rollouts)
        .where(eq(rollouts.status, "pending"));
    });
    const withdrawn = await refusalOf(
      approvePromotion({ ...env, DB: withdrawing }, approver, seen)
    );
    await promoteRelease(env, staff, { channel: "stable", releaseId: release });
    const again = await stableRequest(env);
    const lapsing = racingDb(async (database) => {
      await adminDatabase(database)
        .update(rollouts)
        .set({ startedAt: new Date(Date.now() - requestLapseMs - 60_000) })
        .where(eq(rollouts.status, "pending"));
    });
    const lapsed = await refusalOf(
      approvePromotion({ ...env, DB: lapsing }, approver, again)
    );
    const rows = await stableRollouts();

    expect({
      withdrawn,
      lapsed,
      stable: await stableRelease(),
      running: rows.filter(({ status }) => status !== "pending"),
    }).toStrictEqual({
      withdrawn: "no_request",
      lapsed: "request_lapsed",
      stable: null,
      running: [],
    });
  });

  it("tells a waiting move's alert again at each rollout pass, so one its Worker never recorded isn't lost", async () => {
    const release = await onBeta("feat(core): alert lost");
    await promoteRelease(env, staff, { channel: "stable", releaseId: release });
    // As if the Worker stopped between the request's batch and its alert.
    await db.delete(alerts);

    await rolloutPass(env);
    const told = await db.select({ event: alerts.event }).from(alerts);

    expect(
      told.map(({ event }) => detailSchema.parse(JSON.parse(event)).kind)
    ).toStrictEqual(["approval_waiting"]);
  });

  it("lapses a move nobody approved within a day: refused to approve then, and taken away by the rollout pass, audited", async () => {
    const release = await onBeta("feat(core): nobody approved");
    await promoteRelease(env, staff, { channel: "stable", releaseId: release });
    // Asked a day and a minute ago.
    await db
      .update(rollouts)
      .set({ startedAt: new Date(Date.now() - requestLapseMs - 60_000) })
      .where(eq(rollouts.status, "pending"));

    const lapsed = await refusalOf(
      approvePromotion(env, approver, await stableRequest(env))
    );
    await rolloutPass(env);

    expect({
      lapsed,
      waiting: await waitingAs(approver.email),
      stable: await stableRelease(),
      events: await stableEventsOf("rollout.lapse"),
    }).toStrictEqual({
      lapsed: "request_lapsed",
      waiting: null,
      stable: null,
      events: [
        {
          actor: "system",
          action: "rollout.lapse",
          detail: { channel: "stable", release, requestedBy: staff.email },
        },
      ],
    });
  });

  it("gives Stable its rollout when an older admin moved it while a move waits, and refuses that move once Stable has it", async () => {
    const release = await onBeta("feat(core): moved by an older admin");
    await promoteRelease(env, staff, { channel: "stable", releaseId: release });
    // An older admin, during one deploy, knows no request: it moves
    // Stable itself (its row aside, which it may not have written).
    await db
      .insert(channels)
      .values({ id: "stable", releaseId: release, updatedAt: new Date() });

    await rolloutPass(env);
    const refused = await refusalOf(
      approvePromotion(env, approver, await stableRequest(env))
    );
    const rows = await stableRollouts();

    expect({
      rollouts: rows.map(({ status, startedBy }) => ({ status, startedBy })),
      refused,
    }).toStrictEqual({
      rollouts: [
        { status: "pending", startedBy: staff.email },
        // Done at once: no company follows Stable here.
        { status: "done", startedBy: "system" },
      ],
      refused: "promotion_not_allowed",
    });
  });
});
