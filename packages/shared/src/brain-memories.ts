import { z } from "zod";

import type { EntityKind as BrainEntityKind } from "./brain-code.ts";
import type { BrainSourceProducer } from "./brain-sources.ts";
import { defineErrorFamily } from "./errors.ts";

// What the Brain keeps of what a person says in their own chat (core's
// agent-remember.ts): the chat shows a notice of each memory saved, and
// the person can undo it there, which retires the memory: it stops being
// used, and stays as history.

/**
 * A memory the agent saved in a person's own chat, as the chat shows it:
 * its id, to undo it, and what it says, in the person's own words.
 */
export const chatSavedMemorySchema = z.strictObject({
  memory: z.uuid(),
  /**
   * What kind it is: a fact or a decision, or how Grasp should act for
   * them (a preference or an instruction), which the notice says.
   */
  type: z.enum(["fact", "decision", "preference", "instruction"]),
  statement: z.string().min(1),
  /** The value it holds of its attribute, when it has one. */
  value: z.string().min(1).optional(),
  /** Who or what it is about, by name, when it isn't the person themselves. */
  about: z.string().min(1).optional(),
  /** What each earlier memory of theirs it replaced says, when it replaced any. */
  replaced: z.array(z.string().min(1)).min(1).optional(),
});
export type ChatSavedMemory = z.infer<typeof chatSavedMemorySchema>;

/**
 * What a change of a memory did. Undoing a saved one: `done`, also for one
 * undone before or one a later save had replaced; `nothing` alike for
 * none (an erased one included), another's, or an expired one. Confirming
 * one: `done`, or `nothing` alike for none, one they may not read, or one
 * no longer current.
 */
export type BrainMemoryOutcome = "done" | "nothing";

// The Brain's Memories page (`session.brainMemories`, GRA-1746): the
// entities a person may see, of every kind, as a shelf of cards they can
// search; what the Brain remembers about one, history included, each
// memory with where it came from; the facts sources disagree on; and the
// person's settling of one, correction, or memory of their own. Core answers
// each from what they may read alone, as if nothing else existed. An
// entity and a memory are in one of two stores: the person's own, whose
// content is theirs alone (nobody else sees it, admins included), or the
// shared one; their ids are the store's own, so each is named with its
// store.

export { entityKinds as brainEntityKinds } from "./brain-code.ts";
export type { EntityKind as BrainEntityKind } from "./brain-code.ts";

/** Every attribute a memory can be filed under, of any kind, as the Brain's contract lists them. */
export const brainMemoryAttributes = [
  "account_owner",
  "availability",
  "complaint",
  "contact",
  "contract_end",
  "contract_value",
  "cost",
  "customer",
  "deadline",
  "decision",
  "definition",
  "description",
  "duration",
  "employer",
  "evidence",
  "expertise",
  "feature",
  "frequency",
  "goal",
  "industry",
  "instruction",
  "language",
  "lead",
  "location",
  "manager",
  "member",
  "next_step",
  "owner",
  "owns",
  "preference",
  "price",
  "promise",
  "purpose",
  "renewal_date",
  "requirement",
  "responsibility",
  "role",
  "status",
  "step",
  "supplies",
  "synonym",
  "team",
  "terms",
  "trigger",
  "used_by",
  "uses",
  "variant",
  "wait",
] as const;
export type BrainMemoryAttribute = (typeof brainMemoryAttributes)[number];

/**
 * A store's own place in one of its listings, its times as ISO 8601. Made
 * by core: pass it back as it came.
 */
export type BrainStoreCursor = Readonly<
  Record<string, string | boolean | null>
>;

/** Which store: the person's own (theirs alone), or the shared one. */
export type BrainMemoryStore = "own" | "shared";

/** An entity, by its store and that store's id for it. */
export interface BrainEntityRef {
  store: BrainMemoryStore;
  id: string;
}

/**
 * An entity as the person may see it: its kind and the earliest name they
 * may see, if any. One of their own that a correction made is named live
 * by the shared entity it stands for; `unreadable` when they may no
 * longer read that one (no name is kept for it).
 */
