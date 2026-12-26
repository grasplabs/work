import type {
  DependenciesApi,
  DependencyDecision,
  DependencyRequest,
  DependencyStatus,
  DependencySubjectRef,
} from "@grasp-os/shared/dependencies";

import { CoreRpcTarget } from "../rpc/rpc-target.ts";
import { withPerson } from "../rpc/session-check.ts";
import type { SessionCheck } from "../rpc/session-check.ts";
import { decideDependency, dependencyStatus } from "./requests.ts";

/**
 * A signed-in person's `dependencies`. Every call checks the session
 * first and hands the identity that check returned on, which is checked
 * again for who the person is now.
 */
export class DependenciesRpc extends CoreRpcTarget implements DependenciesApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async status(subject: DependencySubjectRef): Promise<DependencyStatus> {
    return await withPerson(
      this.#check,
      async (by) => await dependencyStatus(this.#env, by, subject)
    );
  }

  async decide(
    request: string,
    decision: DependencyDecision
  ): Promise<DependencyRequest> {
    return await withPerson(
      this.#check,
      async (by) => await decideDependency(this.#env, by, request, decision)
    );
  }
}
