import { env } from "cloudflare:workers";

import * as coreBrain from "../../src/brain/index.ts";
import * as brainMemories from "../../src/brain/memory-actions.ts";
import { memoryPageProbes, corePageCalls } from "./memory-pages.ts";
import { memorySharingProbes } from "./memory-sharing.ts";
import { personMemoryProbes } from "./person-memories.ts";
import { unchecked } from "./probe.ts";
import type { Probe } from "./probe.ts";

// Probes of core's brain/memory-actions.ts.

/** The person themselves, as brain/memory-actions.ts takes a caller. */
const personCaller = (personId: string): brainMemories.MemoryCaller => ({
  person: personId,
  actor: { type: "person", userId: personId },
});

/** One probe per export of core's brain/memory-actions.ts, as the person. */
export const memoriesProbes = (() => {
  const probes = personMemoryProbes({
    remember: async (personId, remembered) =>
      await brainMemories.rememberFor(
        env,
        personCaller(personId),
        unchecked(remembered)
      ),
    forget: async (personId, memory) =>
      await brainMemories.forgetFor(env, personCaller(personId), memory),
  });
  // The callers' confirmation and correction, audited: what core's
  // functions answer, as the page's probes ask them.
  const page = memoryPageProbes({
    ...corePageCalls,
    confirm: async (personId, memory) =>
      await brainMemories.confirmFor(env, personCaller(personId), memory),
    correct: async (personId, correction) =>
      await brainMemories.correctFor(env, personCaller(personId), correction),
    remember: async (personId, adding) =>
      await brainMemories.addFor(env, personCaller(personId), adding),
  });
  const shares = memorySharingProbes({
    publish: async (personId, share) =>
      await brainMemories.publishFor(
        env,
        personCaller(personId),
        unchecked(share)
      ),
    unpublish: async (personId, memory) =>
      await brainMemories.unpublishFor(
        env,
        personCaller(personId),
        unchecked(memory)
      ),
    // Not the callers': reads, through core's own functions.
    shared: async (personId, after) =>
      await coreBrain.sharedAs(env, personId, after),
    shareAudiences: async (personId) =>
      await coreBrain.shareAudiencesAs(env, personId),
  });
  return {
    rememberFor: probes.remember,
    forgetFor: probes.forget,
    confirmFor: page.confirm,
    correctFor: page.correct,
    addFor: page.remember,
    publishFor: shares.publish,
    unpublishFor: shares.unpublish,
  };
})() satisfies Record<keyof typeof brainMemories, Probe>;
