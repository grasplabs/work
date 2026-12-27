import { log } from "@grasp-os/shared/log";

import { eraseSource, removeSharedSources } from "../brain/index.ts";
import { arrangeTeams } from "../brain/team-groups.ts";
import { brainTeams } from "../brain/workspace.ts";
import {
  eraseOpportunitiesOn,
  proposerOf,
} from "../opportunities/opportunities.ts";
import { deckMakerOf } from "./opportunity-deck.ts";
import type { FallingSource } from "./sources-fall.ts";
import { Onboarding as OnboardingStore } from "./store.ts";
import type { OnboardingHooks } from "./store.ts";
import { settle } from "./voice.ts";

/**
 * Takes the team claims and drawings `sources` out of use in the shared
 * store, a batch at a time (throwing when the Brain can't), then erases each, so
 * the Brain's ledger keeps it out after a restore of the store from
 * before. An erasure that fails is left owed, for core's clock: the source
 * is out of use already. The sources erased.
 */
const takeOut = async (
  env: Env,
  sources: readonly FallingSource[],
  beforeBatch: (batch: readonly FallingSource[]) => () => void
): Promise<FallingSource[]> => {
  await removeSharedSources(env, sources, beforeBatch);
  const erased: FallingSource[] = [];
  for (const source of sources) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
      await eraseSource(env, {
        source,
        readers: { kind: "members" },
        reason: "deleted",
      });
      // What an opportunity keeps of a drawing goes with it (GRA-1750): if
      // this fails, the drawing stays owed, and core's clock erases both.
      if (source.producer === "drawing") {
        // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
        await eraseOpportunitiesOn(env, source.id);
      }
      erased.push(source);
    } catch (error) {
      log.error("onboarding.brain_erasure_failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  return erased;
};

/**
 * What the store is given for what it can't import, through core's
 * modules, which import the store back (store.ts `OnboardingHooks`):
 * taking team claims and drawings that stop standing out of use in the
 * shared store before the change that drops them commits (GRA-1946,
 * GRA-1748, the store's `#fallenFirst`), asking what Grasp proposes for
 * its routines (`proposerOf`, GRA-1750), arranging the Brain's teams into
 * regions (`arrangeTeams`, GRA-1993), and putting the opportunity deck
 * together (`deckMakerOf`). They read the store back as well, with `own`,
 * the env of the object's own work, in which it is the object itself: made
 * here, apart from the object's constructor, so no other env reaches them.
 */
const hooksOf = (own: Env): OnboardingHooks => ({
  removeFallen: async (sources, beforeBatch) =>
    await takeOut(own, sources, beforeBatch),
  proposer: proposerOf(own),
  arrange: async () => {
    await arrangeTeams(own, async () => await brainTeams(own));
  },
  makeDeck: deckMakerOf(own),
  settleConversation: async (who, held, now) => {
    await settle(own, who, [held], now);
  },
});

/** The onboarding's object as the Worker runs it (the `Onboarding` class its binding names): the store, with its hooks (`hooksOf`). */
export class Onboarding extends OnboardingStore {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, hooksOf);
  }
}
