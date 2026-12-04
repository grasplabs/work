import { env } from "cloudflare:workers";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { deliverAlerts } from "../../deployer/src/alerts/alert.ts";
import {
  alertChannels,
  alerts,
  auditEvents,
  channels,
  clients,
  clientWorkers,
  releases,
  rollouts,
} from "../../deployer/src/db/schema.ts";
import { previewChange } from "../../deployer/src/rollout/change-preview.ts";
import {
  deployOutsideWindow,
  pinClient,
  promoteRelease,
  setClientChannel,
  setMaintenanceWindow,
} from "../../deployer/src/rollout/channels.ts";
import { RolloutError } from "../../deployer/src/rollout/errors.ts";
import { channelReleases } from "../../deployer/src/rollout/targets.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import {
  moveTo,
  pin,
  promote,
  releaseToEdge,
} from "../../deployer/test/edge.ts";
import { client, db, staff } from "../../deployer/test/hosting.ts";
import { placedRelease } from "../../deployer/test/placed.ts";
import { racingDb } from "../../deployer/test/racing-db.ts";
import { useStoreSecrets } from "../../deployer/test/secrets-store.ts";
import { switchAlertChannelFn } from "../src/admin/deployer-acts.ts";
import { mockCloudflare } from "./cloudflare.ts";
import { callServerFn } from "./pages.ts";

// A change to what Stable's organizations run, made by one staff member
// after the confirmation dialog (apps/deployer/src/rollout/change-preview.ts,
// apps/deployer/src/rollout/channels.ts). How it can go wrong, each tried below:
// - the dialog saying something other than what happens: the wrong
//   release, a pin it ignores, changes in the wrong direction, a warning
//   missing (a release that never reached Beta, reached it lately, or
//   goes back);
// - two staff moving Stable at once and both moves landing, or a move
//   made from a release Stable left since the dialog opened;
// - a change to Stable made quietly: without its audit event naming who,
//   from and to, or without its alert, or the alert recorded apart from
//   the change and lost; an alert for Edge or Beta, which nobody wants;
// - a pin or a channel write that read the organization on Beta landing
//   after it moved onto Stable, unalerted.

const token = "test-deployer-token-stable-changes-8d2f";
mockCloudflare(token);
mockAccess();

/**
 * A new release, built after `after` (its list of changes reaching back
 * to it), taken to Edge and Beta as staff do.
 */
