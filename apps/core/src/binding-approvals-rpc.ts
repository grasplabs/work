import type {
  AppBindingsReview,
  BindingApproval,
  BindingApprovalInput,
  BindingApprovalsApi,
  BindingSubject,
  ServedAsks,
  ListedBindingApproval,
  PendingBindings,
} from "@grasp-os/shared/binding-approvals";

import {
  approveBinding,
  listBindings,
  revokeBinding,
} from "./binding-approvals.ts";
import { pendingBindings, pendingBindingsOf } from "./binding-requests.ts";
import { workflowAsks } from "./decision-asks.ts";
import { reviewAppBindings } from "./resource-bindings.ts";
import { CoreRpcTarget } from "./rpc/rpc-target.ts";
import { withPerson } from "./rpc/session-check.ts";
import type { SessionCheck } from "./rpc/session-check.ts";

/**
 * A signed-in person's `bindingApprovals`, for Apps and workflows alike.
 * Each method takes what the client sent as it is: the binding functions
 * validate it, and check the person's role, on every call.
 */
export class BindingApprovalsRpc
  extends CoreRpcTarget
  implements BindingApprovalsApi
{
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async approve(
    subject: BindingSubject,
    approval: BindingApprovalInput
  ): Promise<BindingApproval> {
    return await withPerson(
      this.#check,
      async (person) =>
        await approveBinding(this.#env, person, subject, approval)
    );
  }

  async revoke(subject: BindingSubject, approval: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await revokeBinding(this.#env, person, subject, approval);
    });
  }

  async list(subject: BindingSubject): Promise<ListedBindingApproval[]> {
    return await withPerson(
      this.#check,
      async (person) => await listBindings(this.#env, person, subject)
    );
  }

  async pending(): Promise<PendingBindings[]> {
    return await withPerson(
      this.#check,
      async (person) => await pendingBindings(this.#env, person)
    );
  }

  async pendingOf(subject: BindingSubject): Promise<PendingBindings[]> {
    return await withPerson(
      this.#check,
      async (person) => await pendingBindingsOf(this.#env, person, subject)
    );
  }

  async review(app: string): Promise<AppBindingsReview> {
    return await withPerson(
      this.#check,
      async (person) => await reviewAppBindings(this.#env, person, app)
    );
  }

  async asks(workflow: string): Promise<ServedAsks[]> {
    return await withPerson(
      this.#check,
      async (person) => await workflowAsks(this.#env, person, workflow)
    );
  }
}
