import { entityIdSchema, memoryIdSchema } from "@grasp-os/brain/contract";
import type {
  Pack,
  PackItem,
  PackMemory,
  RecallRequest,
} from "@grasp-os/brain/contract";
import { brainCatalog } from "@grasp-os/runtime/brain";
import { z } from "zod";

import type { SourceRef, SourceVersionRef } from "./source-keys.ts";
import type { Said } from "./sources.ts";

/** A question as the Brain takes one (`recallRequestSchema`). */
export const questionSchema = brainCatalog.recall.input.shape.question;

/**
 * What to recall: the question, the pack's budget, whether to read the
 * person's own store too, and the moment as of.
 */
export interface Recall {
  question: string;
  /** Its vector, where another search of the same question asks for it too (`meaningOf`). */
  meaning?: Promise<Pick<RecallRequest, "meaning" | "withoutMeaning">>;
  budget: { tokens: number };
  /** Limit the search to memories, leaving the full budget for them. */
  only?: "memories";
  /**
   * Whether the pack may hold what only this person may read, from their
   * own store: only where the answer reaches them alone (their own chat,
   * in Grasp or their direct message on a chat app, in a turn they
   * started). Apps, workflows and the
   * SDK pass `false`, so what is theirs alone never reaches App data or
   * anyone else; then their own store is never addressed.
   */
  personal: boolean;
  /**
   * Whether it reads only what everyone in the company may read: as no
   * person and no team, so neither the person's own content nor any
   * team's is found (`personal` is then ignored). Apps' and workflows'
   * recall (brain/code-recall.ts) does: what code is handed may end up where
   * any member reads it, so it holds nothing a member couldn't.
   */
  company?: boolean;
  /**
   * With `company`, the teams it reads beyond the company too: of these
   * (an App's grant's, brain/code-recall.ts), those the person is in now, so
   * never wider than the grant, nor than the person. None when absent.
   */
  teams?: readonly string[];
  /**
   * Read each source as it was at this moment, to the millisecond and
   * including it: a version added at it counts. A caller who means "on
   * that day" passes the day's last millisecond in the time zone they
   * mean (for 14 March 2026 in Amsterdam, 2026-03-14T23:59:59.999+01:00),
   * not its midnight, which leaves out what was added that day. Each
   * source answers with its newest version added by then that still
   * exists, if the reader may read it: once a later version is erased, a
   * moment when it was current answers with the one before it. For the
   * moments a version the reader may not read was current, the source
   * answers nothing, so stepping `asOf` shows when such a version was
   * added and replaced; its existence shows in the version numbers
   * already. As of a moment, recall is by words and exact parts alone,
   * never by meaning: vectors are kept for current versions only.
   */
  asOf?: Date;
}

/** The SDK request with its ISO date-time converted to a Date. */
export const codeRecallOf = (
  input: unknown
): Omit<Recall, "personal"> | undefined => {
  const parsed = brainCatalog.recall.input.safeParse(input);
  if (!parsed.success) {
    return undefined;
  }
  const { question, budget, asOf } = parsed.data;
  return {
    question,
    budget,
    ...(asOf === undefined ? {} : { asOf: new Date(asOf) }),
  };
};

/** An item of a pack, citing its source as its producer named it. */
export interface RecalledItem extends Omit<PackItem, "source"> {
  source: SourceRef;
}

/**
 * Which store a memory is in: the person's own (theirs alone), or the
 * shared one. A memory's id is its store's own, so it is named with it
 * (`StoredMemoryPlace`).
 */
export const memoryStoreSchema = z.enum(["own", "shared"]);

export type MemoryStore = z.infer<typeof memoryStoreSchema>;

/**
 * Whose word a memory is, as the person recalling it reads it: its
 * speaker, as a producer said it (`Said`'s `by`) or a writer wrote it, by
 * the same kinds (`person`, `outside`, `agent`, `system`), and `you` when
 * the person is the reader themself. One notion of whose word, for a
 * memory drawn from a source and one written alike.
 */
export type MemorySaid = Said["by"]["kind"] | "you";

/**
 * A memory of a pack, citing its source as its producer named it, the
 * store it is in, and whose word it is (`MemorySaid`).
 */
export interface RecalledMemory extends Omit<PackMemory, "source"> {
  store: MemoryStore;
  source: SourceVersionRef | null;
  said: MemorySaid;
}

/** Whose word `memory` is, as `personId` reads it (`MemorySaid`). */
export const saidOf = (
  { speaker }: PackMemory,
  personId: string
): MemorySaid => {
  switch (speaker.kind) {
    case "internal": {
      return speaker.person === personId ? "you" : "person";
    }
    case "outside":
    case "agent":
    case "system": {
      return speaker.kind;
    }
    default: {
      throw new Error("Unknown speaker");
    }
  }
};

/** A pack, as recall answers (`recallAs`): passages and memories. */
export interface RecalledPack extends Omit<Pack, "items" | "memories"> {
  items: RecalledItem[];
  memories: RecalledMemory[];
}

/**
 * A pack of passages alone (`recallPassagesAs`): what code recalls
 * (brain/code-recall.ts) until it carries memories with its own checks.
 */
export interface RecalledPassages {
  items: RecalledItem[];
  notFound: string[];
  truncated: boolean;
}

/** A memory, by its store and id, as one string. */
export const memoryKeyOf = ({ store, memory }: StoredMemoryPlace): string =>
  JSON.stringify([store, memory]);

/** One placement a run depends on. A reader can see both a company
 * card and the same memory linked to a different card by a team. */
export const pinnedPlacementKey = (
  ref: StoredMemoryPlace,
  placement: Pick<PackMemory, "about" | "object">
) => JSON.stringify([memoryKeyOf(ref), placement.about, placement.object]);

export const memoryRefSchema = z.strictObject({
  store: memoryStoreSchema,
  entity: entityIdSchema,
  memory: memoryIdSchema,
});

/** A memory, by its store and id, with the entity it is about. */
export type StoredMemoryRef = z.infer<typeof memoryRefSchema>;

export const memoryPlaceSchema = memoryRefSchema.omit({ entity: true });

/** A memory, by its store and id. */
export type StoredMemoryPlace = z.infer<typeof memoryPlaceSchema>;