const onBeta = async (notes: string, after?: string): Promise<string> => {
  const before =
    after === undefined
      ? undefined
      : await db
          .select({ commitSha: releases.commitSha })
          .from(releases)
          .where(eq(releases.id, after))
          .get();
  const release = await placedRelease(
    notes,
    before === undefined
      ? {}
      : { earlier: [{ commit: before.commitSha, subject: "an earlier merge" }] }
  );
  await releaseToEdge(env, [release]);
  await promote(env, staff, { channel: "beta", releaseId: release });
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

/** Client `clientId`'s channel and pin. */
const organization = async (clientId: string) =>
  await db
    .select({ channel: clients.channel, pinned: clients.pinnedReleaseId })
    .from(clients)
    .where(eq(clients.id, clientId))
    .get();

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

const changeSchema = z.object({
  change: z.record(z.string(), z.unknown()),
  by: z.string(),
});

/** The alerts of changes to Stable, oldest first: what changed, and by whom. */
const stableAlerts = async () => {
  const rows = await db
    .select({ event: alerts.event, pending: alerts.pending })
    .from(alerts)
    .where(sql`json_extract(${alerts.event}, '$.kind') = 'stable_change'`)
    .orderBy(asc(alerts.changedAt), asc(sql`rowid`));
  return rows.map(({ event, pending }) => ({
    ...changeSchema.parse(JSON.parse(event)),
    pending,
  }));
};

const detailSchema = z.record(z.string(), z.unknown());

/** The audit events of `actions`, oldest first: who did what, and its detail. */
const eventsOf = async (...actions: string[]) => {
  const rows = await db
    .select({
      actor: auditEvents.actor,
      action: auditEvents.action,
      target: auditEvents.target,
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

/** The admin's database, with client `clientId` moved onto Stable just before the first write lands. */
const ontoStable = (clientId: string): D1Database => {
  let raced = false;
  return racingDb(async (target) => {
    if (!raced) {
      raced = true;
      await target
        .prepare("UPDATE clients SET channel = 'stable' WHERE id = ?")
        .bind(clientId)
        .run();
    }
  });
};

/** Moves Stable to `releaseId` from the release it's on now, as the dialog does. */
const moveStable = async (releaseId: string, as = staff) => {
  const pointing = await channelReleases(db);
  await promoteRelease(env, as, {
    channel: "stable",
    releaseId,
    fromReleaseId: pointing.stable,
  });
};

/** Alert mail as a deploy binds it, keeping each message it was given. */
const mailbox = () => {
  const sent: EmailMessageBuilder[] = [];
  const binding: SendEmail = {
    send: async (message: EmailMessage | EmailMessageBuilder) => {
      await Promise.resolve();
      if ("subject" in message) {
        sent.push(message);
      }
      return { messageId: `message-${sent.length}` };
    },
  };
  return {
    sent,
    env: {
      ...env,
      ALERTS_MAIL: binding,
      ALERTS_MAIL_FROM: "alerts@mail.grasp.test",
      ALERTS_MAIL_TO: "alerts@grasp.test",
    },
  };
};

describe("changes to Stable, by one staff member", () => {
  useStoreSecrets({ deployer: token });
  beforeEach(async () => {
    await db.delete(rollouts);
    await db.delete(channels);
    await db.delete(auditEvents);
    await db.delete(alerts);
    await db.delete(alertChannels);
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(eq(clients.status, "active"));
  });

  it("says before a move of Stable whom it reaches, what it adds to what Stable runs, and that the release reached Beta only just", async () => {
    const first = await onBeta("feat(chat): answers cite their documents");
    await moveStable(first);
    const next = await onBeta("feat(workflows): run on a schedule", first);
    await organizationOn("stable");
    await organizationOn("stable");
    const now = new Date(Date.now() + 5 * 60_000);

    const preview = await previewChange(
      db,
      env.RELEASES,
      { action: "channel.promote", channel: "stable", releaseId: next },
      now
    );

    expect({
      reach: preview.reach,
      from: preview.fromReleaseId,
      direction: preview.changes?.direction,
      titles: preview.changes?.commits.map(({ subject }) => subject),
      cautions: preview.cautions.map(({ kind }) => kind),
    }).toStrictEqual({
      reach: 2,
      from: first,
      direction: "adds",
      titles: ["feat(workflows): run on a schedule"],
      cautions: ["fresh_on_beta"],
    });
  });

  it("warns before pinning an organization on Stable to a release that never reached Beta, or back to an older one, and says a pinned one moved onto Stable stays on its pin", async () => {
    const apart = await onBeta("feat(chat): built apart, listed by nothing");
    const older = await onBeta("feat(chat): older");
    const runs = await onBeta("feat(chat): what Stable runs", older);
    await moveStable(runs);
    const edgeOnly = await placedRelease("feat(core): only on Edge");
    await releaseToEdge(env, [edgeOnly]);
    const onStable = await organizationOn("stable");
    const pinnedOnBeta = await organizationOn("beta");
    await pin(env, staff, { clientId: pinnedOnBeta, releaseId: older });

    const [toEdgeOnly, onto] = await Promise.all([
      previewChange(db, env.RELEASES, {
        action: "client.pin",
        clientId: onStable,
        releaseId: edgeOnly,
      }),
      previewChange(db, env.RELEASES, {
        action: "client.channel",
        clientId: pinnedOnBeta,
        channel: "stable",
      }),
    ]);
    const back = await previewChange(db, env.RELEASES, {
      action: "channel.promote",
      channel: "stable",
      releaseId: older,
    });
    // Older by its id, though the two lists don't link.
    const unlinked = await previewChange(db, env.RELEASES, {
      action: "channel.promote",
      channel: "stable",
      releaseId: apart,
    });

    expect({
      edgeOnly: toEdgeOnly.cautions.map(({ kind }) => kind),
      onto: { releaseId: onto.releaseId, pinned: onto.pinnedReleaseId },
      back: {
        direction: back.changes?.direction,
        cautions: back.cautions.map(({ kind }) => kind),
      },
      unlinked: {
        direction: unlinked.changes?.direction,
        cautions: unlinked.cautions.map(({ kind }) => kind),
      },
    }).toStrictEqual({
      edgeOnly: ["not_on_beta"],
      onto: { releaseId: older, pinned: older },
      // `older` is new to Stable: it reached Beta only just, too.
      back: { direction: "removes", cautions: ["goes_back", "fresh_on_beta"] },
      unlinked: {
        direction: "unknown",
        cautions: ["goes_back", "fresh_on_beta"],
      },
    });
  });

  it("moves Stable once when two staff move it at once from what they saw, and refuses a move from a release Stable left since", async () => {
    const first = await onBeta("feat(chat): first");
    await moveStable(first);
    const second = await onBeta("feat(chat): second");
    const third = await onBeta("feat(chat): third");
    const other = { email: "other@grasp.test" };

    const refusals = await Promise.all([
      refusalOf(
        promoteRelease(env, staff, {
          channel: "stable",
          releaseId: second,
          fromReleaseId: first,
        })
      ),
      refusalOf(
        promoteRelease(env, other, {
          channel: "stable",
          releaseId: third,
          fromReleaseId: first,
        })
      ),
    ]);
    const stale = await refusalOf(
      promoteRelease(env, staff, {
        channel: "stable",
        releaseId: third,
        fromReleaseId: first,
      })
    );
    const moves = await eventsOf("channel.promote");

    expect({
      refusals: refusals.toSorted((a, b) => String(a).localeCompare(String(b))),
      stale,
      stableMoves: moves.filter(({ detail }) => detail.channel === "stable")
        .length,
    }).toStrictEqual({
      refusals: ["channel_changed", null],
      stale: "channel_changed",
      // The first move to `first`, then one of the two.
      stableMoves: 2,
    });
  });

  it("audits and alerts every move of Stable, pin of an organization on it, and move onto or off it, naming who, from and to; nothing alerts for Edge or Beta", async () => {
    await callServerFn(
      switchAlertChannelFn,
      { channel: "mail", on: true },
      staff
    );
    const first = await onBeta("feat(chat): first");
    await moveStable(first);
    const pinTo = await onBeta("fix(web): pinned to");
    const onStable = await organizationOn("stable");
    const onBetaOrg = await organizationOn("beta");

    await pin(env, staff, { clientId: onStable, releaseId: pinTo });
    await pin(env, staff, { clientId: onStable, releaseId: null });
    await moveTo(env, staff, {
      clientId: onBetaOrg,
      channel: "stable",
    });
    await moveTo(env, staff, {
      clientId: onStable,
      channel: "beta",
    });
    // Beta's and Edge's changes are audited, never alerted.
    await pin(env, staff, { clientId: onStable, releaseId: pinTo });
    await moveTo(env, staff, {
      clientId: onStable,
      channel: "edge",
    });
    const audited = await eventsOf(
      "client.pin",
      "client.unpin",
      "client.channel"
    );
    const alerted = await stableAlerts();

    expect({
      alerted: alerted.map(({ change, by, pending }) => ({
        ...change,
        by,
        pending,
      })),
      audited: audited.map(({ actor, action, target, detail }) => ({
        actor,
        action,
        target,
        detail,
      })),
    }).toStrictEqual({
      alerted: [
        {
          action: "channel.promote",
          fromReleaseId: null,
          releaseId: first,
          by: staff.email,
          pending: '["mail","discord"]',
        },
        {
          action: "client.pin",
          clientId: onStable,
          fromReleaseId: null,
          releaseId: pinTo,
          by: staff.email,
          pending: '["mail","discord"]',
        },
        {
          action: "client.pin",
          clientId: onStable,
          fromReleaseId: pinTo,
          releaseId: null,
          by: staff.email,
          pending: '["mail","discord"]',
        },
        {
          action: "client.channel",
          clientId: onBetaOrg,
          channel: "beta",
          toChannel: "stable",
          by: staff.email,
          pending: '["mail","discord"]',
        },
        {
          action: "client.channel",
          clientId: onStable,
          channel: "stable",
          toChannel: "beta",
          by: staff.email,
          pending: '["mail","discord"]',
        },
      ],
      audited: [
        {
          actor: staff.email,
          action: "client.pin",
          target: pinTo,
          detail: {},
        },
        {
          actor: staff.email,
          action: "client.unpin",
          target: null,
          detail: { from: pinTo },
        },
        {
          actor: staff.email,
          action: "client.channel",
          target: null,
          detail: { channel: "stable", from: "beta" },
        },
        {
          actor: staff.email,
          action: "client.channel",
          target: null,
          detail: { channel: "beta", from: "stable" },
        },
        {
          actor: staff.email,
          action: "client.pin",
          target: pinTo,
          detail: {},
        },
        {
          actor: staff.email,
          action: "client.channel",
          target: null,
          detail: { channel: "edge", from: "beta" },
        },
      ],
    });
  });

  it("tells a move of Stable by mail in plain words: who moved it, from and to, and what to do if nobody meant it", async () => {
    const mail = mailbox();
    await callServerFn(
      switchAlertChannelFn,
      { channel: "mail", on: true },
      staff
    );
    const first = await onBeta("feat(chat): first");
    await moveStable(first);
    const next = await onBeta("feat(chat): next");
    await db.delete(alerts);
    await moveStable(next);
    const [row] = await db.select({ at: alerts.changedAt }).from(alerts);
    const time = `${row?.at.toISOString().slice(11, 16) ?? ""} UTC`;

    vi.spyOn(console, "warn").mockImplementation(() => {
      // A channel that isn't set up is logged; the test reads the mail.
    });
    await deliverAlerts(mail.env);

    expect(
      mail.sent.map(({ subject, text }) => ({ subject, text }))
    ).toStrictEqual([
      {
        subject: `Stable changed: ${next}`,
        text: `${staff.email} moved Stable from ${first} to ${next} at ${time}. Its organizations take it a few at a time.\n\nNobody needs to do anything if this was planned. If nobody at Grasp meant to, change it back (Stable on the Platform page, an organization on its Setup page) and check who can sign in to the admin.\n\nStage: production`,
      },
    ]);
  });

  it("lands no pin or channel write made from a page that showed the organization on Beta once it moved onto Stable, refusing it to be looked at again", async () => {
    const release = await onBeta("feat(chat): pinned to");
    const pinned = await organizationOn("beta");
    const moved = await organizationOn("beta");
    const shown = { fromChannel: "beta" as const, fromPinnedReleaseId: null };

    const refusals = [
      await refusalOf(
        pinClient({ ...env, DB: ontoStable(pinned) }, staff, {
          clientId: pinned,
          releaseId: release,
          ...shown,
        })
      ),
      await refusalOf(
        setClientChannel({ ...env, DB: ontoStable(moved) }, staff, {
          clientId: moved,
          channel: "edge",
          ...shown,
        })
      ),
    ];
    const alerted = await stableAlerts();

    expect({
      refusals,
      pinned: await organization(pinned),
      moved: await organization(moved),
      alerted,
    }).toStrictEqual({
      refusals: ["client_changed", "client_changed"],
      pinned: { channel: "stable", pinned: null },
      moved: { channel: "stable", pinned: null },
      alerted: [],
    });
  });

  it("makes a confirmed pin or move only to the organization the dialog showed: refused once it was unpinned, or pinned to another release, in between", async () => {
    const first = await onBeta("feat(chat): first");
    const second = await onBeta("feat(chat): second", first);
    await moveStable(first);
    const unpinned = await organizationOn("stable");
    const repinned = await organizationOn("stable");
    await pin(env, staff, { clientId: unpinned, releaseId: first });
    await pin(env, staff, { clientId: repinned, releaseId: first });
    // Each dialog showed it pinned to `first`; then someone changed it.
    await pin(env, staff, { clientId: unpinned, releaseId: null });
    await pin(env, staff, { clientId: repinned, releaseId: second });
    const shown = {
      fromChannel: "stable" as const,
      fromPinnedReleaseId: first,
    };

    const refusals = [
      await refusalOf(
        pinClient(env, staff, {
          clientId: unpinned,
          releaseId: second,
          ...shown,
        })
      ),
      await refusalOf(
        setClientChannel(env, staff, {
          clientId: repinned,
          channel: "beta",
          ...shown,
        })
      ),
    ];

    expect({
      refusals,
      unpinned: await organization(unpinned),
      repinned: await organization(repinned),
    }).toStrictEqual({
      refusals: ["client_changed", "client_changed"],
      unpinned: { channel: "stable", pinned: null },
      repinned: { channel: "stable", pinned: second },
    });
  });

  it("alerts letting an organization on Stable take a release outside its maintenance window, as a change to Stable", async () => {
    const release = await onBeta("fix(core): urgent");
    await moveStable(release);
    const windowed = await organizationOn("stable");
    await setMaintenanceWindow(env, staff, {
      clientId: windowed,
      window: {
        days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
        from: "18:00",
        to: "19:00",
        timeZone: "UTC",
      },
    });

    await deployOutsideWindow(
      env,
      staff,
      { clientId: windowed, releaseId: release },
      // After every change the test makes on the real clock: the alerts
      // are read oldest first, and this one must be the newest.
      new Date(Date.UTC(2099, 0, 5, 12, 0))
    );
    const alerted = await stableAlerts();

    expect(
      alerted.map(({ change, by }) => ({ ...change, by })).at(-1)
    ).toStrictEqual({
      action: "client.outside_window",
      clientId: windowed,
      releaseId: release,
      redeploy: false,
      by: staff.email,
    });
  });

  it("makes a confirmed pin only while the organization still runs the release its dialog compared the change with", async () => {
    const first = await onBeta("feat(chat): first");
    const second = await onBeta("feat(chat): second", first);
    await moveStable(second);
    const deployed = await organizationOn("stable");
    const runs = async (releaseId: string) => {
      await db
        .insert(clientWorkers)
        .values(
          (["core", "connect"] as const).map((worker) => ({
            clientId: deployed,
            worker,
            scriptName: `${deployed}-${worker}`,
            releaseId,
          }))
        )
        .onConflictDoUpdate({
          target: [clientWorkers.clientId, clientWorkers.worker],
          set: { releaseId },
        });
    };
    await runs(first);
    const preview = await previewChange(db, env.RELEASES, {
      action: "client.pin",
      clientId: deployed,
      releaseId: first,
    });
    // Its deploy of `second` lands while the dialog is open.
    await runs(second);

    const refused = await refusalOf(
      pinClient(env, staff, {
        clientId: deployed,
        releaseId: first,
        fromChannel: "stable",
        fromPinnedReleaseId: null,
        fromRunningReleaseId: preview.fromReleaseId,
      })
    );

    expect({
      shown: preview.fromReleaseId,
      refused,
      pinned: await organization(deployed),
    }).toStrictEqual({
      shown: first,
      refused: "client_changed",
      pinned: { channel: "stable", pinned: null },
    });
  });

  it("raises no alert when an organization on Beta takes a release outside its window", async () => {
    const release = await onBeta("fix(core): urgent on Beta");
    const windowed = await organizationOn("beta");
    await setMaintenanceWindow(env, staff, {
      clientId: windowed,
      window: {
        days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
        from: "18:00",
        to: "19:00",
        timeZone: "UTC",
      },
    });

    await deployOutsideWindow(
      env,
      staff,
      { clientId: windowed, releaseId: release },
      // After every change the test makes on the real clock: the alerts
      // are read oldest first, and this one must be the newest.
      new Date(Date.UTC(2099, 0, 5, 12, 0))
    );
    const audited = await eventsOf("client.outside_window");

    expect({
      audited: audited.length,
      alerted: await stableAlerts(),
    }).toStrictEqual({ audited: 1, alerted: [] });
  });
});
