import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { drainAuditOutboxes } from "../src/clock/audit-drains.ts";
import { personOf } from "../src/connections/person.ts";
import { classesOn } from "../src/connections/tool-classes.ts";
import {
  listenersOf,
  pumpConnectorEvents,
} from "../src/workflows/connector-events.ts";
import {
  maxHeldMs,
  sweepConnectorTriggerHolds,
} from "../src/workflows/connector-triggers.ts";
import { allEvents } from "./audit-events.ts";
import { chooseAudience } from "./brain-audiences.ts";
import {
  atHourlyLimit,
  delivered,
  minute,
  ownOutbox,
} from "./connector-outbox.ts";
import { mockIdp } from "./idp.ts";
import {
  endedRun,
  jsonWorkflowAppsOf,
  objectSchema,
  publishedWorkflow,
} from "./json-workflow-apps.ts";
import type { Person } from "./json-workflow-apps.ts";
import { runMinuteTasks } from "./maintenance.ts";
import { sampleDealsControlUrl } from "./sample-deals-fake.ts";
import { outcome, unique } from "./sign-in.ts";
import { connectDb, testBinding } from "./test-env.ts";
import { mailContract } from "./workflow-calls.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";

// Workflows' connector triggers on the events a release's connector
// declares (connect's events/declared-events.ts), end to end: core's clock
// tells the real connect where to listen, connect polls connect's sample CRM
// (its test/fixtures/sample-deals) in its own isolate, against the CRM's
// fake API (test/sample-deals-fake.ts), and core delivers what it read.
// The ways it can go wrong, which these start from: a trigger naming an
// event its connection doesn't report, or another connector's; one
// asking for a broader grant than its event's read action; one hearing
// an event it holds no grant to hear; and a grant withdrawn between
// connect's read and core's delivery.

const idp = mockIdp();
const { signedIn } = jsonWorkflowAppsOf(idp);

const dealWon = "sample-deals/deal.won";
const pipelineDealWon = "sample-deals/pipeline.deal.won";

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** The CRM's deals for `key`, at its API, from now on. */
const setDeals = async (
  key: string,
  deals: Record<string, unknown>[]
): Promise<void> => {
  const providers = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(providers)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  await providers.fetch(sampleDealsControlUrl, {
    method: "POST",
    body: JSON.stringify({ key, deals }),
  });
};

/** Deal `id`, won at a fixed time, in pipeline 7. */
const won = (id: number) => ({
  id,
  title: `Deal ${id}`,
  status: "won",
  pipeline_id: 7,
  update_time: "2026-12-02T09:00:00Z",
  won_time: "2026-12-02T09:00:00Z",
});

/** A minute passes for connect's sources: each is due for a read. */
const aMinuteLater = async (): Promise<void> => {
  await connectDb().prepare("UPDATE event_sources SET poll_at = 0").run();
};

const dealFields = { deal: { kind: "string" }, wonAt: { kind: "string" } };

/** The workflow a won deal starts: it hands back what it started with. */
const closingDefinition = {
  $schema: workflowSchemaUrl,
  args: objectSchema(dealFields),
  returns: objectSchema(dealFields),
  result: {
    deal: { $expr: "args.deal" },
    wonAt: { $expr: "args.wonAt" },
  },
  steps: [idleStep],
};
const closing = JSON.stringify(closingDefinition);

const mapping = {
  fields: { deal: "/payload/title", wonAt: "/payload/wonAt" },
  defaults: {},
};

/** An admin's shared connection to the CRM, with a key of its own. */
const crm = async () => {
  const admin = await signedIn("admin");
  const key = `key-${unique()}`;
  // Core has no route yet that connects an app signing in with an API
  // key: the admin's connection is made at connect, as core would ask it.
  const { connectionId } = await env.CONNECT.connectWithKey({
    classes: await classesOn(env),
    person: await personOf(env, await admin.api.whoami()),
    provider: "sample-deals",
    scope: "shared",
    key,
  });
  await chooseAudience(admin.api, connectionId, { kind: "everyone" });
  return { admin, key, connectionId };
};

type Crm = Awaited<ReturnType<typeof crm>>;

