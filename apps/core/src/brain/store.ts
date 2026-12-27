import { BrainStore as Store } from "@grasp-os/brain/store";
import type { AlarmHost } from "@grasp-os/brain/store";
import { graspVocabulary } from "@grasp-os/shared/brain-code";

import { objectEnv } from "../platform/durable-objects.ts";
import { proposalRunsFor } from "../skills/proposals.ts";
import {
  alarmHostOf,
  personalSourceAccess,
  shippedSkillsPrefix,
} from "./index.ts";
import { recordAccess } from "./record-access.ts";

/**
 * The Brain's store (@grasp-os/brain), as core registers it: a
 * person's own store works its queue on its own alarm with core's model
 * gateway and embedders, picks the runs a skill's draft is drawn from
 * as it runs (skills/proposals.ts `proposalRunsFor`), and tells core its
 * health as each tick ends (work.ts `alarmHostOf`). Core's clock ticks the
 * shared store (`workBrain`). The class's name stays the package's:
 * class names of Durable Objects are for good.
 */
export class BrainStore extends Store {
  protected override readonly vocabulary = graspVocabulary;
  protected override readonly builtInSkillPrefix = shippedSkillsPrefix;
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

  // A field, as the store's: no caller reaches it over RPC.
  protected override readonly alarmHost = async (): Promise<AlarmHost> =>
    await alarmHostOf(
      this.#env,
      this.ctx.id.name,
      async (person, subject) =>
        await proposalRunsFor(this.#env, person, subject)
    );
}
