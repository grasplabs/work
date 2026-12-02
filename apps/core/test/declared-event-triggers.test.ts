import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { personOf } from "../src/connections.ts";
import {
  deliverConnectorEvent,
  listenersOf,
} from "../src/workflows/connector-events.ts";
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

// Workflows' connector triggers on the events a release's connector
// declares (connect's declared-events.ts), end to end: core's clock tells
// the real connect where to listen, connect polls connect's sample CRM
// (its test/fixtures/sample-deals) in its own isolate, against the CRM's
// fake API (test/sample-deals-fake.ts), and core delivers what it read.
// The ways it can go wrong, which these start from: a trigger naming an
// event its connection doesn't report, or another connector's; one
// asking for a broader grant than its event's read action; one hearing
// an event its grant's action doesn't cover; and a grant withdrawn
// between connect's read and core's delivery.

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
const closing = JSON.stringify({
  $schema: workflowSchemaUrl,
  args: objectSchema(dealFields),
  returns: objectSchema(dealFields),
  result: {
    deal: { $expr: "args.deal" },
    wonAt: { $expr: "args.wonAt" },
  },
  steps: [],
});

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
    person: await personOf(env, await admin.api.whoami()),
    provider: "sample-deals",
    scope: "shared",
    key,
  });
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
 * CRM's admin.
 */
const granted = async (
  { admin, connectionId }: Crm,
  builder: Person,
  { event = dealWon, resource }: { event?: string; resource?: string } = {}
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
  for (const request of asked) {
    // oxlint-disable-next-line no-await-in-loop -- one decision after another
    await admin.api.waiting.settle({
      kind: "permissionRequest",
      id: request.id,
      verdict: "grant",
      reviewed: { version: null },
    });
  }
  const hear = asked.find(({ binding }) => binding === "EVENTS");
  return { workflow: workflow.id, trigger: trigger.id, asked, hear: hear?.id };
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
  await env.CONNECT.syncEventSources(await listenersOf(env));
  return await outboxed(connectionId);
};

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
    const again =
      read === undefined
        ? undefined
        : await deliverConnectorEvent(env, read.event);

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
      again: { runs: 1 },
      runs: once,
    });
  });

  it("are made only for an event their connection reports, on a part of it exactly where the event takes one, and ask for its read action alone", async () => {
    const at = await crm();
    const builder = await signedIn("builder");
    const workflow = await publishedWorkflow(builder, () => closing);
    const mail = `connection-${unique()}`;
    const now = Date.now();
    await connectDb()
      .prepare(
        "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, tools, account_name, account_email, created_at, updated_at) VALUES (?, 'microsoft', 'shared', NULL, 'active', 'native', 'microsoft-365', '[]', 'Mail', 'mail@acme.test', ?, ?)"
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

    expect({
      refused,
      whole: hearsIn(whole.asked),
      pipeline: hearsIn(pipeline.asked),
      heard: listed.map(({ heard }) => heard),
    }).toStrictEqual({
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
          action: "pipelines.deals.list",
          description: "A deal in a pipeline is won",
        },
      ],
    });
  });

  it("hear nothing their grant's action doesn't cover, and connect isn't asked to listen for them", async () => {
    const at = await crm();
    const builder = await signedIn("builder");
    const other = await signedIn("builder");
    const heard = await granted(at, builder);
    const deaf = await granted(at, other);
    // A grant it can't use: another action than its event's.
    await env.DB.prepare(
      "UPDATE permissions SET actions = '[\"pipelines.deals.list\"]' WHERE id = ?"
    )
      .bind(deaf.hear ?? "")
      .run();
    const listeners = await listenersOf(env);
    await setDeals(at.key, []);
    await runMinuteTasks();
    await setDeals(at.key, [won(3)]);
    await aMinuteLater();
    const [read] = await readByConnect(at.connectionId);
    await runMinuteTasks();
    // The event as if it carried the action the grant allows.
    const claimed =
      read === undefined
        ? undefined
        : await deliverConnectorEvent(env, {
            ...z.record(z.string(), z.json()).parse(read.event),
            action: "pipelines.deals.list",
          });

    expect({
      listeners: listeners
        .filter(({ connection }) => connection === at.connectionId)
        .map(({ owner, action, type }) => ({ owner, action, type })),
      heard: await endedRuns(builder, heard.workflow),
      deaf: await endedRuns(other, deaf.workflow),
      claimed,
    }).toStrictEqual({
      listeners: [
        { owner: builder.acting.userId, action: "deals.list", type: dealWon },
      ],
      heard: [
        {
          status: "completed",
          result: { deal: "Deal 3", wonAt: "2026-12-02T09:00:00Z" },
        },
      ],
      deaf: [],
      claimed: { runs: 0 },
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
    await env.CONNECT.syncEventSources(await listenersOf(env));
    const taken = await env.CONNECT.takeConnectorEvents();
    const read = await outboxed(at.connectionId);
    const ours = read.map(({ id }) => id);
    await at.admin.api.permissions.revoke(hear ?? "");
    const delivered = await Promise.all(
      taken
        .filter(({ id }) => ours.includes(id))
        .map(async ({ event }) => {
          const parsed: unknown = JSON.parse(event);
          return await deliverConnectorEvent(env, parsed);
        })
    );
    await env.CONNECT.ackConnectorEvents({
      done: ours,
      failed: [],
      rejected: [],
    });

    expect({
      delivered,
      runs: await endedRuns(builder, workflow),
    }).toStrictEqual({ delivered: [{ runs: 0 }], runs: [] });
  });
});
