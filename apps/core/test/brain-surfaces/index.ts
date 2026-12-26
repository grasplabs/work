/**
 * Every way into the Brain, as the leak harness probes it
 * (brain-leaks.test.ts). A probe calls one surface every way it can
 * answer as a reader who may not read the marked sources: finding
 * something, finding nothing, refusing. It returns all that came back; the
 * harness looks for the markers in that, in the logs written meanwhile and
 * in what reached a model, and holds each answer to what the reader asked
 * only of hidden sources to the answer to words nothing holds.
 *
 * One registry, `brainSurfaces`, names each way in: a module (or the
 * store's class) and its probes, one per member, from the file here of
 * its name: an export of core's `brain/index.ts` (core.ts, and core-*.ts
 * for some of them), of `instruction-files.ts` (the rules over the
 * instruction files brain/index.ts names) or of `brain/code-recall.ts`
 * (code's recall); a public method of the Brain's store (its contract, and
 * anything else a holder of its namespace could call: store.ts, and
 * store-*.ts for some); or a method of an RPC the signed-in person calls
 * (`session.brainSources`). The other files hold what several of these
 * probe with, probe.ts first.
 *
 * A member without a probe fails the type check and the harness; a module
 * of core that imports brain/index.ts fails lint unless brain-modules.ts
 * names its surface here. A new member is one more probe in its list; a
 * new module is its list, its entry in the registry and its line in
 * brain-modules.ts. A probe:
 *
 * - one that answers about a single item probes it with `hiddenVersions`;
 * - one with no reader (an overview, a step the clock runs) ignores the
 *   reader: what it returns, logs or sends a model must hold no marker in
 *   any pass.
 */

import { DurableObject } from "cloudflare:workers";

import * as appWrites from "../../src/brain/app-write-gate.ts";
import * as codeRecall from "../../src/brain/code-recall.ts";
import * as coreBrain from "../../src/brain/index.ts";
import { BrainMemoriesRpc } from "../../src/brain/memories-rpc.ts";
import * as brainMemories from "../../src/brain/memory-actions.ts";
import * as brainSkills from "../../src/brain/skill-selection.ts";
import { BrainSourcesRpc } from "../../src/brain/sources-rpc.ts";
import { BrainStore } from "../../src/brain/store.ts";
import * as instructionFiles from "../../src/instruction-files.ts";
import * as skillShares from "../../src/skill-shares.ts";
import { appWriteProbes } from "./app-writes.ts";
import { coreCodeEntities } from "./core-code-entities.ts";
import { coreAppWrites } from "./core-code-writes.ts";
import { corePersonMemories } from "./core-memories.ts";
import { coreProbes } from "./core.ts";
import { instructionProbes } from "./instructions.ts";
import { memoriesRpcProbes } from "./memories-rpc.ts";
import { memoriesProbes } from "./memories.ts";
import type { Probe } from "./probe.ts";
import { recallProbes } from "./recall.ts";
import { shareProbes } from "./shares.ts";
import { skillProbes } from "./skills.ts";
import { sourcesProbes } from "./sources.ts";
import { storeProbes } from "./store.ts";

/** One way into the Brain: a module, or the store's class, and its probes. */
interface Surface {
  name: string;
  module: object;
  probes: Readonly<Record<string, Probe>>;
}

/**
 * Every way into the Brain the harness probes, each member of each by its
 * probe. Its names are the ones brain-modules.ts gives the modules
 * of core that import brain/index.ts.
 */
export const brainSurfaces = [
  {
    name: "core",
    module: coreBrain,
    probes: {
      ...coreProbes,
      ...corePersonMemories,
      ...coreCodeEntities,
      ...coreAppWrites,
    },
  },
  { name: "instructions", module: instructionFiles, probes: instructionProbes },
  { name: "skills", module: brainSkills, probes: skillProbes },
  { name: "recall", module: codeRecall, probes: recallProbes },
  { name: "store", module: BrainStore, probes: storeProbes },
  { name: "sources", module: BrainSourcesRpc, probes: sourcesProbes },
  { name: "shares", module: skillShares, probes: shareProbes },
  { name: "memories", module: brainMemories, probes: memoriesProbes },
  { name: "memoriesRpc", module: BrainMemoriesRpc, probes: memoriesRpcProbes },
  { name: "appWrites", module: appWrites, probes: appWriteProbes },
] as const satisfies readonly Surface[];

/**
 * A surface's members: a module's exports, or a class's public methods,
 * its own and any it inherits, up to the Durable Object base class.
 */
export const membersOf = (module: object): string[] => {
  if (typeof module !== "function") {
    return Object.keys(module);
  }
  const names = new Set<string>();
  for (
    let prototype: unknown = module.prototype;
    prototype !== DurableObject.prototype &&
    prototype !== Object.prototype &&
    typeof prototype === "object" &&
    prototype !== null;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    for (const name of Object.getOwnPropertyNames(prototype)) {
      names.add(name);
    }
  }
  names.delete("constructor");
  // The runtime's own handler, which no caller reaches over RPC.
  names.delete("alarm");
  return [...names];
};