export interface BrainEntityListed {
  entity: BrainEntityRef;
  kind: BrainEntityKind;
  name: string | null;
  unreadable: boolean;
  /**
   * One of their own named by the shared entity it stands for (a
   * correction made it): a name others said, so what is about it is never
   * shared.
   */
  borrowed: boolean;
  /**
   * The shared entity a borrowed one stands for, while they may read it:
   * what Undo saves a forgotten memory about it again about, by `remember`
   * (no name of it is theirs to keep). Absent for every other entity.
   */
  standsFor?: string;
}

/**
 * Where the next page of a listing goes on: in which store, and the
 * store's own place in it (absent: from its start). Made by core: pass it
 * back as it came.
 */
export interface BrainMemoryPageNext {
  store: BrainMemoryStore;
  after?: BrainStoreCursor;
}

/**
 * An entity on the person's shelf of memories, with its card: whether it
 * is the person themselves, how many memories about it are current for
 * them, the first few of those statements, and whether sources disagree
 * on a fact of it that nobody settled yet as they may see it. Core reads
 * each from what they may read alone.
 */
export interface BrainShelfEntity extends BrainEntityListed {
  you: boolean;
  /** How many current memories it holds, as far as its card read (`more` past it). */
  count: number;
  more: boolean;
  preview: string[];
  contested: boolean;
}

/** A page of the shelf, and where the next goes on: null at the last. */
export interface BrainShelfPage {
  entities: BrainShelfEntity[];
  next: BrainMemoryPageNext | null;
}

/** Most characters of a search of the shelf: the Brain's bound on a name. */
export const brainShelfSearchMaxLength = 500;

/** Fewest characters of a search of the shelf: one letter would match nearly everything. */
export const brainShelfSearchMinLength = 2;

/** A memory, as the person may read it. Times are ISO 8601. */
export interface BrainMemoryShown {
  /** Its store and that store's id. */
  store: BrainMemoryStore;
  id: string;
  /** The entity it is about, in the same store. */
  about: string;
  attribute: BrainMemoryAttribute | null;
  /** The entity it relates to, for a relation, with its earliest name they may see. */
  object: { id: string; name: string | null } | null;
  value: string | null;
  type: "fact" | "decision" | "preference" | "instruction";
  statement: string;
  quote: string | null;
  /** The source version it was drawn from; null for someone's own word. */
  source: { source: BrainMemorySourceRef; version: number } | null;
  /** Whether it is the person's own word (they wrote it). */
  yours: boolean;
  learnedAt: string;
  /** When it stopped being believed, as they see it; null while current. */
  endedAt: string | null;
  /** A confirmation they may see (one that settled a disagreement, or their own correction's): when, and whether it was theirs. */
  confirmed: { at: string; byYou: boolean } | null;
  /** When it starts and stops being true, when it says (ISO 8601); null for no such bound. */
  validFrom: string | null;
  validUntil: string | null;
  /** Another source they may read says something else. */
  contested: boolean;
}

/** A source a memory was drawn from, as its producer names it. */
export interface BrainMemorySourceRef {
  producer: BrainSourceProducer;
  id: string;
}

/** A page of what the Brain remembers about an entity, and where the next goes on: null at the last. */
export interface BrainMemoryPage {
  /**
   * The entity as they may see it now, which the page names it by: null
   * alike when there is none and when they may no longer see it.
   */
  entity: BrainEntityListed | null;
  memories: BrainMemoryShown[];
  next: BrainStoreCursor | null;
}

/**
 * A fact sources disagree on: an entity's attribute, and the first of its
 * sides (its current memories) as the Brain gives them; `more` when it
 * has more sides than those, all of them on the entity's own page.
 */
export interface BrainContestedFact {
  about: BrainEntityListed;
  attribute: BrainMemoryAttribute;
  sides: BrainMemoryShown[];
  more: boolean;
}

/** A page of contested facts, and where the next goes on: null at the last. */
export interface BrainContestedPage {
  facts: BrainContestedFact[];
  next: BrainMemoryPageNext | null;
}

