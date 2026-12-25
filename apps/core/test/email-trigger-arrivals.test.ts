import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { revokePermission } from "../src/permissions.ts";
import { triggerArrivals } from "../src/trigger-resources.ts";
import { sweepConnectorTriggerHolds } from "../src/workflows/connector-triggers.ts";
import { emailKeyPrefix } from "../src/workflows/email-addresses.ts";
import { deliver, emailTriggerFor, invoiceMail } from "./email-triggers.ts";
import { mockIdp } from "./idp.ts";
import { testInbox } from "./sign-in-config.ts";
import { auditedDuring, outcome, signedInApi, unique } from "./sign-in.ts";

// What became of an email trigger's latest messages
// (trigger-resources.ts `triggerArrivals`), from the ways it can fail:
// read by someone who doesn't build the workflow, an owner who no longer
// does included; telling who wrote, what they wrote or which run it
// started; another trigger's messages; one message shown twice; and a
// refusal told for another reason than its own.

const idp = mockIdp();

const dayMs = 24 * 60 * 60 * 1000;

/** A row of trigger `id`'s that holds or settled a message, `ago` ms back. */
const held = async (
  id: string,
  ago: number,
  settled: "dropped" | "refused" | null,
  heldFor: string | null = null
) => {
  const at = Date.now() - ago;
  await env.DB.prepare(
    "INSERT INTO connector_trigger_holds (trigger_id, event_key, held_since, held_for, settled, settled_at) VALUES (?, ?, ?, ?, ?, ?)"
  )
    .bind(id, unique(), at, heldFor, settled, settled === null ? null : at)
    .run();
};

