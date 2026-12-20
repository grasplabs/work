import { BrainStore as Store } from "@grasp-os/brain/store";
import type { AlarmHost } from "@grasp-os/brain/store";

import { recordAccess } from "./brain-record-access.ts";
import type { TurnFinding } from "./brain.ts";
import { alarmHostOf, personalSourceAccess, sharedForTurn } from "./brain.ts";
import { objectEnv } from "./durable-objects.ts";
import { proposalRunsFor } from "./skill-proposals.ts";

type FindRequest = Parameters<Store["find"]>[0];

/**
 * The Brain's store (@grasp-os/brain), as core registers it: a
 * person's own store works its queue on its own alarm with core's model
 * gateway and embedders, picks the runs a skill's draft is drawn from
 * as it runs (skill-proposals.ts `proposalRunsFor`), and tells core its
 * health as each tick ends (brain.ts `alarmHostOf`). The shared store is ticked by core's
 * clock instead (`workBrain`). The class's name stays the package's:
 * class names of Durable Objects are for good.
 */
export class BrainStore extends Store {
  readonly #env: Env;
  protected override readonly sharedAccess: ReturnType<typeof recordAccess>;
  protected override readonly personalAccess: ReturnType<
    typeof personalSourceAccess
  >;

  constructor(ctx: DurableObjectState, env: Env) {
    const own = objectEnv(env, ctx);
    super(ctx, own);
    this.#env = own;
    this.personalAccess = personalSourceAccess(own);
    this.sharedAccess = recordAccess(own);
  }

  // Check visibility alongside the shared search, inside the same RPC.
  // Only a later pack that loses its last team citation needs another call.
  override async find(
    request: FindRequest,
    company?: FindRequest["reader"]
  ): Promise<TurnFinding> {
    const shared = await super.find(request);
    return company
      ? await sharedForTurn(this, request, company, shared)
      : shared;
  }

  // A field, as the store's: no caller reaches it over RPC.
  protected override readonly alarmHost = async (): Promise<AlarmHost> =>
    await alarmHostOf(
      this.#env,
      this.ctx.id.name,
      async (person, subject) =>
        await proposalRunsFor(this.#env, person, subject)
    );
}