/** A memory, by its store and id. */
export interface BrainMemoryPlace {
  store: BrainMemoryStore;
  memory: string;
}

/** A memory, by its store and id, with the entity it is about. */
export interface BrainMemoryRef {
  store: BrainMemoryStore;
  entity: string;
  memory: string;
}

/** Most characters of a correction: the Brain's bound on a memory's value. */
export const brainCorrectionMaxLength = 500;

/** Most characters of a memory the person adds: the Brain's bound on a statement. */
export const brainMemoryStatementMaxLength = 1000;

/**
 * A memory the person adds about an entity they may see, in their own
 * word, for them alone: what it says, and the id of this one add, minted
 * once when they start it, so a retry saves it once. Its type (a fact
 * unless given), and its attribute and value, as a forgotten memory of
 * theirs had them, when the page saves that again (an Undo).
 */
export interface BrainRemembering {
  about: BrainEntityRef;
  /**
   * One of their own as the page showed it, its kind and name, for an
   * Undo: saved about that name when forgetting left nothing of it they
   * may read, so its id no longer finds it. What it saved names the entity
   * it is on, which may be a new one. The name holds no control or
   * direction marks. Of theirs alone: used only for `about` in their own
   * store, and only when that id finds nothing they may see.
   */
  shown?: { kind: BrainEntityKind; name: string };
  statement: string;
  change: string;
  type?: BrainMemoryShown["type"];
  attribute?: BrainMemoryAttribute;
  value?: string;
}

/**
 * What an add saved: the person's own memory, theirs alone, and the
 * entity of their own store it is about; the same again for a retry of
 * it. Null when the entity isn't one they may see, alike for one there
 * isn't.
 */
export type BrainRemembered = { memory: string; entity: string } | null;

/**
 * A correction of a memory: what is right, in the person's own words, and
 * the id of this one correction, minted once when they start it, so a
 * retry saves it once.
 */
export interface BrainCorrection {
  wrong: BrainMemoryRef;
  right: string;
  change: string;
}

/**
 * What a correction saved: the person's own memory, theirs alone; the
 * same again for a retry of it. Null when the memory isn't one they may
 * read, alike for one there isn't.
 */
export type BrainCorrected = { memory: string; entity: string } | null;

/**
 * Whom a person shares one of their own memories with: a team they are
 * in, by its id, or everyone in the company.
 */
export type BrainShareAudience = { team: string } | "company";

/**
 * A memory of the person's own store to share (GRA-1815): which one, the
 * fields they were shown of it (the name of what it is about, its
 * attribute and type, the value it holds, its statement, and when it
 * starts and stops being true, as the page received them), whom with, and the id of this one share, minted
 * once when they open it, so a retry shares it once. Core shares it only
 * while the memory still says exactly what was shown.
 */
export interface BrainShare {
  memory: { entity: string; memory: string };
  shown: {
    about: string;
    attribute: BrainMemoryAttribute | null;
    type: BrainMemoryShown["type"];
    value: string | null;
    statement: string;
    validFrom: string | null;
    validUntil: string | null;
  };
  audience: BrainShareAudience;
  change: string;
}

/**
 * What a share made: a new memory in the shared store, the person's own
 * word, which the audience reads as someone's own word (no name), and the
 * entity it is about there; the same again for a retry of it. Null alike
 * when the memory isn't one of theirs they may share, and when it no
 * longer says what they were shown.
 */
export type BrainShared = { memory: string; entity: string } | null;

/**
 * A memory the person shared and hasn't taken back: its id, whom it is
 * shared with (null for readers the page can't name), when (ISO 8601),
 * and the memory as they read it now, or null when they may no longer
 * read it (out of the team): then nothing of what it says.
 */
export interface BrainSharedListed {
  id: string;
  audience: BrainShareAudience | null;
  sharedAt: string;
  memory: BrainMemoryShown | null;
}

/** A team the person may share a memory with: theirs, large enough that nobody can tell who shared it. */
export interface BrainShareTeam {
  id: string;
  name: string;
}

