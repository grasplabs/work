import { runIdSchema, workflowResourceIdSchema } from "@grasp-os/shared/ids";
import { roleErrors } from "@grasp-os/shared/roles";
import type {
  ListedTrigger,
  TriggerConfig,
  WorkflowTrigger,
} from "@grasp-os/shared/workflow-triggers";
import type { WorkflowSummary } from "@grasp-os/shared/workflows";
import { describe, expect, it } from "vite-plus/test";

import type { CoreConnection } from "../core/core-connection.ts";
import { phaseOf, readOverview, workflowBlock } from "./overview.ts";

// What the Workflows page reads, against core's API as the page reaches it
// over RPC, faked: each workflow stands in the phase its live version and
// its runs say, what needs the reader first.

/** A workflow that runs, ran this week and needs nobody, changed by `change`. */
const workflow = (
  name: string,
  change: Partial<WorkflowSummary> = {}
): WorkflowSummary => ({
  workflowId: workflowResourceIdSchema.parse(`id-${name}`),
  name,
  title: null,
  version: 1,
  owner: { userId: "owner", name: "Ada Lovelace" },
  lastRun: {
    id: runIdSchema.parse(`run-${name}`),
    status: "completed",
    createdAt: "2026-10-08T09:00:00.000Z",
  },
  waiting: 0,
  failed: 0,
  handled: 12,
  unapproved: 0,
  ...change,
});

/** Core's API, as far as the page reads it. */
interface Core {
  overview: () => Promise<WorkflowSummary[]>;
  resources?: () => Promise<
    {
      id: string;
      process: string | null;
      paused: boolean;
      triggers?: ListedTrigger[] | null;
    }[]
  >;
}

/** The tab's connection to a core that answers as `core` says. */
const connectionTo = (
  session: object
): Pick<CoreConnection, "withSession"> => ({
  withSession: async (read) =>
    // SAFETY: a stand-in for the parts of core's API the page reads.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    await read(session as never),
});

const overviewOf = async (core: Core) =>
  await readOverview(
    connectionTo({
      workflows: { overview: core.overview },
      organization: {
        get: async () => await Promise.resolve({ inbox: "in@acme.test" }),
      },
      workflowResources: {
        list: core.resources ?? (async () => await Promise.resolve([])),
      },
    })
  );

/** The rows read, as `name: phase`, in the page's order. */
const phasesOf = async (core: Core): Promise<string[]> => {
  const read = await overviewOf(core);
  return read.state === "ready"
    ? read.data.map((row) => `${row.name}: ${row.phase}`)
    : [read.state];
};

describe(phaseOf, () => {
  const quiet = { waiting: 0, failed: 0 };

  it("is building until a version is live, then running", () => {
    expect([
      phaseOf({ live: false, ...quiet }),
      phaseOf({ live: true, ...quiet }),
    ]).toStrictEqual(["building", "running"]);
  });

  it("needs the reader while runs wait or failed, live or not", () => {
    expect([
      phaseOf({ live: true, ...quiet, waiting: 1 }),
      phaseOf({ live: false, ...quiet, failed: 2 }),
    ]).toStrictEqual(["needsYou", "needsYou"]);
  });

  it("never runs while paused, and needs attention, never calling it live, while a live version can't run", () => {
    expect([
      phaseOf({ live: true, ...quiet, paused: true, blocked: true }),
      phaseOf({ live: true, ...quiet, blocked: true }),
      phaseOf({ live: true, ...quiet, unapproved: 1 }),
      phaseOf({ live: false, ...quiet, blocked: true }),
    ]).toStrictEqual(["building", "needsYou", "needsYou", "building"]);
  });
});

/** An email trigger with no configuration kept. */
const email: TriggerConfig = { kind: "email", config: null };

/**
 * An enabled trigger of `kind` (an email trigger) whose start an admin
 * allowed, changed by `change`.
 */
