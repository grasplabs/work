import { ClockObject } from "@grasp-os/workerflow/clock";
import type { ClockRegistration, ClockTask } from "@grasp-os/workerflow/clock";

import { inJurisdiction, objectEnv } from "../platform/durable-objects.ts";
import { pumpConnectorEvents } from "../workflows/connector-events.ts";
import { repairResourceStarts } from "../workflows/resource-run-starts.ts";
import { repairResourceTerminations } from "../workflows/resource-run-stops.ts";
import { startDueScheduleTriggers } from "../workflows/schedule-triggers.ts";
import { repairWakes } from "../workflows/wakes.ts";
import { report } from "./start.ts";

/** Each queue owns one alarm and one D1 allowance. Its backlog lives in D1. */
export const workflowTasks: readonly ClockTask<Env>[] = [
  // Independent schedule triggers' due occurrences
  // (src/workflows/schedule-triggers.ts).
  {
    name: "workflows.schedule_triggers",
    period: "minute",
    run: startDueScheduleTriggers,
  },
  {
    name: "workflows.resource_starts",
    period: "minute",
    run: repairResourceStarts,
  },
  {
    name: "workflows.resource_terminations",
    period: "minute",
    run: repairResourceTerminations,
  },
  {
    name: "workflows.wakes",
    period: "minute",
    run: repairWakes,
  },
  {
    name: "workflows.connector_events",
    period: "minute",
    run: pumpConnectorEvents,
    runSooner: async (env, at) => await pumpConnectorEvents(env, at, true),
  },
];

export const workflowClocks = (env: Env, parent: DurableObjectId) => {
  const clocks = inJurisdiction(env, env.WORKFLOW_CLOCKS);
  return workflowTasks.map(({ name }) => ({
    name,
    stub: clocks.getByName(`${parent.toString()}:${name}`),
  }));
};

/** An alarm can wake a fresh instance without the name used to get its stub. */
export class WorkflowClock extends ClockObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, objectEnv(env, ctx));
    const queue = ctx.storage.kv.get<string>("workflowQueue");
    this.clockTasks = workflowTasks.filter(({ name }) => name === queue);
  }

  protected report = report;
  protected clockTasks: readonly ClockTask<Env>[];

  override async ensure(): Promise<void> {
    if (this.clockTasks.length === 0) {
      throw new Error("Unassigned workflow clock");
    }
    await super.ensure();
  }

  async ensureQueue(name: string): Promise<ClockRegistration> {
    const task = workflowTasks.find((queue) => queue.name === name);
    if (
      !task ||
      (this.clockTasks.length > 0 && this.clockTasks[0]?.name !== name)
    ) {
      throw new Error("Unknown workflow clock");
    }
    if (this.clockTasks.length === 0) {
      this.ctx.storage.kv.put("workflowQueue", name);
      this.clockTasks = [task];
    }
    return await this.ensureRegistered();
  }

  override async alarm(): Promise<void> {
    if (this.clockTasks.length > 0) {
      await super.alarm();
    }
  }
}
