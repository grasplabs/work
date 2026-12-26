import { v } from "@grasp-os/runtime/app";
import type { AuditEvent } from "@grasp-os/shared/audit";
import type { ConnectorContract } from "@grasp-os/shared/connect";
import {
  triggerIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { approveBinding } from "../src/bindings/approvals.ts";
import { recallAs } from "../src/brain/index.ts";
import { setConnectionAudience } from "../src/connections/audiences.ts";
import {
  allowCapture,
  forgetCapture,
} from "../src/connections/captures/forgetting.ts";
import {
  captureIdOf,
  sharedReadHashOf,
} from "../src/connections/captures/key.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { createTriggerResource } from "../src/trigger-resources.ts";
import { publishCatalogContract } from "../src/workflow-catalog.ts";
import { setWorkflowParams } from "../src/workflow-params.ts";
import { startWorkflow } from "../src/workflow-starts.ts";
import { allEvents } from "./audit-events.ts";
import { gmailConnection, gmailHeld, gmailMessage } from "./gmail-mailbox.ts";
import { mockIdp } from "./idp.ts";
import { racingDb } from "./racing-db.ts";
import { handedOver, keptOf } from "./run-hand-overs.ts";
import { person } from "./sealed-apps.ts";
import { outcome, unique } from "./sign-in.ts";
import { webhookConfig } from "./source-config.ts";
import {
  descriptorOf,
  ended,
  endOf,
  granted,
  published,
  shapeOf,
} from "./workflow-calls.ts";

// What a workflow run reads through a connection, kept for the one person
// it acts for (GRA-1828, src/connections/captures/capture.ts `captureRunRead`),
// by the chat's rules and code. Through the real engine and connect, with
// only Google faked (test/stephen-google-fake.ts). From the threat model on GRA-1828: someone else recalls a run's read; a run a
// trigger started copies someone's data with nobody there; a sensitive
// parameter reaches the Brain or its key; a run is refused for what it
// kept itself.

mockIdp();

/** Signing people in, connecting, granting and running can be slow on CI. */
const setUpTime = { timeout: 90_000 };

/** A word nothing else holds. */
const markerOf = (): string => `run${crypto.randomUUID().replaceAll("-", "")}`;

/** The tool each workflow reads with, one message of a mailbox, and its contract. */
const readTool = "gmail.users.messages.get";
const gmailContract = "google-workspace.gmail.users.messages@1";

/** JSON text as the value it holds. */
const jsonOf = (text: string): unknown => {
  const value: unknown = JSON.parse(text);
  return value;
};

/**
 * `owner`'s own Gmail (the company's, a shared one, without), holding the
 * message `id` for each of `ids`, each saying `says`.
 */
const mailOf = async (
  owner: string | undefined,
  ids: readonly string[],
  saying: string
) => {
  const mail = await gmailConnection(owner);
  await mail.holds(ids.map((id) => gmailMessage(id, saying, saying)));
  return mail;
};
type Mail = Awaited<ReturnType<typeof mailOf>>;

/** What `readTool` takes and answers, as connect serves it through `mail`. */
const servedRead = async (mail: Mail) => {
  const { actions } = await env.CONNECT.connectorContract({
    contract: gmailContract,
    connectionId: mail.id,
  });
  const read = Object.values(actions).find(({ tool }) => tool === readTool);
  if (read === undefined) {
    throw new Error(`Expected ${readTool} in the contract`);
  }
  return read;
};

/** A JSON Schema, as the catalog's envelope text for it. */
const enveloped = (schema: string): string =>
  JSON.stringify({ format: "json", document: jsonOf(schema) });

/** What `readTool` is asked here, and an answer no mailbox gives. */
const messageAsked = v.object({ userId: v.string(), id: v.string() });
const otherAnswer = v.object({ messages: v.array(v.string()) });

/** `env`, its connect saying `readTool` answers `otherAnswer`. */
const misdeclared = (): Env => {
  const contract: ConnectorContract = {
    contract: gmailContract,
    actions: {
      read: {
        tool: readTool,
        readOnly: true,
        input: JSON.stringify(shapeOf(descriptorOf(messageAsked))),
        output: JSON.stringify(shapeOf(descriptorOf(otherAnswer))),
      },
    },
  };
  return {
    ...env,
    CONNECT: new Proxy(env.CONNECT, {
      get: (target, name): unknown =>
        name === "connectorContract"
          ? async () => await Promise.resolve(contract)
          : Reflect.get(target, name),
    }),
  };
};

/**
 * A workflow of `by`'s that reads the message its input's `who` names
 * through `mail`, approved by `admin`; with `secret`, the mailbox it reads
 * is its parameter `mailbox` (sensitive, as every parameter not marked
 * otherwise) set to `secret`; each attempt of its read taking at most
 * `timeout`, if given.
 */
const reading = async (
  by: Identity,
  admin: Identity,
  mail: Mail,
  {
    secret,
    timeout,
    only,
    status = 'read.snippet ?? ""',
    misdeclares = false,
  }: {
    secret?: string;
    timeout?: `${number} seconds`;
    /** When its run reads, as an expression; always if not given. */
    only?: string;
    /** What its run's `status` ends as, as an expression. */
    status?: string;
    /** Whether its contract asks for an answer no mailbox gives. */
    misdeclares?: boolean;
  } = {}
) => {
  const key = `mail-read-${unique()}`;
  const read = await servedRead(mail);
  await publishCatalogContract(env, admin, {
    key,
    kind: "connector",
    operations: {
      [readTool]: misdeclares
        ? {
            input: descriptorOf(messageAsked),
            output: descriptorOf(otherAnswer),
          }
        : {
            input: enveloped(read.input),
            output: enveloped(read.output),
            readOnly: true,
          },
    },
  });
  const { workflow, executable } = await published(by, {
    bindings: { connectors: { mail: { contract: key } } },
    params:
      secret === undefined
        ? {}
        : { mailbox: { label: "Mailbox", type: { kind: "string" } } },
    steps: [
      {
        id: "read",
        type: "call",
        connection: "mail",
        action: readTool,
        args: {
          userId:
            secret === undefined ? mail.mailbox : { $expr: "params.mailbox" },
          id: { $expr: "args.who" },
        },
        ...(timeout === undefined ? {} : { timeout }),
        ...(only === undefined ? {} : { if: { $expr: only } }),
      },
    ],
    status,
  });
  if (secret !== undefined) {
    await setWorkflowParams(env, by, workflow.id, {
      values: { mailbox: secret },
      expectedRevision: 0,
    });
  }
  const permissionId = await granted(by, admin, {
    subject: { type: "workflow", workflowId: workflow.id },
    object: { type: "connection", connectionId: mail.id },
    actions: [readTool],
    binding: `MAIL_${unique().toUpperCase().replaceAll("-", "_")}`,
  });
  const serving = misdeclares ? misdeclared() : env;
  await approveBinding(
    serving,
    admin,
    { type: "workflow", id: workflow.id },
    {
      alias: "mail",
      target: { kind: "connector", permissionId, contract: gmailContract },
      reviewed: { version: 1 },
    }
  );
  return { workflow, executable, serving };
};

/** A webhook trigger of `by`'s that may start workflow `workflowId`, granted by `admin`. */
const triggerOf = async (
  by: Identity,
  admin: Identity,
  workflowId: string
): Promise<{ id: string }> => {
  const trigger = await createTriggerResource(env, by, {
    kind: "webhook",
    workflowId,
    config: await webhookConfig(),
  });
  await granted(by, admin, {
    subject: {
      type: "trigger",
      triggerId: triggerIdSchema.parse(trigger.id),
    },
    object: {
      type: "workflow",
      workflowId: workflowResourceIdSchema.parse(workflowId),
    },
    actions: ["start"],
    binding: `START_${unique().toUpperCase().replaceAll("-", "_")}`,
  });
  return trigger;
};

/** Starts workflow `id` as `invoker` for `who`: its run's ID. */
const startedAs = async (
  serving: Env,
  invoker: Parameters<typeof startWorkflow>[1],
  id: string,
  who: string
): Promise<string> => {
  const { runId } = await startWorkflow(serving, invoker, id, {
    expected: 1,
    args: { who },
    key: unique(),
  });
  if (runId === null) {
    throw new Error("The start admitted no run");
  }
  return runId;
};

/** The source ids `personId` recalls for `marker` whose text holds it. */
const recalled = async (
  personId: string,
  marker: string,
  personal = true
): Promise<string[]> => {
  const { items } = await recallAs(env, personId, {
    personal,
    question: marker,
    budget: { tokens: 4000 },
  });
  return [
    ...new Set(
      items
        .filter(({ text }) => text.includes(marker))
        .map(({ source }) => `${source.producer}:${source.id}`)
    ),
  ];
};

const shareWithEveryone = async (admin: Identity, mail: Mail) => {
  await setConnectionAudience(
    env,
    admin,
    mail.id,
    { kind: "everyone" },
    { kind: "nobody" },
    { kind: "everyone" }
  );
};

/** The capture events about `connectionId`. */
const capturesOf = async (connectionId: string): Promise<AuditEvent[]> => {
  const events = await allEvents();
  return events.filter(
    ({ action, target }) =>
      action.startsWith("brain.capture.") && target?.id === connectionId
  );
};

/** The capture events about `connectionId`, once `count` of them are in. */
const captures = async (
  connectionId: string,
  count: number
): Promise<AuditEvent[]> => {
  await vi.waitFor(
    async () => {
      const found = await capturesOf(connectionId);
      expect(found).toHaveLength(count);
    },
    { timeout: 10_000, interval: 50 }
  );
  return await capturesOf(connectionId);
};

/** An event as the tests compare it. */
const shown = ({ action, actor, detail }: AuditEvent) => ({
  action,
  actor: actor.type,
  detail,
});

describe("what a workflow run reads through a connection", setUpTime, () => {
  it("keeps a read of a run a person started, through their own connection, for them alone, and the run ends with its result shown", async () => {
    const [admin, ada, ben] = await Promise.all([
      person("admin"),
      person("builder"),
      person("builder"),
    ]);
    const marker = markerOf();
    const mail = await mailOf(ada.userId, [marker], `Ada's quote ${marker}`);
    const { workflow, executable, serving } = await reading(ada, admin, mail);
    const runId = await startedAs(
      serving,
      { type: "person", person: ada },
      workflow.id,
      marker
    );
    const run = await ended(ada, workflow.id, runId);
    const events = await captures(mail.id, 1);
    await handedOver();
    const kept = `capture:${await captureIdOf(
      mail.id,
      ada.userId,
      readTool,
      marker
    )}`;
    expect({
      executable,
      // What it kept is not a read of the Brain: nothing of it joins the
      // run's evidence, whose check would refuse a version only Ada may
      // read, so the run ends and its result is shown.
      end: endOf(run),
      events: events.map(shown),
      ada: await recalled(ada.userId, marker),
      ben: await recalled(ben.userId, marker),
      // As an App, a workflow or the SDK asks: the shared store alone.
      asCode: await recalled(ada.userId, marker, false),
      // What it returned copies what it kept: the Brain keeps only how it
      // ended, so no copy outlives the capture's erasure on a disconnect.
      handedOver: await keptOf(ada.userId, runId),
    }).toStrictEqual({
      executable: true,
      end: { status: "completed", output: { status: `Ada's quote ${marker}` } },
      events: [
        {
          action: "brain.capture.kept",
          actor: "system",
          detail: { items: 1, kept: 1, failed: 0, skipped: 0, run: runId },
        },
      ],
      ada: [kept],
      ben: [],
      asCode: [],
      handedOver: "Workflow run completed.",
    });
  });

  it("keeps nowhere what a run read across its person's choice to keep the item again, and keeps what a later run read, whatever its host's clock says", async () => {
    const [admin, ada] = await Promise.all([
      person("admin"),
      person("builder"),
    ]);
    const marker = markerOf();
    const mail = await mailOf(ada.userId, [marker], `Ada's quote ${marker}`);
    const { workflow, serving } = await reading(ada, admin, mail);
    const run = async () => {
      const runId = await startedAs(
        serving,
        { type: "person", person: ada },
        workflow.id,
        marker
      );
      return runId;
    };
    await ended(ada, workflow.id, await run());
    await captures(mail.id, 1);
    const kept = {
      producer: "capture",
      id: await captureIdOf(mail.id, ada.userId, readTool, marker),
    };
    await forgetCapture(env, ada.userId, kept);

    // The run's host's clock runs seconds behind the database's: a call
    // sent just after the choice reads an earlier time than the choice's.
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.now() - 3000,
      shouldAdvanceTime: true,
    });
    try {
      const held = await gmailHeld();
      let underWay: string | undefined;
      try {
        underWay = await run();
        await vi.waitFor(
          async () => {
            await expect(held.reached()).resolves.toBeTruthy();
          },
          { timeout: 30_000, interval: 25 }
        );
        await allowCapture(env, ada.userId, kept);
      } finally {
        await held.release();
      }
      await ended(ada, workflow.id, underWay);
      await ended(ada, workflow.id, await run());
    } finally {
      vi.useRealTimers();
    }
    const events = await captures(mail.id, 5);

    expect(
      events
        .filter(({ action }) =>
          ["brain.capture.kept", "brain.capture.skipped"].includes(action)
        )
        .map(({ action, detail }) => [action, detail.reason ?? null])
    ).toStrictEqual([
      ["brain.capture.kept", null],
      ["brain.capture.skipped", "erased"],
      ["brain.capture.kept", null],
    ]);
    await expect(recalled(ada.userId, marker)).resolves.toStrictEqual([
      `capture:${kept.id}/1`,
    ]);
  });

  it("gives up a capture the Brain holds past half of what the step has left: the step returns its answer in time, and nothing is kept", async () => {
    const [admin, ada] = await Promise.all([
      person("admin"),
      person("builder"),
    ]);
    const marker = markerOf();
    const mail = await mailOf(ada.userId, [marker], `Ada's quote ${marker}`);
    const { workflow, serving } = await reading(ada, admin, mail, {
      timeout: "5 seconds",
    });
    // Ada's own Brain store takes nothing until the test says, then
    // restarts: what waited for it fails. Waited on by flags: workerd
    // won't let one request wait on another's promise.
    const hold = { reached: false, restart: false };
    const held = runInDurableObject(
      inJurisdiction(env, env.BRAIN_STORE).getByName(`person:${ada.userId}`),
      async (_instance, state) => {
        await state.blockConcurrencyWhile(async () => {
          hold.reached = true;
          while (!hold.restart) {
            // oxlint-disable-next-line no-await-in-loop -- until the test says
            await scheduler.wait(20);
          }
          state.abort("Restarted by the test");
        });
      }
    ).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    await vi.waitFor(() => {
      expect(hold.reached).toBeTruthy();
    });
    const runId = await startedAs(
      serving,
      { type: "person", person: ada },
      workflow.id,
      marker
    );
    // Its answer, though the Brain still holds the capture: an attempt
    // that waited for it would lose its lease, and the Brain would hold
    // every attempt after it the same way.
    const end = endOf(await ended(ada, workflow.id, runId));
    hold.restart = true;
    await held;
    await handedOver();
    expect({
      end,
      ada: await recalled(ada.userId, marker),
      // Marked before the Brain was asked: how it ended alone.
      handedOver: await keptOf(ada.userId, runId),
    }).toStrictEqual({
      end: { status: "completed", output: { status: `Ada's quote ${marker}` } },
      ada: [],
      handedOver: "Workflow run completed.",
    });
  });

  it("keeps nothing of an answer the run doesn't take, outside its contract", async () => {
    const [admin, ada] = await Promise.all([
      person("admin"),
      person("builder"),
    ]);
    const marker = markerOf();
    const mail = await mailOf(ada.userId, [marker], `Ada's quote ${marker}`);
    // A message, where the contract has `{ messages }`: the step refuses it.
    const { workflow, serving } = await reading(ada, admin, mail, {
      misdeclares: true,
      status: "read.messages[0]",
    });
    const runId = await startedAs(
      serving,
      { type: "person", person: ada },
      workflow.id,
      marker
    );
    const end = endOf(await ended(ada, workflow.id, runId));
    expect({
      end,
      events: await capturesOf(mail.id),
      ada: await recalled(ada.userId, marker),
    }).toStrictEqual({
      end: { status: "failed", code: "workflow.call_invalid" },
      events: [],
      ada: [],
    });
  });

  it("keeps nothing of a run a trigger started, which acts as the workflow itself, and hands the Brain only how it ended", async () => {
    const [admin, ada] = await Promise.all([
      person("admin"),
      person("builder"),
    ]);
    const [quote, byPerson, byTrigger] = [markerOf(), markerOf(), markerOf()];
    const mail = await mailOf(
      ada.userId,
      [byPerson, byTrigger],
      `Ada's quote ${quote}`
    );
    const { workflow, serving } = await reading(ada, admin, mail);
    const trigger = await triggerOf(ada, admin, workflow.id);
    // The trigger's run first, then its twin a person started: the same
    // read through the same connection, each its own message, so its own
    // key.
    const triggerRun = await startedAs(
      serving,
      { type: "trigger", triggerId: trigger.id },
      workflow.id,
      byTrigger
    );
    const triggerEnd = endOf(await ended(ada, workflow.id, triggerRun));
    const personRun = await startedAs(
      serving,
      { type: "person", person: ada },
      workflow.id,
      byPerson
    );
    await ended(ada, workflow.id, personRun);
    const events = await captures(mail.id, 1);
    await handedOver();
    const keyOf = async (id: string) =>
      `capture:${await captureIdOf(mail.id, ada.userId, readTool, id)}`;
    expect({
      triggerEnd: triggerEnd.status,
      runs: events.map(({ detail }) => detail.run),
      ada: await recalled(ada.userId, quote),
      handedOver: await keptOf(ada.userId, triggerRun),
    }).toStrictEqual({
      triggerEnd: "completed",
      runs: [personRun],
      // Kept as what the person's run read alone, never the trigger's.
      ada: [await keyOf(byPerson)],
      // What it returned copies Ada's mail, which nothing keyed to her
      // connection holds: the Brain keeps only how it ended.
      handedOver: "Workflow run completed.",
    });
  });

  it("keeps nothing of a call that passes a sensitive parameter, its value in no event, and records nothing of one a trigger's run made through a person's own connection, the Brain handed only how each ended", async () => {
    const [admin, ada] = await Promise.all([
      person("admin"),
      person("builder"),
    ]);
    const marker = markerOf();
    const mail = await mailOf(ada.userId, [marker], `Ada's quote ${marker}`);
    // Her address as nothing else writes it: Gmail's take any case.
    const secret = mail.mailbox.toUpperCase();
    const { workflow, serving } = await reading(ada, admin, mail, { secret });
    // A trigger's run first: it acts for nobody, so nothing of its call
    // through Ada's own connection is recorded, sensitive or not.
    const trigger = await triggerOf(ada, admin, workflow.id);
    const triggerRun = await startedAs(
      serving,
      { type: "trigger", triggerId: trigger.id },
      workflow.id,
      marker
    );
    await ended(ada, workflow.id, triggerRun);
    const runId = await startedAs(
      serving,
      { type: "person", person: ada },
      workflow.id,
      marker
    );
    const end = endOf(await ended(ada, workflow.id, runId));
    const events = await captures(mail.id, 1);
    await handedOver();
    expect({
      end,
      events: events.map(shown),
      ada: await recalled(ada.userId, marker),
      inEvents: JSON.stringify(await allEvents()).includes(secret),
      handedOver: [
        await keptOf(ada.userId, triggerRun),
        await keptOf(ada.userId, runId),
      ],
    }).toStrictEqual({
      end: { status: "completed", output: { status: `Ada's quote ${marker}` } },
      events: [
        {
          action: "brain.capture.skipped",
          actor: "system",
          detail: {
            reason: "sensitive",
            items: 1,
            kept: 0,
            failed: 0,
            skipped: 1,
            run: runId,
          },
        },
      ],
      ada: [],
      inEvents: false,
      // Neither read was kept, yet each result copies Ada's mail.
      handedOver: ["Workflow run completed.", "Workflow run completed."],
    });
  });

  it("keeps what a run reads through a shared connection with a Brain audience for that audience, a trigger's run's too, and never in anyone's own store", async () => {
    const [admin, ada, ben] = await Promise.all([
      person("admin"),
      person("builder"),
      person("builder"),
    ]);
    const marker = markerOf();
    const [byPerson, byTrigger] = [markerOf(), markerOf()];
    const shared = await mailOf(
      undefined,
      [byPerson, byTrigger],
      `The team's quote ${marker}`
    );
    // Everyone in the company may read what agents read through it.
    await shareWithEveryone(admin, shared);
    const { workflow, serving } = await reading(ada, admin, shared);
    const trigger = await triggerOf(ada, admin, workflow.id);
    const personRun = await startedAs(
      serving,
      { type: "person", person: ada },
      workflow.id,
      byPerson
    );
    const personEnd = endOf(await ended(ada, workflow.id, personRun));
    // A trigger's run acts for nobody: who may read what it read through
    // the shared connection is the audience's all the same.
    const triggerRun = await startedAs(
      serving,
      { type: "trigger", triggerId: trigger.id },
      workflow.id,
      byTrigger
    );
    await ended(ada, workflow.id, triggerRun);
    const events = await captures(shared.id, 2);
    await handedOver();
    const keyOf = async (id: string) =>
      `connected:${shared.id}/0/${await sharedReadHashOf(readTool, id)}`;
    expect({
      personEnd: personEnd.status,
      events: events.map(({ action, detail }) => [action, detail.run]),
      ada: await recalled(ada.userId, marker).then((ids) => ids.toSorted()),
      ben: await recalled(ben.userId, marker).then((ids) => ids.toSorted()),
      // What it returned copies what it kept: the Brain keeps only how it
      // ended, so no copy outlives the shared read's erasure.
      handedOver: await keptOf(ada.userId, personRun),
    }).toStrictEqual({
      personEnd: "completed",
      events: [
        ["brain.capture.kept", personRun],
        ["brain.capture.kept", triggerRun],
      ],
      ada: [await keyOf(byPerson), await keyOf(byTrigger)].toSorted(),
      ben: [await keyOf(byPerson), await keyOf(byTrigger)].toSorted(),
      handedOver: "Workflow run completed.",
    });
  });

  it("requires a current audience for calls and for retained results, including when an admin opens a run", async () => {
    const [admin, ada] = await Promise.all([
      person("admin"),
      person("builder"),
    ]);
    const marker = markerOf();
    const shared = await mailOf(
      undefined,
      [marker],
      `The team's quote ${marker}`
    );
    const { workflow, serving } = await reading(ada, admin, shared);
    const start = async () =>
      await startedAs(
        serving,
        { type: "person", person: ada },
        workflow.id,
        marker
      );
    await expect(start()).rejects.toMatchObject({
      code: "workflow.start_denied",
    });
    await shareWithEveryone(admin, shared);
    const runId = await start();
    const finished = await ended(ada, workflow.id, runId);
    await captures(shared.id, 1);
    expect({
      result: finished.result,
      recalled: await recalled(ada.userId, marker),
    }).toStrictEqual({
      result: { status: `The team's quote ${marker}` },
      recalled: [
        `connected:${shared.id}/0/${await sharedReadHashOf(readTool, marker)}`,
      ],
    });
    // Lose the audience after the check, immediately before the admission
    // batch. The caller cannot use the already checked permission.
    let revoked = false;
    const racing = racingDb(async () => {
      if (!revoked) {
        revoked = true;
        await setConnectionAudience(
          env,
          admin,
          shared.id,
          { kind: "nobody" },
          { kind: "everyone" }
        );
      }
    });
    await expect(
      startedAs(
        { ...serving, DB: racing },
        { type: "person", person: ada },
        workflow.id,
        marker
      )
    ).rejects.toMatchObject({ code: "workflow.start_denied" });
    expect({ revoked, fresh: await outcome(start()) }).toStrictEqual({
      revoked: true,
      fresh: "workflow.start_denied",
    });
    const restricted = await Promise.all(
      [ada, admin].map(
        async (reader) => await ended(reader, workflow.id, runId)
      )
    );
    for (const result of restricted) {
      expect({
        status: result.status,
        withheld: result.resultWithheld,
        output: result.result,
        error: result.error,
      }).toStrictEqual({
        status: "completed",
        withheld: "refused",
        output: undefined,
        error: undefined,
      });
    }
    await handedOver();
    const whileRestricted = {
      kept: await keptOf(ada.userId, runId),
      recalled: await recalled(ada.userId, marker),
    };
    await shareWithEveryone(admin, shared);
    expect({
      whileRestricted,
      restored: await keptOf(ada.userId, runId),
    }).toStrictEqual({
      whileRestricted: { kept: undefined, recalled: [] },
      restored: "Workflow run completed.",
    });
  });

  it("withholds both earlier and later captures while the audience is restricted, even for an echo", async () => {
    const [admin, ada] = await Promise.all([
      person("admin"),
      person("builder"),
    ]);
    const marker = markerOf();
    const shared = await mailOf(
      undefined,
      [marker],
      `The team's quote ${marker}`
    );
    await shareWithEveryone(admin, shared);
    // A caller can supply data it already read. The run itself never
    // calls the connector, so its own reads alone wouldn't protect this.
    const { workflow, serving } = await reading(ada, admin, shared, {
      only: 'args.who === "read"',
      status: "args.who",
    });
    const echo = async () => {
      const runId = await startedAs(
        serving,
        { type: "person", person: ada },
        workflow.id,
        marker
      );
      const run = await ended(ada, workflow.id, runId);
      expect(run.result).toStrictEqual({ status: marker });
      return runId;
    };
    const before = await echo();
    await handedOver();
    await expect(keptOf(ada.userId, before)).resolves.toBe(
      "Workflow run completed."
    );
    const after = await echo();
    await setConnectionAudience(
      env,
      admin,
      shared.id,
      { kind: "nobody" },
      { kind: "everyone" }
    );
    await handedOver();
    // A run source could contain a full result from an earlier hand-over.
    // Withhold the entire source until the reader has access again.
    const statuses = async () =>
      await Promise.all([
        keptOf(ada.userId, before),
        keptOf(ada.userId, after),
      ]);
    expect({
      statuses: await statuses(),
      recalled: await recalled(ada.userId, marker),
    }).toStrictEqual({ statuses: [undefined, undefined], recalled: [] });
    await shareWithEveryone(admin, shared);
    await expect(statuses()).resolves.toStrictEqual([
      "Workflow run completed.",
      "Workflow run completed.",
    ]);
  });
});
