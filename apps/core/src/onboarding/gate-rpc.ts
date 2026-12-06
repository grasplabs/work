import type {
  GateView,
  OnboardingGateApi,
} from "@grasp-os/shared/onboarding-gate";
import { requireAdmin } from "@grasp-os/shared/roles";

import { CoreRpcTarget } from "../rpc-target.ts";
import { withPerson } from "../session-check.ts";
import type { SessionCheck } from "../session-check.ts";
import { gateView } from "./gate.ts";
import { onboardingStore } from "./store-stub.ts";

// The gate over `/rpc` (gate.ts): the company's admin sees where it stands
// and how much Grasp knows. Grasp's staff close it, give the go and set
// how much is enough from Grasp's admin (admin-command.ts).

/** The deployment's gate, for its admin to read. */
export class OnboardingGateRpc
  extends CoreRpcTarget
  implements OnboardingGateApi
{
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async view(): Promise<GateView> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      return await this.#view();
    });
  }

  async #view(): Promise<GateView> {
    const onboarding = await onboardingStore(this.#env).view();
    return await gateView(this.#env, onboarding);
  }
}
