import { runIdSchema, workflowResourceIdSchema } from "@grasp-os/shared/ids";
import { roleErrors } from "@grasp-os/shared/roles";
import type {
  ListedTrigger,
  WorkflowTrigger,
} from "@grasp-os/shared/workflow-triggers";
import type { WorkflowSummary } from "@grasp-os/shared/workflows";
import { describe, expect, it } from "vite-plus/test";

import type { CoreConnection } from "../core-connection.ts";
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
  role: "builder",
  process: null,
  paused: false,
  triggers: [],
  waiting: 0,
  failed: 0,
  handled: 12,
  ...change,
});

/** Core's API, as far as the page reads it. */
interface Core {
  overview: () => Promise<WorkflowSummary[]>;
}

/**
 * Core's API as the page reaches it, answering as `core` says, and what
 * the page asked of it, by name: anything else it asks is refused.
 */
const sessionOf = (core: Core) => {
  const asked: string[] = [];
  const answers: Record<string, Record<string, unknown>> = {
    workflows: { overview: core.overview },
  };
  const area = (name: string): object =>
    new Proxy(answers[name] ?? {}, {
      get: (methods, key) => {
        asked.push(`${name}.${String(key)}`);
        const method: unknown = Reflect.get(methods, key);
        return (
          method ??
          (async () => await Promise.reject(new Error("Not read here.")))
        );
      },
    });
  const session = new Proxy({}, { get: (_session, key) => area(String(key)) });
  return { session, asked };
};

/** The tab's connection to a core that answers as `session` says. */
const connectionTo = (
  session: object
): Pick<CoreConnection, "withSession"> => ({
  withSession: async (read) =>
    // SAFETY: a stand-in for the parts of core's API the page reads.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    await read(session as never),
});

/** What the page asks of core, by name, reading its rows for `admin` or not. */
const asksOf = async (admin: boolean) => {
  const { session, asked } = sessionOf({
    overview: async () =>
      await Promise.resolve([
        workflow("Archive", { paused: true }),
        workflow("Intake", { triggers: null, role: "user" }),
      ]),
  });
  const read = await readOverview(connectionTo(session), { admin });
  return { state: read.state, asked };
};

const overviewOf = async (core: Core, admin = false) =>
  await readOverview(connectionTo(sessionOf(core).session), { admin });

/** The rows read, as `name: phase`, in the page's order. */
const phasesOf = async (core: Core, admin = false): Promise<string[]> => {
  const read = await overviewOf(core, admin);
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

  it("never runs while paused or while nothing can start it, and needs only an admin where a trigger waits for one", () => {
    expect([
      phaseOf({ live: true, ...quiet, paused: true }),
      phaseOf({ live: true, ...quiet, blocked: "waiting" }),
      phaseOf({ live: true, ...quiet, blocked: "waiting", admin: true }),
      phaseOf({ live: true, ...quiet, blocked: "refused", admin: true }),
    ]).toStrictEqual(["building", "building", "needsYou", "building"]);
  });
});

/** An enabled email trigger whose start an admin allowed, changed by `change`. */
const trigger = (change: Partial<WorkflowTrigger> = {}): WorkflowTrigger => ({
  id: "trigger",
  kind: "email",
  owner: "owner",
  workflowId: "id-intake",
  principal: "owner",
  enabled: true,
  createdAt: "2026-10-08T09:00:00.000Z",
  config: null,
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

describe(workflowBlock, () => {
  it("is nothing while one of its enabled triggers can start it, or it has none", () => {
    expect([
      workflowBlock([]),
      workflowBlock([trigger()]),
      workflowBlock([trigger({ start: "requested" }), trigger()]),
      workflowBlock([trigger({ start: "requested", enabled: false })]),
    ]).toStrictEqual([null, null, null, null]);
  });

  it("waits for an admin only where a request waits: refused where an admin took it back, it holds none, it stopped or its source is gone", () => {
    expect(
      [
        trigger({ start: "requested" }),
        trigger({ start: "revoked" }),
        trigger({ start: null }),
        trigger({ stopped: true }),
      ].map((one) => workflowBlock([one])?.why)
    ).toStrictEqual(["waiting", "refused", "refused", "refused"]);
  });

  it("names the trigger an admin could allow, before one refused", () => {
    expect(
      workflowBlock([
        trigger({ start: "revoked" }),
        trigger({ kind: "schedule", start: "requested" }),
      ])
    ).toStrictEqual({ kind: "schedule", why: "waiting" });
  });
});

/** An enabled email trigger as a workflow's listing carries it, allowed, changed by `change`. */
const enabled = (change: Partial<ListedTrigger>): ListedTrigger => ({
  kind: "email",
  config: null,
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

  it("come from one ask of core, its overview, for an admin as for anyone", async () => {
    expect([await asksOf(false), await asksOf(true)]).toStrictEqual([
      { state: "ready", asked: ["workflows.overview"] },
      { state: "ready", asked: ["workflows.overview"] },
    ]);
  });

  it("carries what core says of each: the name people see, its owner, its process, whether it is paused (and so not running), and its runs this week once it ran", async () => {
    const read = await overviewOf({
      overview: async () =>
        await Promise.resolve([
          workflow("intake", {
            title: "Intake",
            process: "o2c",
            paused: true,
            triggers: null,
            role: "user",
          }),
          workflow("Planned", {
            lastRun: null,
            handled: 0,
            version: null,
            owner: { userId: "owner", name: null },
          }),
        ]),
    });

    expect(read.state === "ready" ? read.data : read.state).toStrictEqual([
      {
        id: "id-intake",
        name: "Intake",
        phase: "building",
        paused: true,
        blocked: null,
        triggers: null,
        role: "user",
        process: "o2c",
        owner: "Ada Lovelace",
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
        triggers: [],
        role: "builder",
        process: null,
        owner: null,
        runs: null,
        version: null,
        waiting: 0,
        failed: 0,
        lastRun: null,
      },
    ]);
  });

  it("carry what starts each, and stand blocked where none of it can, needing an admin reading them where a trigger waits for one", async () => {
    const core: Core = {
      overview: async () =>
        await Promise.resolve([
          workflow("Archive", {
            triggers: [
              enabled({
                kind: "schedule",
                nextAt: "2030-01-07T08:00:00.000Z",
              }),
            ],
          }),
          workflow("Intake", {
            triggers: [
              enabled({ start: "revoked" }),
              enabled({ config: { name: "intake" }, start: "requested" }),
            ],
          }),
          workflow("Ledger", { triggers: [] }),
          workflow("Refunds", { triggers: null }),
        ]),
    };

    const read = await overviewOf(core, true);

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
      toUser: await phasesOf(core),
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
      toUser: [
        "Archive: running",
        "Ledger: running",
        "Refunds: running",
        "Intake: building",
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
});