/** What `admin` is asked for by the trigger `triggerId`, as their pending list shows it. */
const askedFor = async (admin: Person, triggerId: string) => {
  const { items } = await admin.api.waiting.list();
  return items.flatMap((item) =>
    item.kind === "permissionRequest" &&
    item.request.subject.type === "trigger" &&
    item.request.subject.triggerId === triggerId
      ? [item.request]
      : []
  );
};

/**
 * A connector trigger of `builder`'s on `event` at the CRM, starting
 * their closing workflow, and everything it asked for granted by the
 * CRM's admin: but for its request to hear the CRM, left waiting, when
 * `hears` is false.
 */
const granted = async (
  { admin, connectionId }: Crm,
  builder: Person,
  {
    event = dealWon,
    resource,
    hears = true,
  }: { event?: string; resource?: string; hears?: boolean } = {}
) => {
  const workflow = await publishedWorkflow(builder, () => closing);
  const trigger = await builder.api.workflowResources.triggers.create({
    kind: "connector",
    workflowId: workflow.id,
    config: {
      connection: {
        connectionId,
        ...(resource === undefined ? {} : { resource }),
      },
      event,
      input: mapping,
    },
  });
  const asked = await askedFor(admin, trigger.id);
  const hear = asked.find(({ binding }) => binding === "EVENTS");
  if (hear === undefined) {
    throw new Error("Expected the trigger to ask to hear its connection");
  }
  for (const request of asked) {
    if (hears || request !== hear) {
      // oxlint-disable-next-line no-await-in-loop -- one decision after another
      await admin.api.waiting.settle({
        kind: "permissionRequest",
        id: request.id,
        verdict: "grant",
        reviewed: { version: null },
      });
    }
  }
  return { workflow: workflow.id, trigger: trigger.id, asked, hear: hear.id };
};

/** What of `asked` is a trigger's request to hear its connection. */
const hearsIn = (asked: Awaited<ReturnType<typeof granted>>["asked"]) =>
  asked
    .filter(({ binding }) => binding === "EVENTS")
    .map(({ object, actions }) => ({ object, actions }));

/** The runs workflow `workflow` ended, each with what it handed back. */
const endedRuns = async (builder: Person, workflow: string) => {
  const runs = await builder.api.workflowResources.runs(workflow);
  const ended = await Promise.all(
    runs.map(async ({ id }) => await endedRun(builder, workflow, id))
  );
  return ended.map(({ status, result }) => ({ status, result }));
};

const outboxedSchema = z.array(z.object({ id: z.string(), event: z.string() }));

/** What connect read for `connectionId` and keeps for core to take. */
const outboxed = async (connectionId: string) => {
  const { results } = await connectDb()
    .prepare("SELECT id, event FROM connector_events WHERE connection_id = ?")
    .bind(connectionId)
    .all();
  return outboxedSchema
    .parse(results)
    .map(({ id, event }) => ({ id, event: z.json().parse(JSON.parse(event)) }));
};

/**
 * Connect reads what is due, as the clock's first step has it, the CRM's
 * events of it outboxed for core: no delivery yet.
 */
const readByConnect = async (connectionId: string) => {
  await env.CONNECT.syncEventSources({
    listeners: await listenersOf(env),
    classesOn: await classesOn(env),
  });
  return await outboxed(connectionId);
};

/** Whether each notice of deals connect left out that `person` has is read, latest first. */
const leftOutToldTo = async (person: Person) => {
  const { notifications } = await person.api.notifications.list();
  return notifications.flatMap((notice) =>
    notice.type === "events_dropped" ? [notice.read] : []
  );
};

/** `person` reads every notice they have. */
const readAll = async (person: Person) => {
  const { notifications } = await person.api.notifications.list();
  await person.api.notifications.markRead(
    notifications.map(({ id }) => id),
    new Date().toISOString()
  );
};

ownOutbox();

