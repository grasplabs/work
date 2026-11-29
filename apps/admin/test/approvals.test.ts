import { env } from "cloudflare:workers";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { fetchPlatform } from "../src/admin/platform-data.ts";
import { adminDatabase } from "../src/db/act.ts";
import {
  alerts,
  approvalRequests,
  auditEvents,
  channels,
  clients,
  rollouts,
} from "../src/db/schema.ts";
import { declineRequest, requestLapseMs } from "../src/rollout/approvals.ts";
import {
  approveRequest,
  pinClient,
  promoteRelease,
  setClientChannel,
} from "../src/rollout/channels.ts";
import { RolloutError } from "../src/rollout/errors.ts";
import {
  approveRequestFn,
  promoteReleaseFn,
} from "../src/rollout/functions.ts";
import { rolloutPass } from "../src/rollout/scheduler.ts";
import { channelReleases } from "../src/rollout/targets.ts";
import { mockAccess } from "./access.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { promoteToStable, releaseToEdge, waitingRequest } from "./edge.ts";
import { approver, client, db, staff } from "./hosting.ts";
import { callServerFn } from "./pages.ts";
import { placedRelease } from "./placed.ts";
import { racingDb } from "./racing-db.ts";
import { useStoreSecrets } from "./secrets-store.ts";

// The two-person rule (src/rollout/approvals.ts): what changes what
// Stable's organizations run only asks, and happens once another staff
// member approves exactly that. How it can fail, each tried below:
// - one person changing Stable alone: approving their own request, under
//   another case or a `+tag` of their address, or the change landing on
//   the request itself; a pin or a channel move of an organization on
//   Stable going around it;
// - an approver deciding another request than the one they looked at
//   (withdrawn, and asked again for something else);
// - an approval that skips a check the change runs, lands twice at once,
//   or lands after a withdrawal or a lapse that won the race;
// - two requests of one subject at once, or one no one can take back;
// - a request that never lapses, or one approved after it did;
// - a request or its decision without its audit event naming both
//   people; a request nobody is told of, its alert lost;
// - an older admin, during one deploy, moving Stable while a request
//   waits.

const token = "test-deployer-token-approvals-5c1e8d";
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