const trigger = (
  change: Partial<Omit<WorkflowTrigger, "kind" | "config">> = {},
  kind: TriggerConfig = email
): WorkflowTrigger => ({
  id: "trigger",
  ...kind,
  owner: "owner",
  workflowId: "id-intake",
  principal: "owner",
  enabled: true,
  createdAt: "2026-10-08T09:00:00.000Z",
  nextAt: null,
  address: "intake@acme.test",
  source: null,
  stopped: false,
  start: "active",
  events: null,
  eventAction: null,
  eventDescription: null,
  eventChanged: false,
  ...change,
});

/** A workflow whose inbox is set up, and whose runs ask for nothing. */
const known = {
  inbox: "in@acme.test",
  args: { type: "object", properties: {} },
};

/** The same, its runs asking for an `amount` of `type`. */
const asks = (type: string) => ({
  ...known,
  args: {
    type: "object",
    properties: { amount: { type } },
    required: ["amount"],
  },
});

describe(workflowBlock, () => {
  it("is nothing while one of its enabled triggers can start it, or it has none", () => {
    expect([
      workflowBlock([], known),
      workflowBlock([trigger()], known),
      workflowBlock([trigger({ start: "requested" }), trigger()], known),
      workflowBlock([trigger({ start: "requested", enabled: false })], known),
    ]).toStrictEqual([null, null, null, null]);
  });

  it("waits for an admin only where a request waits: refused where an admin took it back, it holds none, it stopped or its source is gone", () => {
    expect(
      [
        trigger({ start: "requested" }),
        trigger({ start: "revoked" }),
        trigger({ start: null }),
        trigger({ stopped: true }),
      ].map((one) => workflowBlock([one], known)?.why)
    ).toStrictEqual(["waiting", "refused", "refused", "refused"]);
  });

  it("says no email arrives without an inbox, and that a trigger doesn't fit what a run asks for, and claims neither where that isn't known", () => {
    const mapped = trigger(
      {},
      {
        kind: "email",
        config: {
          input: { fields: { amount: "/subject" }, defaults: {} },
        },
      }
    );
    expect([
      workflowBlock([mapped], { ...asks("string"), inbox: null })?.why,
      workflowBlock([mapped], asks("number"))?.why,
      workflowBlock([mapped], asks("string")),
      workflowBlock([mapped], { inbox: undefined, args: undefined }),
    ]).toStrictEqual(["inboxless", "unmet", null, null]);
  });

  it("names the trigger an admin could allow, before one refused", () => {
    expect(
      workflowBlock(
        [
          trigger({ start: "revoked" }),
          trigger({ start: "requested" }, { kind: "schedule", config: null }),
        ],
        known
      )
    ).toStrictEqual({ kind: "schedule", why: "waiting" });
  });
});

/**
 * An enabled trigger of `kind` (an email trigger) as a workflow's listing
 * carries it, allowed, changed by `change`.
 */
const enabled = (
  change: Partial<Omit<ListedTrigger, "kind" | "config">>,
  kind: TriggerConfig = email
): ListedTrigger => ({
  ...kind,
  nextAt: null,
  source: null,
  stopped: false,
  start: "active",
  events: null,
  ...change,
});