describe("connector triggers on a connector's declared events", () => {
  it("start one run with the mapped input for a deal won, however often its event is delivered", async () => {
    const at = await crm();
    const builder = await signedIn("builder");
    const { workflow } = await granted(at, builder);
    // Connect listens, from now: the deal won before is never an event.
    await setDeals(at.key, [won(1)]);
    await runMinuteTasks();
    await setDeals(at.key, [won(1), won(2)]);
    await aMinuteLater();
    const [read] = await readByConnect(at.connectionId);
    // A minute on, the clock delivers what connect read.
    await runMinuteTasks();
    const once = await endedRuns(builder, workflow);
    // Connect reads it again, and the next minute delivers it again.
    const again = read === undefined ? undefined : await delivered(read.event);

    expect({
      read: read?.event,
      once,
      again,
      runs: await endedRuns(builder, workflow),
    }).toStrictEqual({
      read: {
        id: `2@${encodeURIComponent("2026-12-02T09:00:00Z")}`,
        connection: at.connectionId,
        owner: null,
        action: "deals.list",
        type: dealWon,
        payload: { id: 2, title: "Deal 2", wonAt: "2026-12-02T09:00:00Z" },
      },
      once: [
        {
          status: "completed",
          result: { deal: "Deal 2", wonAt: "2026-12-02T09:00:00Z" },
        },
      ],
      again: "done",
      runs: once,
    });
  });

  it("audit a held deal once even when a publish awaiting review stops its last source", async () => {
    const at = await crm();
    const builder = await signedIn("builder");
    const { workflow, trigger } = await granted(at, builder);
    await atHourlyLimit(trigger);
    await setDeals(at.key, []);
    await pumpConnectorEvents(env);
    await setDeals(at.key, [won(2)]);
    await aMinuteLater();
    await pumpConnectorEvents(env);
    const queued = await outboxed(at.connectionId);

    const contract = await mailContract(await at.admin.api.whoami());
    await publishDefinition(
      env,
      builder.acting,
      workflow,
      JSON.stringify({
        ...closingDefinition,
        bindings: { connectors: { mail: { contract } } },
        steps: [
          {
            id: "send",
            type: "call",
            connection: "mail",
            action: "mail.send",
            args: { to: "Ada", subject: { $expr: "args.deal" } },
          },
        ],
      })
    );
    // No listener remains. Connect erases the source and its queued
    // events before core can take the held deal again.
    await setDeals(at.key, [won(2), won(3)]);
    await aMinuteLater();
    await pumpConnectorEvents(env);
    const expired = new Date(Date.now() + maxHeldMs);
    await sweepConnectorTriggerHolds(env, expired);
    await sweepConnectorTriggerHolds(env, expired);
    const events = await allEvents();

    expect({
      queued: queued.length,
      remaining: await outboxed(at.connectionId),
      runs: await endedRuns(builder, workflow),
      stopped: events
        .filter(
          ({ action, target }) =>
            action === "connection.events.stopped" &&
            target?.id === at.connectionId
        )
        .map(({ detail }) => detail.dropped),
      dropped: events
        .filter(
          ({ action, target }) =>
            action === "workflow.event.dropped" && target?.id === trigger
        )
        .map(({ detail }) => [detail.event, detail.reason]),
    }).toStrictEqual({
      queued: 1,
      remaining: [],
      runs: [],
      stopped: [1],
      dropped: [[dealWon, "hourly_limit"]],
    });
  });

  it("are offered and made only for the events their connection reports, on a part of it exactly where the event takes one, ask for its read action alone, and no longer hear once their event takes a part otherwise", async () => {
    const at = await crm();
    const builder = await signedIn("builder");
    const workflow = await publishedWorkflow(builder, () => closing);
    const mail = `connection-${unique()}`;
    const now = Date.now();
    await connectDb()
      .prepare(
        "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_name, account_email, created_at, updated_at) VALUES (?, 'microsoft', 'shared', NULL, 'active', 'native', 'microsoft-365', 'Mail', 'mail@acme.test', ?, ?)"
      )
      .bind(mail, now, now)
      .run();
    const create = async (
      event: string,
      connection: { connectionId: string; resource?: string }
    ) =>
      await outcome(
        builder.api.workflowResources.triggers.create({
          kind: "connector",
          workflowId: workflow.id,
          config: { connection, event, input: mapping },
        })
      );
    const refused = {
      notReported: await create("m365.mail.received", {
        connectionId: at.connectionId,
      }),
      anotherConnectors: await create(dealWon, { connectionId: mail }),
      madeUp: await create("sample-deals/deal.lost", {
        connectionId: at.connectionId,
      }),
      noPart: await create(pipelineDealWon, { connectionId: at.connectionId }),
      aPart: await create(dealWon, {
        connectionId: at.connectionId,
        resource: "7",
      }),
    };
    const whole = await granted(at, builder);
    const pipeline = await granted(at, builder, {
      event: pipelineDealWon,
      resource: "7",
    });
    const listed = await builder.api.workflowResources.triggers.list(
      pipeline.workflow
    );
    // Each made under an earlier release of the CRM that took a part of the
    // connection for its event where it now takes none, or the other way
    // round: same event, same read action.
    const partless = await granted(at, builder, {
      event: pipelineDealWon,
      resource: "7",
    });
    const parted = await granted(at, builder);
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE trigger_resources SET connection_resource = NULL WHERE id = ?"
      ).bind(partless.trigger),
      env.DB.prepare(
        "UPDATE trigger_resources SET connection_resource = '7' WHERE id = ?"
      ).bind(parted.trigger),
    ]);
    const changed = async (made: { workflow: string }) => {
      const triggers = await builder.api.workflowResources.triggers.list(
        made.workflow
      );
      return triggers.map(({ eventChanged }) => eventChanged);
    };
    const offered =
      await builder.api.workflowResources.triggers.connectionEvents(
        workflow.id,
        at.connectionId
      );

    expect({
      offered,
      refused,
      whole: hearsIn(whole.asked),
      pipeline: hearsIn(pipeline.asked),
      heard: listed.map(({ eventAction, eventDescription, eventChanged }) => ({
        eventAction,
        eventDescription,
        eventChanged,
      })),
      partChanged: {
        partless: await changed(partless),
        parted: await changed(parted),
      },
    }).toStrictEqual({
      offered: [
        {
          type: dealWon,
          description: "A deal is won",
          action: "deals.list",
          resource: "none",
        },
        {
          type: pipelineDealWon,
          description: "A deal in a pipeline is won",
          action: "pipelines.deals.list",
          resource: "required",
        },
      ],
      refused: {
        notReported: "workflow.resource_invalid",
        anotherConnectors: "workflow.resource_invalid",
        madeUp: "workflow.resource_invalid",
        noPart: "workflow.resource_invalid",
        aPart: "workflow.resource_invalid",
      },
      whole: [
        {
          object: { type: "connection", connectionId: at.connectionId },
          actions: ["deals.list"],
        },
      ],
      pipeline: [
        {
          object: {
            type: "connection",
            connectionId: at.connectionId,
            resource: "7",
          },
          actions: ["pipelines.deals.list"],
        },
      ],
      heard: [
        {
          eventAction: "pipelines.deals.list",
          eventDescription: "A deal in a pipeline is won",
          eventChanged: false,
        },
      ],
      partChanged: { partless: [true], parted: [true] },
    });
  });

  it("are granted no broader read than their event's, and hear nothing without their grant to", async () => {
    const at = await crm();
    const builder = await signedIn("builder");
    const other = await signedIn("builder");
    const heard = await granted(at, builder);
    const deaf = await granted(at, other, { hears: false });
    const ask = async (actions: string[], resource?: string) =>
      await outcome(
        builder.api.permissions.request({
          subject: { type: "trigger", triggerId: heard.trigger },
          object: {
            type: "connection",
            connectionId: at.connectionId,
            ...(resource === undefined ? {} : { resource }),
          },
          actions,
          binding: "EVENTS",
        })
      );
    const broader = {
      anotherAction: await ask(["pipelines.deals.list"]),
      moreActions: await ask(["deals.list", "pipelines.deals.list"]),
      aPart: await ask(["deals.list"], "7"),
    };
    const listeners = await listenersOf(env);
    await setDeals(at.key, []);
    await runMinuteTasks();
    await setDeals(at.key, [won(3)]);
    await aMinuteLater();
    const read = await readByConnect(at.connectionId);
    await runMinuteTasks();

    expect({
      broader,
      listeners: listeners
        .filter(({ connection }) => connection === at.connectionId)
        .map(({ owner, action, type }) => ({ owner, action, type })),
      read: read.length,
      heard: await endedRuns(builder, heard.workflow),
      deaf: await endedRuns(other, deaf.workflow),
    }).toStrictEqual({
      broader: {
        anotherAction: "permission.invalid",
        moreActions: "permission.invalid",
        aPart: "permission.invalid",
      },
      listeners: [
        { owner: builder.acting.userId, action: "deals.list", type: dealWon },
      ],
      read: 1,
      heard: [
        {
          status: "completed",
          result: { deal: "Deal 3", wonAt: "2026-12-02T09:00:00Z" },
        },
      ],
      deaf: [],
    });
  });

  it("tell whoever listens where connect leaves out deals that don't fit, by the first poll that leaves one out as they listen, once each time it begins, and nobody not granted to hear", async () => {
    const at = await crm();
    const ann = await signedIn("builder");
    await granted(at, ann);
    const cleo = await signedIn("builder");
    const cleos = await granted(at, cleo, { hears: false });
    await setDeals(at.key, []);
    await runMinuteTasks();
    // A title longer than a deal's event may carry: the deal is left out.
    const unfit = (id: number) => ({
      ...won(id),
      title: "x".repeat(17 * 1024),
    });
    /** The CRM has `deals`, and connect polls it, as the clock goes on. */
    const polled = async (deals: Record<string, unknown>[]) => {
      await setDeals(at.key, deals);
      await aMinuteLater();
      await readByConnect(at.connectionId);
      await drainAuditOutboxes(env);
    };
    await polled([unfit(5)]);
    const ben = await signedIn("builder");
    const bens = await granted(at, ben, { hears: false });
    const eve = await signedIn("builder");
    const eves = await granted(at, eve, { hears: false });
    const asked = {
      cleo: await leftOutToldTo(cleo),
      ben: await leftOutToldTo(ben),
    };
    for (const hear of [cleos.hear, bens.hear]) {
      // oxlint-disable-next-line no-await-in-loop -- one decision after another
      await at.admin.api.waiting.settle({
        kind: "permissionRequest",
        id: hear,
        verdict: "grant",
        reviewed: { version: null },
      });
    }
    await at.admin.api.waiting.settle({
      kind: "permissionRequest",
      id: eves.hear,
      verdict: "reject",
    });
    await readAll(ann);
    // Still leaving deals out, now as Cleo and Ben listen.
    await polled([unfit(5), unfit(6)]);
    const listening = {
      ann: await leftOutToldTo(ann),
      cleo: await leftOutToldTo(cleo),
      ben: await leftOutToldTo(ben),
    };
    // A deal kept with none left out, then one left out again: it begins
    // again.
    await polled([unfit(5), unfit(6), won(7)]);
    await polled([unfit(5), unfit(6), won(7), unfit(8)]);

    expect({
      asked,
      listening,
      again: {
        ann: await leftOutToldTo(ann),
        ben: await leftOutToldTo(ben),
        eve: await leftOutToldTo(eve),
      },
    }).toStrictEqual({
      asked: { cleo: [], ben: [] },
      listening: { ann: [true], cleo: [false], ben: [false] },
      // Ben's last notice is unread still.
      again: { ann: [false, true], ben: [false], eve: [] },
    });
  });

  it("start nothing for an event read before their grant to hear was withdrawn", async () => {
    const at = await crm();
    const builder = await signedIn("builder");
    const { workflow, hear } = await granted(at, builder);
    await setDeals(at.key, []);
    await runMinuteTasks();
    await setDeals(at.key, [won(4)]);
    await aMinuteLater();
    const read = await readByConnect(at.connectionId);
    await at.admin.api.permissions.revoke(hear);
    // The next minute delivers what connect read before.
    const settled = await minute();

    expect({
      settled: read.map(({ id }) => settled.get(id)),
      runs: await endedRuns(builder, workflow),
    }).toStrictEqual({ settled: ["done"], runs: [] });
  });
});