describe("an email trigger's latest messages", () => {
  it("say what became of each and why it was refused, once, and nothing of the message", async () => {
    const owner = await signedInApi(idp, "builder");
    const { triggers, pause, resume } = {
      triggers: owner.api.workflowResources.triggers,
      pause: async (id: string) => await owner.api.workflowResources.pause(id),
      resume: async (id: string) =>
        await owner.api.workflowResources.resume(id),
    };
    const { admin, trigger, workflow, start, address } =
      await emailTriggerFor(owner);
    const other = await emailTriggerFor(owner);
    const latest = async () => {
      const [first] = await triggers.arrivals(trigger.id);
      return first && { outcome: first.outcome, reason: first.reason };
    };
    const send = async (headers: string[] = [], from?: string) => {
      const raw = invoiceMail({
        messageId: `${unique()}@acme.test`,
        headers,
        ...(from === undefined ? {} : { from }),
      });
      await deliver(address, raw);
      // The same message again adds nothing.
      await deliver(address, raw);
      return await latest();
    };

    const seen = {
      started: await send(),
      automatic: await send(["Auto-Submitted: auto-generated"]),
      ownInbox: await send([], `Grasp <${testInbox}>`),
    };
    await pause(workflow);
    const paused = await send();
    await resume(workflow);
    await triggers.update(trigger.id, {
      input: {
        fields: {
          subject: "/nothing",
          from: "/from/address",
          stored: "/stored",
          attachments: "/attachments",
        },
        defaults: {},
      },
    });
    const input = await send();
    await revokePermission(env, admin, start);
    const notAllowed = await send();
    const listed = await triggers.arrivals(trigger.id);

    expect({
      seen: { ...seen, paused, input, notAllowed },
      count: listed.length,
      keys: [
        ...new Set(listed.flatMap((each) => Object.keys(each))),
      ].toSorted(),
      ordered: listed.every(
        ({ at }, index) => at <= (listed[index - 1]?.at ?? at)
      ),
      others: await triggers.arrivals(other.trigger.id),
    }).toStrictEqual({
      seen: {
        started: { outcome: "started", reason: null },
        automatic: { outcome: "refused", reason: "automatic" },
        ownInbox: { outcome: "refused", reason: "own_inbox" },
        paused: { outcome: "refused", reason: "paused" },
        input: { outcome: "refused", reason: "input" },
        notAllowed: { outcome: "refused", reason: "not_allowed" },
      },
      count: 6,
      keys: ["at", "outcome", "reason"],
      ordered: true,
      others: [],
    });
  });

  it("say a message held for a day was dropped, its sender having stopped, and leave a started one as it is", async () => {
    const owner = await signedInApi(idp, "builder");
    const { trigger, address } = await emailTriggerFor(owner);
    await deliver(address, invoiceMail({ messageId: `${unique()}@acme.test` }));
    await held(trigger.id, 25 * 60 * 60 * 1000, null, "workflow.run_limit");
    await held(trigger.id, 60 * 60 * 1000, null);
    // A hold of the message that started, left behind by a race.
    await env.DB.prepare(
      `INSERT INTO connector_trigger_holds (trigger_id, event_key, held_since)
       SELECT invoker_id, replace(idempotency_key, ?, ''), ? FROM workflow_start_receipts
       WHERE invoker_type = 'trigger' AND invoker_id = ?`
    )
      .bind(emailKeyPrefix(trigger.id), Date.now() - 2 * dayMs, trigger.id)
      .run();
    const audited = await auditedDuring(async () => {
      await sweepConnectorTriggerHolds(env, new Date());
      await sweepConnectorTriggerHolds(env, new Date());
    });
    const arrivals = await owner.api.workflowResources.triggers.arrivals(
      trigger.id
    );

    expect({
      arrivals: arrivals.map(({ outcome: became, reason }) => [became, reason]),
      audited: audited
        .filter(({ target }) => target?.id === trigger.id)
        .map(({ action, detail }) => [action, detail?.reason]),
    }).toStrictEqual({
      arrivals: [
        ["started", null],
        ["waiting", null],
        ["dropped", "cannot_start"],
      ],
      audited: [["workflow.email.dropped", "workflow.run_limit"]],
    });
  });

  it("tell those waiting, dropped and refused before reasons were kept apart, the newest ten of seven days", async () => {
    const owner = await signedInApi(idp, "builder");
    const { trigger } = await emailTriggerFor(owner);
    const { triggers } = owner.api.workflowResources;
    await held(trigger.id, 8 * dayMs, "refused");
    await held(trigger.id, 3000, null);
    await held(trigger.id, 2 * dayMs, "dropped");
    await held(trigger.id, 3 * dayMs, "refused");
    await held(trigger.id, 4 * dayMs, null, "workflow.run_limit");
    await held(trigger.id, 5 * dayMs, "dropped", "workflow.run_limit");
    // Held a while, then refused for good: why it was refused.
    await held(trigger.id, 6 * dayMs, "refused", "workflow.run_limit");
    const few = await triggers.arrivals(trigger.id);
    for (let more = 0; more < 10; more += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a row at a time
      await held(trigger.id, 10_000 + more, null);
    }
    const many = await triggers.arrivals(trigger.id);

    expect({
      few: few.map((each) => [each.outcome, each.reason]),
      many: many.map((each) => each.outcome),
      newestFirst: many[0]?.at === few[0]?.at,
    }).toStrictEqual({
      few: [
        ["waiting", null],
        ["dropped", null],
        ["refused", null],
        ["waiting", "cannot_start"],
        ["dropped", "cannot_start"],
        ["refused", null],
      ],
      many: Array.from({ length: 10 }, () => "waiting"),
      newestFirst: true,
    });
  });

  it("are read by those who build the workflow now alone, and only of an email trigger", async () => {
    const [owner, coBuilder, user, outsider] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "builder"),
      signedInApi(idp, "user"),
      signedInApi(idp, "builder"),
    ]);
    const { admin, workflow } = await emailTriggerFor(owner);
    const { members, triggers } = owner.api.workflowResources;
    const share = async (id: string, role: "builder" | "user") => {
      await members.add(workflow, { type: "person", id, role });
    };
    await share(coBuilder.userId, "builder");
    await share(user.userId, "user");
    // The co-builder's own trigger, which they still see once removed.
    const input = { fields: { subject: "/subject" }, defaults: {} };
    const theirs = await coBuilder.api.workflowResources.triggers.create({
      kind: "email",
      workflowId: workflow,
      config: { input },
    });
    const scheduled = await triggers.create({
      kind: "schedule",
      workflowId: workflow,
      config: {
        schedule: { cron: "0 9 * * *", timeZone: "UTC" },
        input: { subject: "a", from: "b", stored: null, attachments: [] },
        missedOccurrences: "coalesce",
      },
    });
    const readBy = async ({ api }: typeof owner) =>
      await outcome(api.workflowResources.triggers.arrivals(theirs.id));

    const before = {
      itsOwner: await readBy(coBuilder),
      builder: await readBy(owner),
      admin: await outcome(triggerArrivals(env, admin, theirs.id)),
      user: await readBy(user),
      outsider: await readBy(outsider),
      schedule: await outcome(triggers.arrivals(scheduled.id)),
    };
    await members.remove(workflow, { type: "person", id: coBuilder.userId });
    const stillListed =
      await coBuilder.api.workflowResources.triggers.list(workflow);

    expect({
      before,
      stillListed: stillListed.map(({ id }) => id),
      onceRemoved: await readBy(coBuilder),
    }).toStrictEqual({
      before: {
        itsOwner: "ok",
        builder: "ok",
        admin: "ok",
        user: "workflow.trigger_unavailable",
        outsider: "workflow.trigger_unavailable",
        schedule: "workflow.resource_invalid",
      },
      stillListed: [theirs.id],
      onceRemoved: "workflow.trigger_unavailable",
    });
  });
});