describe("the Workflows page's rows", () => {
  it("stand by phase, what needs the reader first, each phase as core listed it", async () => {
    const rows = await phasesOf({
      overview: async () =>
        await Promise.resolve([
          workflow("Archive"),
          workflow("Billing", { lastRun: null, version: null }),
          workflow("Complaints", { waiting: 1 }),
          workflow("Expenses"),
        ]),
    });

    expect(rows).toStrictEqual([
      "Complaints: needsYou",
      "Archive: running",
      "Expenses: running",
      "Billing: building",
    ]);
  });

  it("carries what core says of each: the name people see, its owner, its process, whether it is paused (and so not running), and its runs this week once it ran", async () => {
    const read = await overviewOf({
      overview: async () =>
        await Promise.resolve([
          workflow("intake", { title: "Intake" }),
          workflow("Planned", {
            lastRun: null,
            handled: 0,
            version: null,
            owner: { userId: "owner", name: null },
          }),
        ]),
      resources: async () =>
        await Promise.resolve([
          { id: "id-intake", process: "o2c", paused: true },
        ]),
    });

    expect(read.state === "ready" ? read.data : read.state).toStrictEqual([
      {
        id: "id-intake",
        name: "Intake",
        phase: "building",
        paused: true,
        blocked: null,
        unapproved: 0,
        triggers: null,
        role: null,
        process: "o2c",
        owner: "Ada Lovelace",
        madeAt: null,
        runs: 12,
        version: 1,
        waiting: 0,
        failed: 0,
        lastRun: "2026-10-08T09:00:00.000Z",
      },
      {
        id: "id-Planned",
        name: "Planned",
        phase: "building",
        paused: false,
        blocked: null,
        unapproved: 0,
        triggers: null,
        role: null,
        process: null,
        owner: null,
        madeAt: null,
        runs: null,
        version: null,
        waiting: 0,
        failed: 0,
        lastRun: null,
      },
    ]);
  });

  it("carry what starts each, and stand blocked where none of it can, needing attention", async () => {
    const core: Core = {
      overview: async () =>
        await Promise.resolve([
          workflow("Archive"),
          workflow("Intake"),
          workflow("Ledger"),
          workflow("Refunds"),
        ]),
      resources: async () =>
        await Promise.resolve([
          {
            id: "id-Archive",
            process: null,
            paused: false,
            triggers: [
              enabled(
                { nextAt: "2030-01-07T08:00:00.000Z" },
                { kind: "schedule", config: null }
              ),
            ],
          },
          {
            id: "id-Intake",
            process: null,
            paused: false,
            triggers: [
              enabled({ start: "revoked" }),
              enabled(
                { start: "requested" },
                {
                  kind: "email",
                  config: {
                    input: { fields: {}, defaults: {} },
                    name: "intake",
                  },
                }
              ),
            ],
          },
          { id: "id-Ledger", process: null, paused: false, triggers: [] },
          { id: "id-Refunds", process: null, paused: false, triggers: null },
        ]),
    };

    const read = await overviewOf(core);

    expect({
      rows:
        read.state === "ready"
          ? read.data.map(({ name, phase, blocked, triggers }) => ({
              name,
              phase,
              blocked,
              triggers,
            }))
          : read.state,
    }).toStrictEqual({
      rows: [
        {
          name: "Intake",
          phase: "needsYou",
          blocked: { kind: "email", why: "waiting" },
          triggers: [
            { kind: "email", name: null, nextAt: null, blocked: "refused" },
            {
              kind: "email",
              name: "intake",
              nextAt: null,
              blocked: "waiting",
            },
          ],
        },
        {
          name: "Archive",
          phase: "running",
          blocked: null,
          triggers: [
            {
              kind: "schedule",
              name: null,
              nextAt: "2030-01-07T08:00:00.000Z",
              blocked: null,
            },
          ],
        },
        { name: "Ledger", phase: "running", blocked: null, triggers: [] },
        { name: "Refunds", phase: "running", blocked: null, triggers: null },
      ],
    });
  });

  it("are none for a role core lists no workflows", async () => {
    const rows = await phasesOf({
      overview: async () => {
        await Promise.resolve();
        throw roleErrors.create("role.forbidden");
      },
    });

    expect(rows).toStrictEqual([]);
  });

  it("still show when the workflows' records can't be read", async () => {
    const rows = await phasesOf({
      overview: async () => await Promise.resolve([workflow("Intake")]),
      resources: async () => {
        await Promise.resolve();
        throw new Error("The workflows' records can't be read.");
      },
    });

    expect(rows).toStrictEqual(["Intake: running"]);
  });
});