/** An active organization following `channel`. */
const organizationOn = async (
  channel: "edge" | "beta" | "stable"
): Promise<string> => {
  const id = await client();
  await db
    .update(clients)
    .set({ status: "active", channel })
    .where(eq(clients.id, id));
  return id;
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

/** The audit events of `actions`, oldest first: who did what, about which organization, and its detail. */
const eventsOf = async (...actions: string[]) => {
  const rows = await db
    .select({
      actor: auditEvents.actor,
      action: auditEvents.action,
      clientId: auditEvents.clientId,
      detail: auditEvents.detail,
    })
    .from(auditEvents)
    .where(inArray(auditEvents.action, actions))
    .orderBy(asc(auditEvents.at), asc(sql`rowid`));
  return rows.map(({ detail, ...event }) => ({
    ...event,
    detail: detailSchema.parse(JSON.parse(detail ?? "{}")),
  }));
};

/** The audit events of `actions` about Stable, oldest first. */
const stableEventsOf = async (...actions: string[]) => {
  const events = await eventsOf(...actions);
  return events.filter(({ detail }) => detail.channel === "stable");
};

/** The release Stable points at; null for none. */
const stableRelease = async (): Promise<string | null> => {
  const pointing = await channelReleases(db);
  return pointing.stable;
};

/** Client `clientId`'s channel and pin. */
const organization = async (clientId: string) =>
  await db
    .select({ channel: clients.channel, pinned: clients.pinnedReleaseId })
    .from(clients)
    .where(eq(clients.id, clientId))
    .get();

/** What waits, as `email` reads the Platform page: what each asks, who asked, and whether it's theirs. */
const waitingAs = async (email: string) => {
  const { approvals } = await callServerFn(fetchPlatform, undefined, {
    email,
  });
  return approvals.map(
    ({ asked, requestedBy, yours, reach, lapsesAt, requestedAt }) => ({
      action: asked.action,
      requestedBy,
      yours,
      reach,
      lapsesIn: lapsesAt.getTime() - requestedAt.getTime(),
    })
  );
};

describe("the two-person rule", () => {
  useStoreSecrets({ deployer: token });
  beforeEach(async () => {
    await db.delete(approvalRequests);
    await db.delete(rollouts);
    await db.delete(channels);
    await db.delete(auditEvents);
    await db.delete(alerts);
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(eq(clients.status, "active"));
  });

  it("asks for a move of Stable, refused to whoever asked under any spelling of their address, and moves Stable once a second staff member approves it, both named", async () => {
    const release = await onBeta("feat(core): approved by two");
    await organizationOn("stable");

    const asked = await callServerFn(promoteReleaseFn, {
      channel: "stable",
      releaseId: release,
    });
    const beforeApproval = {
      stable: await stableRelease(),
      asker: await waitingAs(staff.email),
      other: await waitingAs(approver.email),
    };
    const decision = await waitingRequest(env);
    const own = await Promise.all(
      [staff.email, staff.email.toUpperCase(), "staff+review@grasp.test"].map(
        async (email) =>
          await callServerFn(approveRequestFn, decision, { email })
      )
    );
    const approved = await callServerFn(approveRequestFn, decision, {
      email: approver.email,
    });
    const told = await db.select({ event: alerts.event }).from(alerts);
    const [rollout] = await db
      .select({ id: rollouts.id, status: rollouts.status })
      .from(rollouts)
      .where(eq(rollouts.channel, "stable"));
    const [request] = await db
      .select({ at: auditEvents.at })
      .from(auditEvents)
      .where(eq(auditEvents.action, "approval.request"));

    expect({
      asked,
      beforeApproval,
      own,
      approved,
      stable: await stableRelease(),
      after: await waitingAs(approver.email),
      rollouts: await stableRollouts(),
      events: await stableEventsOf("approval.request", "channel.promote"),
      // This request's alert; a pass may tell of the fleet beside it.
      told: told
        .map(({ event }) => detailSchema.parse(JSON.parse(event)))
        .filter(({ kind }) => kind === "approval_waiting"),
    }).toStrictEqual({
      asked: { done: true, refused: null },
      beforeApproval: {
        stable: null,
        asker: [
          {
            action: "channel.promote",
            requestedBy: staff.email,
            yours: true,
            reach: 1,
            lapsesIn: requestLapseMs,
          },
        ],
        other: [
          {
            action: "channel.promote",
            requestedBy: staff.email,
            yours: false,
            reach: 1,
            lapsesIn: requestLapseMs,
          },
        ],
      },
      own: [
        { done: false, refused: "own_request" },
        { done: false, refused: "own_request" },
        { done: false, refused: "own_request" },
      ],
      approved: { done: true, refused: null },
      stable: release,
      after: [],
      rollouts: [
        {
          releaseId: release,
          // Running, or done at once: one organization, no runs here.
          status: rollout?.status,
          startedBy: staff.email,
          approvedBy: approver.email,
        },
      ],
      events: [
        {
          actor: staff.email,
          action: "approval.request",
          clientId: null,
          detail: { what: "channel.promote", channel: "stable", release },
        },
        {
          actor: approver.email,
          action: "channel.promote",
          clientId: null,
          detail: {
            channel: "stable",
            back: false,
            rollout: rollout?.id,
            requestedBy: staff.email,
            request: decision.requestId,
          },
        },
      ],
      told: [
        {
          kind: "approval_waiting",
          requestId: decision.requestId,
          asked: {
            action: "channel.promote",
            channel: "stable",
            releaseId: release,
            fromReleaseId: null,
          },
          requestedBy: staff.email,
          lapsesAt: (request?.at.getTime() ?? 0) + requestLapseMs,
        },
      ],
    });
  });

  it("asks for a pin, an unpin, or a move off or onto Stable of an organization, and does it once another approves, while organizations on Beta and Edge change at once", async () => {
    const release = await onBeta("feat(core): pinned to");
    const onStable = await organizationOn("stable");
    const onBetaOrg = await organizationOn("beta");

    await pinClient(env, staff, { clientId: onStable, releaseId: release });
    const pinWaits = await organization(onStable);
    await approveRequest(
      env,
      approver,
      await waitingRequest(env, `client:${onStable}`)
    );
    const pinned = await organization(onStable);
    await pinClient(env, staff, { clientId: onStable, releaseId: null });
    await approveRequest(
      env,
      approver,
      await waitingRequest(env, `client:${onStable}`)
    );
    await setClientChannel(env, staff, { clientId: onStable, channel: "beta" });
    const moveWaits = await organization(onStable);
    await approveRequest(
      env,
      approver,
      await waitingRequest(env, `client:${onStable}`)
    );
    const moved = await organization(onStable);
    // Beta and Edge, and their organizations, change at once.
    await pinClient(env, staff, { clientId: onBetaOrg, releaseId: release });
    await setClientChannel(env, staff, {
      clientId: onBetaOrg,
      channel: "edge",
    });
    const atOnce = await organization(onBetaOrg);
    // Onto Stable asks too.
    await setClientChannel(env, staff, {
      clientId: onBetaOrg,
      channel: "stable",
    });
    const ontoWaits = await organization(onBetaOrg);
    const pinEvents = await eventsOf(
      "client.pin",
      "client.unpin",
      "client.channel"
    );

    expect({
      pinWaits,
      pinned,
      moveWaits,
      moved,
      atOnce,
      ontoWaits,
      events: pinEvents.map(({ actor, action, clientId, detail }) => ({
        actor,
        action,
        organization: clientId === onStable ? "on stable" : "on beta",
        requestedBy: detail.requestedBy ?? null,
      })),
    }).toStrictEqual({
      pinWaits: { channel: "stable", pinned: null },
      pinned: { channel: "stable", pinned: release },
      moveWaits: { channel: "stable", pinned: null },
      moved: { channel: "beta", pinned: null },
      atOnce: { channel: "edge", pinned: release },
      ontoWaits: { channel: "edge", pinned: release },
      events: [
        {
          actor: approver.email,
          action: "client.pin",
          organization: "on stable",
          requestedBy: staff.email,
        },
        {
          actor: approver.email,
          action: "client.unpin",
          organization: "on stable",
          requestedBy: staff.email,
        },
        {
          actor: approver.email,
          action: "client.channel",
          organization: "on stable",
          requestedBy: staff.email,
        },
        {
          actor: staff.email,
          action: "client.pin",
          organization: "on beta",
          requestedBy: null,
        },
        {
          actor: staff.email,
          action: "client.channel",
          organization: "on beta",
          requestedBy: null,
        },
      ],
    });
  });

  it("refuses an approval of an organization's change once the organization changed another way", async () => {
    const onStable = await organizationOn("stable");
    await setClientChannel(env, staff, { clientId: onStable, channel: "beta" });
    const seen = await waitingRequest(env, `client:${onStable}`);
    // An older admin, during one deploy, moves it itself.
    await db
      .update(clients)
      .set({ channel: "edge" })
      .where(eq(clients.id, onStable));

    expect({
      refused: await refusalOf(approveRequest(env, approver, seen)),
      still: await organization(onStable),
    }).toStrictEqual({
      refused: "client_changed",
      still: { channel: "edge", pinned: null },
    });
  });

  it("lets one request wait a subject at a time, declined by anyone else and withdrawn by whoever asked, each audited with who asked", async () => {
    const first = await onBeta("feat(core): asked first");
    const second = await onBeta("feat(core): asked second");

    await promoteRelease(env, staff, { channel: "stable", releaseId: first });
    const another = await refusalOf(
      promoteRelease(env, approver, { channel: "stable", releaseId: second })
    );
    await declineRequest(env, approver, await waitingRequest(env));
    await promoteRelease(env, staff, { channel: "stable", releaseId: second });
    const withdrawn = await waitingRequest(env);
    await declineRequest(env, staff, withdrawn);
    const declines = await eventsOf("approval.decline");

    expect({
      another,
      approvingNone: await refusalOf(approveRequest(env, approver, withdrawn)),
      decliningNone: await refusalOf(declineRequest(env, approver, withdrawn)),
      stable: await stableRelease(),
      left: await waitingAs(staff.email),
      decisions: declines.map(({ actor, detail }) => ({
        actor,
        release: detail.release,
        requestedBy: detail.requestedBy,
      })),
    }).toStrictEqual({
      another: "approval_pending",
      approvingNone: "no_request",
      decliningNone: "no_request",
      stable: null,
      left: [],
      decisions: [
        { actor: approver.email, release: first, requestedBy: staff.email },
        { actor: staff.email, release: second, requestedBy: staff.email },
      ],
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
    const seen = await waitingRequest(env);
    await declineRequest(env, staff, seen);
    await promoteRelease(env, staff, { channel: "stable", releaseId: before });

    expect({
      approved: await refusalOf(approveRequest(env, approver, seen)),
      declined: await refusalOf(declineRequest(env, approver, seen)),
      stable: await stableRelease(),
      waiting: await waitingAs(approver.email).then(({ length }) => length),
    }).toStrictEqual({
      approved: "request_changed",
      declined: "request_changed",
      stable: release,
      // The new request stands, for someone to look at.
      waiting: 1,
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
      approveRequest(env, approver, await waitingRequest(env))
    );
    await db.update(rollouts).set({ status: "running" }).where(beta);
    const approved = await refusalOf(
      approveRequest(env, approver, await waitingRequest(env))
    );

    expect({ halted, approved, stable: await stableRelease() }).toStrictEqual({
      halted: "previous_channel_halted",
      approved: null,
      stable: release,
    });
  });

  it("moves Stable once when two staff members approve at once", async () => {
    const release = await onBeta("feat(core): approved twice");
    await promoteRelease(env, staff, { channel: "stable", releaseId: release });
    const seen = await waitingRequest(env);
    const other = { email: "another@grasp.test", sub: "sub-another" };

    const outcomes = await Promise.all([
      refusalOf(approveRequest(env, approver, seen)),
      refusalOf(approveRequest(env, other, seen)),
    ]);
    const rows = await stableRollouts();
    const promotions = await stableEventsOf("channel.promote");

    expect({
      approved: outcomes.filter((outcome) => outcome === null).length,
      refused: outcomes.filter(
        (outcome) => outcome === "channel_changed" || outcome === "no_request"
      ).length,
      rollouts: rows.length,
      promotions: promotions.length,
    }).toStrictEqual({ approved: 1, refused: 1, rollouts: 1, promotions: 1 });
  });

  it("refuses an approval whose request was withdrawn, or lapsed, between its checks and the batch that does it, changing nothing", async () => {
    const release = await onBeta("feat(core): withdrawn as approved");
    await promoteRelease(env, staff, { channel: "stable", releaseId: release });
    const withdrawing = racingDb(async (database) => {
      await adminDatabase(database).delete(approvalRequests);
    });
    const withdrawn = await refusalOf(
      approveRequest(
        { ...env, DB: withdrawing },
        approver,
        await waitingRequest(env)
      )
    );
    await promoteRelease(env, staff, { channel: "stable", releaseId: release });
    const lapsing = racingDb(async (database) => {
      await adminDatabase(database)
        .update(approvalRequests)
        .set({ requestedAt: new Date(Date.now() - requestLapseMs - 60_000) });
    });
    const lapsed = await refusalOf(
      approveRequest(
        { ...env, DB: lapsing },
        approver,
        await waitingRequest(env)
      )
    );

    expect({
      withdrawn,
      lapsed,
      stable: await stableRelease(),
      rollouts: await stableRollouts().then(({ length }) => length),
    }).toStrictEqual({
      withdrawn: "no_request",
      lapsed: "request_lapsed",
      stable: null,
      rollouts: 0,
    });
  });

  it("lapses a request nobody decided within a day: refused to approve then, and taken away by the rollout pass, audited", async () => {
    const release = await onBeta("feat(core): nobody approved");
    await promoteRelease(env, staff, { channel: "stable", releaseId: release });
    const seen = await waitingRequest(env);
    // Asked a day and a minute ago.
    await db
      .update(approvalRequests)
      .set({ requestedAt: new Date(Date.now() - requestLapseMs - 60_000) });

    const lapsed = await refusalOf(approveRequest(env, approver, seen));
    await rolloutPass(env);
    const lapses = await eventsOf("approval.lapse");

    expect({
      lapsed,
      waiting: await waitingAs(approver.email),
      stable: await stableRelease(),
      events: lapses.map(({ actor, detail }) => ({
        actor,
        release: detail.release,
        requestedBy: detail.requestedBy,
      })),
    }).toStrictEqual({
      lapsed: "request_lapsed",
      waiting: [],
      stable: null,
      events: [{ actor: "system", release, requestedBy: staff.email }],
    });
  });

  it("tells a waiting request's alert again at each rollout pass, so one its Worker never recorded isn't lost", async () => {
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

  it("refuses a move of Stable an older admin made moot while it waited", async () => {
    const release = await onBeta("feat(core): moved by an older admin");
    await promoteRelease(env, staff, { channel: "stable", releaseId: release });
    // An older admin, during one deploy, knows no request: it moves
    // Stable itself.
    await db
      .insert(channels)
      .values({ id: "stable", releaseId: release, updatedAt: new Date() });

    await expect(
      refusalOf(approveRequest(env, approver, await waitingRequest(env)))
    ).resolves.toBe("promotion_not_allowed");
  });
});