/**
 * Whom the person may share a memory with: everyone, when the company has
 * three people or more, and their teams of three people or more (with
 * fewer, the others would know who shared it).
 */
export interface BrainShareAudiences {
  company: boolean;
  teams: BrainShareTeam[];
}

/** A page of what the person shared, and where the next goes on: null at the last. */
export interface BrainSharedPage {
  memories: BrainSharedListed[];
  next: BrainStoreCursor | null;
}

/** A request repeated in distinct private chats. Only the owner sees it. */
export interface RepeatedRequest {
  key: string;
  opening: string;
  chats: number;
}

/** The person's memories, over `/rpc` as `session.brainMemories`. */
export interface BrainMemoriesApi {
  repeatedRequest: () => Promise<RepeatedRequest | null>;
  /** A matching private chat, only while the same evidence still holds. */
  exploreRequest: (key: string) => Promise<string | null>;
  dismissRequest: (key: string) => Promise<void>;
  /** Undoes a memory saved for them in their own word: it stops being current, and stays as history; what its save replaced is current again. */
  forget: (memory: string) => Promise<BrainMemoryOutcome>;
  /**
   * A page of their shelf: the entities they may see, of every kind, each
   * with its card, matching `search` when given (names, and what memories
   * they may read say); their own store's first, then the shared one's.
   * Unsearched, they themselves lead the first page.
   */
  shelf: (
    search?: string | null,
    next?: BrainMemoryPageNext | null
  ) => Promise<BrainShelfPage>;
  /** A page of what the Brain remembers about an entity that they may read, history included. */
  memories: (
    entity: BrainEntityRef,
    next?: BrainStoreCursor | null
  ) => Promise<BrainMemoryPage>;
  /** A page of the facts sources disagree on that they may read: their own store's first. */
  contested: (next?: BrainMemoryPageNext | null) => Promise<BrainContestedPage>;
  /** Settles a fact sources disagree on: confirms a current side they may read over the sides they may read that say otherwise; `nothing` for a memory nothing contests. */
  confirm: (memory: BrainMemoryPlace) => Promise<BrainMemoryOutcome>;
  /** Says a memory is wrong, with what is right: saved as their own word, for them alone, and confirmed. */
  correct: (correction: BrainCorrection) => Promise<BrainCorrected>;
  /** Adds a memory about an entity they may see, as their own word, for them alone. */
  remember: (remembering: BrainRemembering) => Promise<BrainRemembered>;
  /**
   * The id of the entity that is the person themselves, in their own
   * store (what they said about themselves is filed under it); null until
   * they said anything about themselves. Theirs alone to ask.
   */
  ownEntity: () => Promise<string | null>;
  /**
   * Shares a fact or decision of their own store with a team they are in
   * or the company, as a new memory in their own word: theirs stays as it
   * is, for them alone.
   */
  publish: (share: BrainShare) => Promise<BrainShared>;
  /**
   * Takes back a memory they shared, also once they may no longer read
   * it: it stops being current for everyone, and stays as history for
   * those who may read it.
   */
  unpublish: (memory: string) => Promise<BrainMemoryOutcome>;
  /** A page of what they shared and haven't taken back, the oldest first. */
  shared: (next?: BrainStoreCursor | null) => Promise<BrainSharedPage>;
  /** Whom they may share a memory with (`BrainShareAudiences`). */
  shareAudiences: () => Promise<BrainShareAudiences>;
}

/** What core answers a correction, an add or a share it can't take as it is. */
export const brainMemoryErrors = defineErrorFamily({
  "brain.correction_reused":
    "This correction was already saved in a different form. Make the correction again.",
  "brain.memory_reused":
    "This memory was already saved in a different form. Write it again.",
  "brain.audience_not_yours":
    "You can share only with a team you're in, or with everyone, and with at least three people.",
  "brain.share_reused":
    "This was already shared with different people. Share it again.",
  "brain.share_taken_back":
    "This share was withdrawn or replaced. Share it again if you still want to.",
});
