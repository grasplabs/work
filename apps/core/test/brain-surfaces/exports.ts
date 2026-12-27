import { env } from "cloudflare:workers";

import * as coreBrain from "../../src/brain/index.ts";
import { markedText } from "./asked.ts";
import type { Probing } from "./probe.ts";
import { stranger } from "./probe.ts";
import { store, missingSource, personalStore } from "./store-access.ts";
import { quietModel, noEmbedders, noHandOvers } from "./ticks.ts";

// Exports (GRA-1755). A company's export holds what the company holds,
// markers among them, by design: it is for an admin, and core's route
// lets no one else ask for it (brain/export-routes.ts), so no probe reads
// its files. Probes ask of it only what answers no content, and a
// person's own store refuses the company's export and every restore call.
//
// A person's own export (GRA-1839) is theirs alone to read: the reader's
// own is written and read whole (it must hold no marker), and someone
// else's, holding every marker, answers the reader exactly as an export
// no one started.

/**
 * Ticks the shared store until its export `id` is no longer being written:
 * at most 5 ticks, then fails.
 */
const exportSettled = async (id: string): Promise<void> => {
  for (let ticks = 0; ticks < 5; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    await store().work({
      ask: quietModel,
      at: new Date(),
      embedders: noEmbedders,
      handOvers: noHandOvers,
      contextTokens: null,
    });
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    const status = await store().exportStatus({ id });
    if (status?.state !== "writing") {
      return;
    }
  }
  throw new Error("An export was still being written after 5 ticks");
};

/**
 * The company's export, written, holding every marker (someone else's
 * source among it). It is for an admin (core's route checks): no probe
 * reads its files, only asks of it what answers no content.
 */
export const companyExport = async ({ markers }: Probing): Promise<string> => {
  await coreBrain.addSource(env, {
    source: missingSource(),
    change: crypto.randomUUID(),
    text: markedText(markers),
    readers: { kind: "team", teamId: crypto.randomUUID() },
  });
  const { id } = await coreBrain.startBrainExport(env);
  await exportSettled(id);
  return id;
};

/**
 * Ticks `person`'s own store until its export `id` is no longer being
 * written: at most 5 ticks, then fails.
 */
export const ownExportSettled = async (
  person: string,
  id: string
): Promise<void> => {
  for (let ticks = 0; ticks < 5; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    await personalStore(person).work({
      ask: quietModel,
      at: new Date(),
      embedders: noEmbedders,
      handOvers: noHandOvers,
      contextTokens: null,
    });
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    const status = await personalStore(person).ownExport({ person });
    if (status?.id === id && status.state !== "writing") {
      return;
    }
  }
  throw new Error("An own export was still being written after 5 ticks");
};

/** Someone else's own export, written, holding every marker: its id. */
export const strangersExport = async ({
  markers,
}: Probing): Promise<string> => {
  const person = stranger();
  await personalStore(person).addSource({
    source: `upload:${crypto.randomUUID()}`,
    change: crypto.randomUUID(),
    text: markedText(markers),
    access: { kind: "owner", person },
  });
  const { id } = await personalStore(person).startOwnExport({
    person,
    deployment: "test",
  });
  await ownExportSettled(person, id);
  return id;
};
