import type { ConnectionEvent } from "@grasp-os/shared/connect";
import type {
  CreatedWorkflowTrigger,
  TriggerArrival,
  WorkflowTrigger,
  WorkflowTriggersApi,
} from "@grasp-os/shared/workflow-triggers";

import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import {
  createTriggerResource,
  deleteTriggerResource,
  listConnectionEvents,
  listWorkflowTriggers,
  setTriggerEnabled,
  triggerArrivals,
  updateTriggerResource,
  workflowTrigger,
} from "./trigger-resources.ts";

/**
 * A signed-in person's `workflowResources.triggers` (trigger-resources.ts,
 * where who may do what is decided: each call checks it there).
 */
export class WorkflowTriggersRpc
  extends CoreRpcTarget
  implements WorkflowTriggersApi
{
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async list(workflowId: string): Promise<WorkflowTrigger[]> {
    return await withPerson(
      this.#check,
      async (person) =>
        await listWorkflowTriggers(this.#env, person, workflowId)
    );
  }

  async arrivals(id: string): Promise<TriggerArrival[]> {
    return await withPerson(
      this.#check,
      async (person) => await triggerArrivals(this.#env, person, id)
    );
  }

  async connectionEvents(
    workflowId: string,
    connectionId: string
  ): Promise<ConnectionEvent[]> {
    return await withPerson(
      this.#check,
      async (person) =>
        await listConnectionEvents(this.#env, person, workflowId, connectionId)
    );
  }

  async create(input: unknown): Promise<CreatedWorkflowTrigger> {
    return await withPerson(this.#check, async (person) => {
      const { id } = await createTriggerResource(this.#env, person, input);
      return await workflowTrigger(this.#env, person, id);
    });
  }

  async update(id: string, config: unknown): Promise<WorkflowTrigger> {
    return await withPerson(this.#check, async (person) => {
      await updateTriggerResource(this.#env, person, id, config);
      return await workflowTrigger(this.#env, person, id);
    });
  }

  async setEnabled(id: string, enabled: boolean): Promise<WorkflowTrigger> {
    return await withPerson(this.#check, async (person) => {
      await setTriggerEnabled(this.#env, person, id, enabled);
      return await workflowTrigger(this.#env, person, id);
    });
  }

  async delete(id: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await deleteTriggerResource(this.#env, person, id);
    });
  }
}
