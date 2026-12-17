import {
  canUseMeaning,
  foundNothing,
  packAcross,
  sourcesAcross,
} from "@grasp-os/brain-next/across";
import {
  brainOf,
  contestedCursorSchema,
  currentReadMax,
  changeTaken,
  entitiesCursorSchema,
  entityIdSchema,
  entityKinds,
  speakerSchema,
  fitsSourceText,
  isSourceText,
  erasedSource,
  removedSource,
  removalsMax,
  changeReused,
  listPageMax,
  erasureReasons,
  eventsPerAddMax,
  exportFileNameSchema,
  exportIdSchema,
  handOversMax,
  instructionsTextSchema,
  memoriesCursorSchema,
  memoriesPerAddMax,
  memoryIdSchema,
  versionChangeCursorSchema,
  writtenCursorSchema,
  memoryTypes,
  isStillDeleting,
  principalMaxLength,
  quoteMaxLength,
  readableCheckMax,
  sourceIdMaxLength,
  staleVersion,
  staleWriter,
  statementMaxLength,
  valueMaxLength,
  storeErased,
  wellFormedString,
  modelWaitMaxSeconds,
  packItemTokens,
  packMemoryTokens,
  refusalPrefix,
  restoringNow,
  personalBrainOf,
  stillDeletingAtMostMs,
  storeBytesMax,
  workPriorities,
  storeKindOf,
  readerGroupsMax,
} from "@grasp-os/brain-next/contract";
import type {
  Extract as BrainExtract,
  Access,
  AskModel,
  NewEvent,
  PersonEvents,
  ObservedRoutine,
  Brain,
  ContestedCursor,
  entityAttributes,
  Entity,
  EntitiesCursor,
  ErasedMemory,
  ErasureReason,
  Embedders,
  EntityKind,
  EntityNamesCursor,
  Identifier,
  EntityId,
  Memory,
  MemoriesCursor,
  MemoryChangeOutcome,
  MemoryId,
  MemoryType,
  NewEntity,
  ExportStatus,
  Finding,
  KeyState,
  HandOverAnswer,
  HandOverPriority,
  HandOverRequest,
  HandOverResult,
  HandOvers,
  ModelReply,
  Pack,
  PackItem,
  PackMemory,
  PersonReader,
  Reader,
  RecallRequest,
  RestoreStatus,
  RetiredMemory,
  SourceErasure,
  SourceId,
  Speaker,
  StepFailure,
  WayCounts,
  WorkOverview,
  WrittenCursor,
  VersionChangeCursor,
  VersionChangePart,
} from "@grasp-os/brain-next/contract";
import { exactsOf, foundIn } from "@grasp-os/brain-next/exact";
import { skillCardOf, skillNameSchema } from "@grasp-os/brain-next/skills";
import { termsOf } from "@grasp-os/brain-next/words";
import { shippedModel } from "@grasp-os/embed/model-files";
import {
  brainCatalog,
  isBrainRead,
  isBrainWrite,
  memoryAboutSchema as codeMemoryAboutSchema,
  memoryText,
  valueRules,
} from "@grasp-os/runtime/brain";
import type { BrainRead, BrainWrite } from "@grasp-os/runtime/brain";
import { brainExportErrors } from "@grasp-os/shared/brain-exports";
import {
  brainMemoryErrors,
  brainMemoryStatementMaxLength,
  brainShelfSearchMinLength,
} from "@grasp-os/shared/brain-memories";
import type {
  BrainEntityKind,
  BrainMemoryAttribute,
} from "@grasp-os/shared/brain-memories";
import {
  brainReportSchema,
  brainSearchWays,
  brainSteps,
  brainWithoutMeaningReasons,
  storeNearLimit,
} from "@grasp-os/shared/brain-report";
import type {
  BrainAction,
  BrainActionOutcome,
  BrainErasureAnswer,
  BrainReport,
  BrainSearchWay,
  BrainStep,
  BrainWithoutMeaningReason,
} from "@grasp-os/shared/brain-report";
import { brainSourceErrors, firstLineOf } from "@grasp-os/shared/brain-sources";
import { brainConnectionIdSchema } from "@grasp-os/shared/connect";
import { deadline, withinTime } from "@grasp-os/shared/deadline";
import { sha256Hex, toHex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { functionErrors } from "@grasp-os/shared/functions";
import { identifierMaxLength } from "@grasp-os/shared/identifier";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import {
  instructionFileErrors,
  instructionsMaxLength,
  instructionsTooLong,
} from "@grasp-os/shared/instruction-files";
import type { InstructionFileRef } from "@grasp-os/shared/instruction-files";
import { log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import type { ModelErrorCode } from "@grasp-os/shared/models";
import { minTeamShown } from "@grasp-os/shared/onboarding";
import {
  permissionActionSchema,
  permissionErrors,
} from "@grasp-os/shared/permissions";
import { holdsKnownCredential, redact } from "@grasp-os/shared/redact";
import { skillErrors } from "@grasp-os/shared/skills";
import { sourceReaderSchema } from "@grasp-os/shared/source-readers";
import {
  syncAboutSchema,
  syncFeedSchema,
  syncPlaceSchema,
} from "@grasp-os/shared/sync";
import type { SyncAbout } from "@grasp-os/shared/sync";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { memberFrom, memberOf, memberReads } from "./auth/identity.ts";
import type { Member } from "./auth/identity.ts";
import { erasuresBegun } from "./brain-hand-overs.ts";
import {
  forgetOwnStoreHealth,
  keepOwnStoreHealth,
  ownStoresTotals,
} from "./brain-own-stores.ts";
import type { OwnStoreHealth } from "./brain-own-stores.ts";
import { withheldRunsOf } from "./brain-run-access.ts";
import {
  largeEnoughAudiences,
  teamsOfAtLeast,
} from "./brain-share-audiences.ts";
import { organizationTimeZone } from "./company-day.ts";
import {
  activeAudiences,
  audiencesRead,
  sharedPlacesRead,
} from "./connection-audiences.ts";
import type { AudienceRow } from "./connection-audiences.ts";
import { derivedHmacKey } from "./derived-keys.ts";
import { inJurisdiction, workspace } from "./durable-objects.ts";
import {
  embedInBulk,
  embedderModel,
  questionVectorMs,
  questionVectorOf,
} from "./embedder.ts";
import { allInOrder } from "./in-order.ts";
import { parseModelRef } from "./model-catalog.ts";
import { brainSpendByPurpose, spendMonth } from "./model-spend.ts";
import { defaultModelOf, modelSettings, models } from "./models.ts";
import { teamsWithMembers } from "./organization-teams.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { refusedOr } from "./refused.ts";
import { shippedSkills } from "./shipped-skills.ts";
import { skillCards, skillCardsKept } from "./skill-cards.ts";
import type { SkillCardText } from "./skill-cards.ts";
import { homeSkillMetaOf, skillNeedsOf } from "./skill-needs.ts";
import type { HomeSkillMeta, SkillNeeds } from "./skill-needs.ts";
import {
  directoryGroupsRead,
  heldPrincipalsOf,
  plainPrincipalOf,
  readerPrincipalsOf,
  signInAccountsRead,
} from "./source-readers.ts";

// The Brain, as core reaches it (@grasp-os/brain-next). The Brain knows no
// people or teams: core names them as principals, a person by their user
// ID and a team as a group (`teamGroup`). Core's other code adds, recalls
// and reads history through the functions here, naming people and teams;
// the Brain's reader is made only here, from core's own records read at
// each recall, never from what a caller claims or hands in ready-made.
//
// A source is named by the producer that adds it (one of `producerKinds`)
// and that producer's own id for it; the Brain's key for it is made only
// here (`sourceKeyOf`), so one producer can never name another's sources.
// `addSource` is a server-side function for producers: never reached by
// people, Apps or the SDK directly. People read sources only through the
// functions ending in `As` (the Brain's Sources page reaches
// `listSourcesAs`, `listVersionsAs`, `readSourceVersionAs` and `recallAs`
// through `session.brainSources`), which read as them.
//
// Every argument is checked here, strictly, before anything is named for
// the Brain: an empty or missing ID would otherwise become a principal
// ("team:", "team:undefined") the Brain can't tell from a real one, and
// a source nobody can reach would be added without a word. Every string is
// well-formed (the Brain's own rule, `wellFormedString`), so no two become
// one once encoded.

/** Whether `error` is the Brain's refusal while it restores an export (contract.ts `restoringNow`): a wait, not a failure. */
export const isBrainRestoring = (error: unknown): boolean =>
  error instanceof Error && error.message === restoringNow;

/**
 * `add`, its refusal while the Brain restores an export (contract.ts
 * `restoringNow`) answered as `brain.restoring`: a code a producer makes
 * the add again for, later, as after any failure of an add.
 */
const whileNotRestoring = async <T>(add: () => Promise<T>): Promise<T> => {
  try {
    return await add();
  } catch (error) {
    if (error instanceof Error && error.message === restoringNow) {
      throw brainExportErrors.create("brain.restoring");
    }
    throw error;
  }
};

/** A team's group name starts with this; the rest is the team's ID. */
const teamPrefix = "team:";

/**
 * Every current member is in this group (`readerOf`), and in no other
 * way: what everyone in the organization may read.
 */
const companyGroup = "company";

/**
 * Every current member reading as themselves is in this group
 * (`personReaderOf`), never code, an App or a workflow acting for them
 * (`readerOf` at `teams` or `company`): what every member may read and
 * nothing may copy elsewhere, as a team's claim from the onboarding's
 * interviews (GRA-1946). Being a reader set of its own, it is left out
 * by every statement that reads for code, before anything is ranked,
 * counted or packed, so code's recall answers as if it weren't there.
 */
const membersGroup = "members";

/**
 * A shared connection's group's name starts with this; the rest is the
 * connection's ID (`connectionGroup`), as `brainConnectionIdSchema` takes
 * one, so the group's name fits a principal.
 */
const connectionPrefix = "connection:";

/** A shared connection's ID, as its group names it (`connectionGroup`). */
const connectionIdSchema = brainConnectionIdSchema;

/**
 * What reading as a member needs: core's records, and, for the accounts
 * they proved are theirs, the sign-in config, connect and the secret their
 * tokens are keyed by.
 */
type ReaderEnv = Pick<Env, "DB" | "SIGN_IN" | "CONNECT" | "BETTER_AUTH_SECRET">;

/** A person's or a team's ID, as core passes it: never empty. */
const idSchema = wellFormedString()
  .min(1)
  .max(principalMaxLength - teamPrefix.length);

const sourceReadersSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("owner"), personId: idSchema }),
  z.strictObject({ kind: z.literal("team"), teamId: idSchema }),
  z.strictObject({ kind: z.literal("everyone") }),
  z.strictObject({ kind: z.literal("members") }),
  z.strictObject({ kind: z.literal("none") }),
  // Whoever the shared connection's audience holds now (GRA-1831):
  // only for what agents read through it (`connected`).
  z.strictObject({
    kind: z.literal("connection"),
    connectionId: connectionIdSchema,
  }),
  // Whoever the shared connection's audience holds now, while the
  // place an admin picked on it is still picked (GRA-1719): only for what
  // Brain sync copies from that place (`sync`).
  z.strictObject({
    kind: z.literal("place"),
    connectionId: connectionIdSchema,
    feed: syncFeedSchema,
    place: syncPlaceSchema,
  }),
  // Those the system an item lives in lists as its readers (GRA-1761),
  // each named as a group no other reader's name can be, an account by
  // its token (source-readers.ts), short enough for one.
  z.strictObject({
    kind: z.literal("readers"),
    readers: z.array(
      sourceReaderSchema.refine(
        (reader) =>
          (plainPrincipalOf(reader)?.length ?? 0) <= principalMaxLength,
        { message: "Too long a reader's ID" }
      )
    ),
  }),
]);

/** Who may read a source, as core names them. */
export type SourceReaders = z.infer<typeof sourceReadersSchema>;

/**
 * `input` as `schema` reads it, or refused as `brain.request_invalid`: an expected
 * error, so a caller over RPC gets that code, the audit log that reason,
 * and the log no stack. It names nothing of the input, not even its paths:
 * a key a caller sent is theirs.
 */
const checked = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw brainSourceErrors.create("brain.request_invalid");
  }
  return result.data;
};

/** The kind instruction files' keys are under (`instructionKeyOf`). */
const instructionsKind = "instructions";

/** The kind skills' keys are under (`skillKeyOf`). */
const skillsKind = "skill";

/**
 * `kinds`, which must hold no ":", and never `instructionsKind` or
 * `skillsKind`: a source's key is its kind, ":", and its id, so a kind
 * with ":" could name a key under another kind, and a kind `instructions`
 * or `skill` would name the instruction files' or the skills' keys (read
 * through `readSourceVersionAs`), letting a producer's text become a
 * skill. A list where one does doesn't compile.
 */
const kindsWithoutColon = <const K extends string>(
  kinds: readonly K[] &
    ([
      Extract<
        K,
        `${string}:${string}` | typeof instructionsKind | typeof skillsKind
      >,
    ] extends [never]
      ? unknown
      : never)
): readonly K[] => kinds;

/**
 * Everything that adds sources to the Brain, one kind each. Each producer
 * issue adds its own (GRA-1727: workflow runs; GRA-1824: uploads;
 * GRA-1730: what agents fetch). A kind is never `instructions`, the
 * instruction files' own (`instructionKeyOf`).
 *
 * A kind is only ever added, never removed or renamed: the Brain keeps
 * every key it was given, and recall reads each key's kind back
 * (`sourceRefOf`), so a kind gone from this list would fail every recall
 * whose results hold one of its sources.
 */
// `chat`: a turn of a person's own chat, in their own store alone, in its
// chat's group (brain-next-origins.ts `chatTurnSource`, GRA-1805).
// `capture`: what a chat's agent read through its person's own connection
// (connection-capture.ts, GRA-1730), in their own store alone.
// `interview`: a person's interview, theirs alone, in their own store;
// `claim`: how a staff-list team works, as its people shared it in theirs,
// readable by every member as themselves (onboarding/new-brain.ts,
// GRA-1790, GRA-1741, GRA-1987).
// `drawing`: a drawing of a staff-list team's piece of work, only what
// its people are checked to have told, readable by every member as
// themselves (onboarding/new-brain.ts, GRA-1748).
// `opinion`: what five or more people across the company say, from what
// they left only counted anonymously, readable by every member as
// themselves; never a team's (onboarding/new-brain.ts, GRA-1987).
// `kickoff`: what every member reads of the onboarding's kickoff, readable
// by everyone (onboarding/new-brain.ts, GRA-1748).
// `roster`: the company's confirmed teams, as the admin described them,
// and their head counts, readable by everyone (onboarding/new-brain.ts,
// GRA-1748).
// `connected`: what agents read through a shared connection, readable by
// whoever its audience holds now (`connection` readers, GRA-1831),
// keyed under the connection's ID; in the shared store alone.
// `sync`: an item Brain sync copied from where it lives (brain-sync.ts,
// GRA-1758), keyed under its connection: its owner's alone in their own
// store, in the connection's group, or read by the item's own readers in
// the shared store.
const producerKinds = kindsWithoutColon([
  "upload",
  "chat",
  "channel",
  "run",
  "capture",
  "interview",
  "claim",
  "drawing",
  "opinion",
  "kickoff",
  "roster",
  "connected",
  "sync",
]);

/**
 * The kinds the Sources page lists (`listSourcesAs`): not a chat's turns,
 * which its chat shows, nor what agents read through a shared connection,
 * which its connection shows (GRA-1831): each would list as a row of its
 * own. Recall still finds them, each naming its chat or its connection.
 */
const listedKinds = producerKinds.filter(
  (kind) => kind !== "chat" && kind !== "channel" && kind !== "connected"
);

/** Who adds a source: one of `producerKinds`. */
export type ProducerKind = (typeof producerKinds)[number];

/** The longest a kind's prefix of a source key can be. */
const longestPrefix = Math.max(...producerKinds.map((kind) => kind.length)) + 1;

/** Control characters: never part of an id or a change's key. */
const controlCharacters = /\p{Cc}/u;

/** An id or key from a producer: some characters, none of them control. */
const producerIdSchema = (most: number) =>
  wellFormedString()
    .min(1)
    .max(most)
    .refine((id) => !controlCharacters.test(id), {
      message: "Holds a control character",
    });

/**
 * A source, as its producer names it: its kind, and its own id for it.
 * The id is generated by the server (an upload's or a chat's id), never
 * taken from what a person typed.
 */
const sourceRefSchema = z.strictObject({
  producer: z.enum(producerKinds),
  id: producerIdSchema(sourceIdMaxLength - longestPrefix),
});

/** A source, as its producer names it. */
export type SourceRef = z.infer<typeof sourceRefSchema>;

/**
 * The Brain's key for `source`: its producer's kind first, so no producer
 * names a key under another's kind, whatever its id holds.
 */
const sourceKeyOf = ({ producer, id }: PinnedVersionRef["source"]): SourceId =>
  `${producer}:${id}`;

/** `key` as the source its producer named: the reverse of `sourceKeyOf`. */
const sourceRefOf = (key: SourceId): SourceRef => {
  const colon = key.indexOf(":");
  return checked(sourceRefSchema, {
    producer: key.slice(0, colon),
    id: key.slice(colon + 1),
  });
};

/** A change's key, from its producer: see `addSource`. */
const changeSchema = producerIdSchema(sourceIdMaxLength);

/**
 * Whose words a source's text is, as core names them: a person of the
 * company speaking for themselves (or an admin), an outside party (a
 * customer's mail, a supplier's document), an agent, or the system. A
 * producer that can't say for sure says the least trusted one. Each
 * memory drawn records it; none drawn from a source is ever a preference
 * or an instruction, whoever's words they were.
 */
const saidBySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("person"), personId: idSchema }),
  z.strictObject({ kind: z.literal("outside") }),
  z.strictObject({ kind: z.literal("agent"), agentId: idSchema }),
  z.strictObject({ kind: z.literal("system") }),
]);

/**
 * To draw memories from a version as it is added: whose words it is, when
 * they were said (what "next Friday" counts from, in the organization's
 * time zone), and which class of the Brain's work it takes.
 *
 * It describes ONE message's own words: one speaker, one moment. A thread
 * (a mail thread, a chat) is one source version per message, each with its
 * own `said`, and the producer strips the history a message quotes or
 * forwards before adding it: otherwise a customer's "we pay next Friday",
 * quoted in a colleague's reply, would become the colleague's word and
 * count from the reply's date. A document is one author's words at the
 * moment it was saved.
 */
const saidSchema = z.strictObject({
  by: saidBySchema,
  // From 1970 on, as the Brain takes it (`extractSchema`).
  at: z.date().min(new Date(0)),
  priority: z.enum(workPriorities),
});
export type Said = z.infer<typeof saidSchema>;

/** `by` as the Brain names whose word something is. */
const speakerOf = (by: Said["by"]): Speaker => {
  switch (by.kind) {
    case "person": {
      return { kind: "internal", person: by.personId };
    }
    case "agent": {
      return { kind: "agent", agent: by.agentId };
    }
    case "outside": {
      return { kind: "outside" };
    }
    case "system": {
      return { kind: "system" };
    }
    default: {
      throw new Error("Unknown speaker");
    }
  }
};

const newSourceSchema = z.strictObject({
  source: sourceRefSchema,
  change: changeSchema,
  text: wellFormedString(),
  readers: sourceReadersSchema,
  said: saidSchema.optional(),
  group: sourceRefSchema.optional(),
  about: syncAboutSchema.optional(),
  readAt: z.date().optional(),
});

/** The most characters of a question `recallAs` takes, as the Brain's contract says. */
export { questionMaxLength as recallQuestionMaxLength } from "@grasp-os/brain-next/contract";
export { removalsMax } from "@grasp-os/brain-next/contract";
/** The kinds of memory, as a pack names each (`PackMemory.type`). */
export { memoryTypes } from "@grasp-os/brain-next/contract";
/** The longest group name the Brain takes: a reader whose name is longer is nobody. */
export {
  eventsPerAddMax,
  principalMaxLength,
} from "@grasp-os/brain-next/contract";

/** Whose word a memory is, as the Brain names it: what a chat pins of it (history-access.ts). */
export { speakerSchema } from "@grasp-os/brain-next/contract";

/** A question as the Brain takes one (`recallRequestSchema`). */
const questionSchema = brainCatalog.recall.input.shape.question;

/** A version of a source, as its producer names the source. */
export const versionRefSchema = z.strictObject({
  source: sourceRefSchema,
  version: z.int().positive(),
});

/** A version of a source, as an add answers. */
export interface SourceVersionRef {
  source: SourceRef;
  version: number;
}

/**
 * What to recall: the question, the pack's budget, whether to read the
 * person's own store too, and the moment as of.
 */
export interface Recall {
  question: string;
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
   * recall (brain-recall.ts) does: what code is handed may end up where
   * any member reads it, so it holds nothing a member couldn't.
   */
  company?: boolean;
  /**
   * With `company`, the teams it reads beyond the company too: of these
   * (an App's grant's, brain-recall.ts), those the person is in now, so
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
const memoryStoreSchema = z.enum(["own", "shared"]);

type MemoryStore = z.infer<typeof memoryStoreSchema>;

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
const saidOf = ({ speaker }: PackMemory, personId: string): MemorySaid => {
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
 * (brain-recall.ts) until it carries memories with its own checks.
 */
export interface RecalledPassages {
  items: RecalledItem[];
  notFound: string[];
  truncated: boolean;
}

/** `source` of the Brain as its producer named it, or none. */
const versionRefOf = (
  source: { source: SourceId; version: number } | null
): SourceVersionRef | null =>
  source === null
    ? null
    : { source: sourceRefOf(source.source), version: source.version };

/** A version of a source, whole. */
export interface SourceVersion extends SourceVersionRef {
  text: string;
  addedAt: Date;
}

type BrainEnv = Pick<Env, "BRAIN_STORE" | "DURABLE_OBJECT_JURISDICTION">;

// Two kinds of store (@grasp-os/brain-next `BrainStore`), both in core's
// jurisdiction: the shared one, holding what more than one person may
// read, and each person's own, holding what only they may read (`owner`).
// A source's store follows from its readers (`keptIn`), so a source
// keeps its kind of readers, and its person, for its whole life: who may
// read it changes only by a person's act that makes a new source (a new
// key). Narrowing a shared source to one person is refused (`keptIn`).
// Widening one person's own to a group can't be told apart from a new
// shared source without knowing whose it was, so producers never do it:
// were one to, the private versions would stay readable to their person
// alone and go with that person's erasure. Erasing a source closes its
// key in the shared store and, for one person's own, in theirs too
// (`eraseSource`). Whoever names a person's own store
// reaches what only they may read: `ownBrain` is the one place one is
// named, and each caller passes the reader core has just verified
// (`readerOf`), the owner named in the same call's access, or the person
// whose store is erased; never anyone else.

/** The shared store: what more than one person may read. */
const brain = (env: BrainEnv): Brain =>
  brainOf(inJurisdiction(env, env.BRAIN_STORE));

/** `person`'s own store: what only they may read (above). */
const ownBrain = (env: BrainEnv, person: string): Brain =>
  personalBrainOf(inJurisdiction(env, env.BRAIN_STORE), person);

/**
 * The own store of `reader`, as `readerOf` verified them, or none for a
 * reader with no person (code's recall, as their teams alone): such a
 * reader never addresses anyone's own store.
 */
const ownBrainOf = (env: BrainEnv, reader: Reader): Brain | undefined =>
  reader.person === null ? undefined : ownBrain(env, reader.person);

/**
 * What the reader's own store answers to `read`, or `missing` when it
 * fails, logged by a fixed name alone: where a read joins what is shared
 * with what is theirs, their own part may go missing, never the shared
 * part. (A recall that reads their own store fails instead: it would
 * answer as if they held nothing.)
 */
const ownOr = async <T>(read: () => Promise<T>, missing: T): Promise<T> => {
  try {
    return await read();
  } catch {
    log.warn("brain.own_store_unavailable", {});
    return missing;
  }
};

/** What an add that would narrow a shared source to one person answers. */
const narrowed =
  "Refused: a source keeps the readers it was first added for, so one added for more than one person can't become one person's own: add it as a new source";

/**
 * The refusal of an add of a key the shared store has (`keyState`): as
 * erased when an erasure closed it there (`erasedSource`, which
 * producers take as final), as narrowed when a version of it is kept.
 */
const refusalOf = (state: KeyState): Error =>
  new Error(state === "erased" ? erasedSource : narrowed);

/**
 * `add` run on the store `source` is kept in for `access` (`keptIn`).
 * One person's own only while the shared store was never given its key,
 * asked before and again after: a shared source is never narrowed into a
 * person's own store, where its shared versions would stay readable to
 * those taken off. A shared add of the key that landed in between (two
 * producers at once) has the key erased and closed in their own store,
 * every version of it, and this add refused; one after the second ask is
 * a widening, which producers never do. So an earlier version of theirs
 * is lost only when a team add of the same key lands between the two asks
 * of a later add of theirs: a producer's bug. A refusal at the first ask
 * erases nothing: it can't tell what an earlier add of theirs kept from a
 * copy a failed call left, and a refused call never erases a person's own
 * content. What a failed second ask or clean-up leaves is theirs alone to
 * read, and goes with their erasure.
 */
const keptIn = async <T>(
  env: BrainEnv,
  source: SourceId,
  access: Access,
  add: (store: Brain) => Promise<T>
): Promise<T> => {
  if (access.kind !== "owner") {
    return await add(brain(env));
  }
  const shared = brain(env);
  const before = await shared.keyState(source);
  if (before !== "free") {
    throw refusalOf(before);
  }
  const own = ownBrain(env, access.person);
  const added = await add(own);
  const after = await shared.keyState(source);
  if (after !== "free") {
    // A clean-up that fails throws its own error: the add failed.
    await own.eraseSource({ source, reason: "deleted" });
    throw refusalOf(after);
  }
  return added;
};

/**
 * A team, as the Brain's group: named by kind, so no other kind of group
 * core names later can take its name. Its ID is checked first, whether a
 * caller passed it or core's own records hold it.
 */
const teamGroup = (teamId: string): string =>
  `${teamPrefix}${checked(idSchema, teamId)}`;

/**
 * A shared connection, as the Brain's group (GRA-1831): what agents read
 * through it is kept for this group, and core puts a member in it while
 * the connection's audience is theirs (`withConnections`).
 */
const connectionGroup = (connectionId: string): string =>
  `${connectionPrefix}${checked(connectionIdSchema, connectionId)}`;

/**
 * A place picked on a shared connection, as the Brain's group (GRA-1719):
 * what Brain sync copies from it is kept for this group, and core puts a
 * reader in it beside the connection's own group while the place is
 * still picked (`withConnections`). Its connection's group, a "/", then a
 * hash of the sync and the place: a connection's ID holds neither "/" nor
 * ":", so no other group can be named this, and it fits a principal.
 */
const placeGroupOf = async (
  connectionId: string,
  feed: string,
  place: string
): Promise<string> =>
  `${connectionGroup(connectionId)}/${await sha256Hex(JSON.stringify([feed, place]))}`;

/**
 * The Brain's access for `readers`: for a list copied from where a source
 * lives (`readers`), its groups as `principals` names them
 * (source-readers.ts `readerPrincipalsOf`, `accessFor`).
 */
const accessOf = (
  readers: SourceReaders,
  principals: readonly string[] = []
): Access => {
  switch (readers.kind) {
    case "owner": {
      return { kind: "owner", person: readers.personId };
    }
    case "team": {
      return { kind: "audience", group: teamGroup(readers.teamId) };
    }
    case "everyone": {
      return { kind: "audience", group: companyGroup };
    }
    case "members": {
      return { kind: "audience", group: membersGroup };
    }
    case "none": {
      return { kind: "none" };
    }
    case "connection": {
      return { kind: "audience", group: connectionGroup(readers.connectionId) };
    }
    case "place": {
      throw new Error("A place's group is named by `accessFor`");
    }
    case "readers": {
      // A link, or nothing at all, is nobody.
      return principals.length === 0
        ? { kind: "none" }
        : { kind: "readers", groups: [...principals] };
    }
    default: {
      throw new Error("Unknown readers");
    }
  }
};

/**
 * The Brain's access for `readers`, a copied list's accounts by their
 * tokens, minted where a list names one first (source-readers.ts).
 */
const accessFor = async (
  env: Pick<Env, "DB" | "BETTER_AUTH_SECRET">,
  readers: SourceReaders
): Promise<Access> => {
  if (readers.kind === "readers") {
    return accessOf(readers, await readerPrincipalsOf(env, readers.readers));
  }
  if (readers.kind === "place") {
    return {
      kind: "audience",
      group: await placeGroupOf(
        readers.connectionId,
        readers.feed,
        readers.place
      ),
    };
  }
  return accessOf(readers);
};

/**
 * Whom a reader reads as: the person, the teams core counts them in and
 * the company (`person`); those teams and the company, as no person
 * (`teams`); or the company alone, as no person and no team (`company`),
 * which reads only what every member may. Every reach of a current member
 * holds the company: what everyone may read, each of them may. A guest is
 * never a member, so never a reader here.
 */
export type Reach = "person" | "teams" | "company";

/** A shared connection's audience, with the groups of the places picked on it now. */
type HeldAudience = AudienceRow & { places: readonly string[] };

/**
 * Each of `audiences` with the groups of the places picked on its
 * connection now (`placeGroupOf`), as `places` lists them; a row that
 * can't be read names no place.
 */
const withPlaces = async (
  audiences: readonly AudienceRow[],
  places: readonly { connectionId: string; feed: string; place: string }[]
): Promise<HeldAudience[]> => {
  const groups = new Map<string, string[]>();
  for (const { connectionId, feed, place } of places) {
    if (connectionIdSchema.safeParse(connectionId).success) {
      // oxlint-disable-next-line no-await-in-loop -- a hash, no call
      const group = await placeGroupOf(connectionId, feed, place);
      const ofConnection = groups.get(connectionId);
      if (ofConnection === undefined) {
        groups.set(connectionId, [group]);
      } else {
        ofConnection.push(group);
      }
    }
  }
  return audiences.map((audience) => ({
    ...audience,
    places: groups.get(audience.connectionId) ?? [],
  }));
};

/**
 * The member `personId`'s own groups: their teams as core counts them
 * now, the company, and the members reading as themselves
 * (`membersGroup`), with the shared connections' audiences as core
 * keeps them now. Refused once they have no current membership.
 *
 * With `asThemselves`, also the groups of the accounts they proved are
 * theirs (`accountGroups`, source-readers.ts): those they sign in with,
 * read in the same batch, and the suite accounts they connected as their
 * own, as connect has them now. Only for a person reading as themselves:
 * an account is the person, and code acting for them reads no more of
 * what an item's own list gives them than their own store.
 */
const memberGroupsOf = async (
  env: ReaderEnv,
  personId: string,
  reader: Reach | "sdk"
): Promise<{
  person: string;
  groups: string[];
  audiences: readonly HeldAudience[];
  accountGroups: string[];
  sourceGroups: string[];
}> => {
  const id = checked(idSchema, personId);
  // One snapshot of the reader's current membership and audiences. SDK
  // packs cannot cite sync items, so their reader never asks for the
  // places or accounts that would let those items compete for its budget.
  const db = drizzle(env.DB);
  const shared = [...memberReads(env, db, id), audiencesRead(db)] as const;
  const readGroups = async () => {
    if (reader === "sdk") {
      return await db.batch([...shared]);
    }
    const withPlacesRead = [...shared, sharedPlacesRead(db)] as const;
    if (reader !== "person") {
      return await db.batch([...withPlacesRead]);
    }
    return await db.batch([
      ...withPlacesRead,
      signInAccountsRead(db, id),
      directoryGroupsRead(db, id),
    ]);
  };
  const [
    [
      membership,
      memberTeams,
      audiences,
      places = [],
      signIns = [],
      directory = [],
    ],
    connected,
  ] = await Promise.all([
    readGroups(),
    reader === "person" ? env.CONNECT.personalAccounts(id) : [],
  ]);
  const member = memberFrom(id, membership, memberTeams);
  if (member === undefined) {
    throw permissionErrors.create("permission.person_inactive");
  }
  const held =
    reader === "person"
      ? await heldPrincipalsOf(env, member.userId, {
          signIns,
          connected,
          directory,
        })
      : { accounts: [], groups: [] };
  return {
    person: member.userId,
    groups: [
      ...member.teams.map(({ id: teamId }) => teamGroup(teamId)),
      companyGroup,
      membersGroup,
    ],
    audiences: await withPlaces(await activeAudiences(env, audiences), places),
    accountGroups: held.accounts,
    sourceGroups: held.groups,
  };
};

/**
 * `groups`, with the group of each shared connection whose audience
 * is one of them (GRA-1831): `company` for everyone, a team's for that
 * team. So what agents read through it reaches exactly as far as a
 * document shared with that audience would at the same reach: code's
 * included, and a shared thread's (the company alone) only for everyone.
 * Beside them, apart (`places`), the group of each place picked on such
 * a connection now (GRA-1719): never without the connection's own. An
 * audience whose team is gone is in no one's groups: nobody's. A row that
 * can't be read is nobody's too.
 */
const withConnections = (
  groups: readonly string[],
  audiences: readonly HeldAudience[]
): { groups: string[]; places: string[] } => {
  const held = new Set(groups);
  const audienced = audiences.filter(({ connectionId, teamId }) => {
    const connection = connectionIdSchema.safeParse(connectionId);
    const team = teamId === null ? undefined : idSchema.safeParse(teamId);
    if (!connection.success || team?.success === false) {
      return false;
    }
    return held.has(
      team === undefined ? companyGroup : `${teamPrefix}${team.data}`
    );
  });
  return {
    groups: [
      ...groups,
      ...audienced.map(
        ({ connectionId }) => `${connectionPrefix}${connectionId}`
      ),
    ],
    places: audienced.flatMap(({ places }) => places),
  };
};

/**
 * A person's groups as their reader holds them: their own (`own`: teams,
 * the company, connections, the accounts they proved and their tenants),
 * each once, then the groups of theirs at a provider that sources name
 * (`sourceGroups`, sorted: source-readers.ts `heldPrincipalsOf`), as many
 * as there is room for beside them (`readerGroupsMax`). Past it, only the
 * last of those provider groups are left out: what is shared with them
 * alone isn't read, and everything else is, so a person in more groups
 * that sources name than a reader holds keeps the rest of their search. A
 * person whose own groups pass the bound is refused, as before.
 */
const asHeld = (
  own: readonly string[],
  sourceGroups: readonly string[]
): string[] => {
  const held = [...new Set(own)];
  return [
    ...held,
    ...sourceGroups.slice(0, Math.max(0, readerGroupsMax - held.length)),
  ];
};

/**
 * The reader's groups from `groups` (their own, before the connections')
 * and `audiences` (withConnections), with `accountGroups` and the provider
 * groups sources name (`sourceGroups`), as a reader holds them (`asHeld`):
 * their own first, then the provider groups, then the places picked on
 * shared connections, last. So past the bound, only the last places go
 * unread, for those whose audiences hold more of them than fit: a bulk
 * grant an admin made, which an admin can narrow. Never what a source
 * shares with a group of the person's own, which nothing else gives them.
 */
const readerGroupsOf = (
  groups: readonly string[],
  audiences: readonly HeldAudience[],
  accountGroups: readonly string[] = [],
  sourceGroups: readonly string[] = []
): string[] => {
  const shared = withConnections(groups, audiences);
  return asHeld(
    [...shared.groups, ...accountGroups],
    [...sourceGroups, ...shared.places]
  );
};

/**
 * The member `personId` as the Brain's reader: the person, their teams as
 * core counts them now, the company, the members reading as themselves
 * (`membersGroup`), and the shared connections whose audience holds
 * them (`withConnections`). Refused once they have no current membership.
 */
const personReaderOf = async (
  env: ReaderEnv,
  personId: string
): Promise<PersonReader> => {
  const { person, groups, audiences, accountGroups, sourceGroups } =
    await memberGroupsOf(env, personId, "person");
  return {
    person,
    groups: readerGroupsOf(groups, audiences, accountGroups, sourceGroups),
  };
};

/**
 * What keeps `text` from being a source's text, by the store's own rules
 * (`isSourceText`, `fitsSourceText`): `brain.source_no_text` for one of
 * whitespace alone, or not well-formed; `brain.source_too_large` past a
 * source's bound, as given or as indexed. `undefined` for a text the
 * Brain keeps. For a producer that checks a text before it writes
 * anything of its own (brain-uploads.ts); `addSource` checks it too.
 */
export const sourceTextProblem = (
  text: string
): "brain.source_no_text" | "brain.source_too_large" | undefined => {
  if (!isSourceText(text)) {
    return "brain.source_no_text";
  }
  return fitsSourceText(text) ? undefined : "brain.source_too_large";
};

/**
 * The member `personId` as the Brain's reader, as far as `reach` goes
 * (`Reach`), and with `company`, of `teams` those they are in now.
 * Refused once they have no current membership, whatever the reach.
 */
const readerFor = (
  {
    person,
    groups,
    audiences,
    accountGroups,
    sourceGroups,
  }: Awaited<ReturnType<typeof memberGroupsOf>>,
  reach: Reach,
  teams: readonly string[] = []
): Reader => {
  switch (reach) {
    case "person": {
      return {
        person,
        groups: readerGroupsOf(groups, audiences, accountGroups, sourceGroups),
      };
    }
    case "teams": {
      // Never what members read as themselves alone (`membersGroup`).
      return {
        person: null,
        groups: readerGroupsOf(
          groups.filter((group) => group !== membersGroup),
          audiences
        ),
      };
    }
    case "company": {
      // Of `teams`, those the person is in now: a group of theirs.
      const named = new Set(teams.map((id) => teamGroup(id)));
      return {
        person: null,
        groups: readerGroupsOf(
          [...groups.filter((group) => named.has(group)), companyGroup],
          audiences
        ),
      };
    }
    default: {
      throw new Error("Unknown reach");
    }
  }
};

const readerOf = async (
  env: ReaderEnv,
  personId: string,
  reach: Reach,
  teams: readonly string[] = [],
  sources: "all" | "sdk" = "all"
): Promise<Reader> =>
  readerFor(
    await memberGroupsOf(env, personId, sources === "sdk" ? "sdk" : reach),
    reach,
    teams
  );

/**
 * Refuses `readers` for `source` unless both are a shared connection's or
 * neither is (GRA-1831): what agents read through a shared connection is
 * for whoever its audience holds, keyed under that connection, and
 * nothing else is ever for a connection's audience. So a person's own
 * capture never lands in the shared store, nor this in anyone's own.
 */
const refuseOtherConnectionReaders = (
  source: SourceRef,
  readers: SourceReaders
): void => {
  const forConnection = readers.kind === "connection";
  if (
    (source.producer === "connected") !== forConnection ||
    (forConnection && !source.id.startsWith(`${readers.connectionId}/`))
  ) {
    throw new Error(
      "Refused: only what agents read through a shared connection is for its audience, keyed under it"
    );
  }
  // What Brain sync copies from a place picked on a shared connection
  // (GRA-1719), and only that, is for the place's group: keyed under the
  // connection (brain-sync.ts `keyOf`).
  if (
    readers.kind === "place" &&
    (source.producer !== "sync" ||
      !source.id.startsWith(`${readers.connectionId}/`))
  ) {
    throw new Error(
      "Refused: only what native sync copies from a shared connection's picked place is for that place, keyed under the connection"
    );
  }
};

/**
 * `error`, one of the Brain's own refusals of an add by its whole message
 * (@grasp-os/brain-next/contract), as the code producers can test: what an
 * erasure closed (a source's key, or a person's own store erased whole),
 * a change added before with other text or readers, a removed source.
 * Anything else as it was.
 */
const sourceRefusalOf = (error: unknown): unknown => {
  if (!(error instanceof Error)) {
    return error;
  }
  if (error.message === erasedSource || error.message === storeErased) {
    return brainSourceErrors.create("brain.source_erased");
  }
  if (error.message === changeTaken) {
    return brainSourceErrors.create("brain.source_change_taken");
  }
  if (error.message === removedSource) {
    return brainSourceErrors.create("brain.source_removed");
  }
  return error;
};

/** How the Brain draws memories from what `said` says was said. */
const extractOf = async (
  env: Pick<Env, "DB">,
  said: Said
): Promise<BrainExtract> => ({
  speaker: speakerOf(said.by),
  saidAt: said.at,
  timeZone: await organizationTimeZone(env.DB),
  priority: said.priority,
});

/**
 * Adds `text` to the Brain as a version of `source` that `readers` may
 * read; it replaces the version before in recall, which stays as history.
 * What only one person may read (`owner`) is kept in their own store,
 * anything else in the shared one; a source keeps its kind of readers,
 * and its person, for its whole life (`keptIn`): `owner` readers for a
 * source the shared store holds are refused.
 *
 * `group`, for a source of one person alone, names the source it is
 * erased with: erasing the group (`eraseSource` of it) erases every
 * source added in it, in one call to their own store, and refuses every
 * add in it from then on. Of the same producer, its id the start of the
 * source's, then "/"; a source keeps the group of its first add.
 *
 * `change` names this one change, unique per source: an upstream
 * revision, a message id, or an id minted before the first try. Repeat an
 * add with the same `change` (after a lost reply, at once or much later)
 * and it answers with the version it first made, whatever came since; the
 * same `change` with other text or readers is refused (which tells the
 * producer the text or readers differ from that change's: producers are
 * the server's own code). A new `change` with the same text and readers
 * as the current version is that version.
 *
 * For producers on the server only: `source.id` and `change` come from
 * the server, never from a person's input. An id is not a secret within
 * its kind (an upload's id is seen by those who can see the upload), so
 * a producer checks that whoever asks for the change may change that
 * source before it calls this; the Brain can't tell. Refused with a
 * code: `brain.source_erased` when an erasure closed what it adds,
 * `brain.source_removed` when its source was removed (`removeSource`),
 * `brain.source_no_text` for a text of whitespace alone and
 * `brain.source_too_large` past a source's bound (`sourceTextProblem`),
 * each final, never to be retried; and `brain.source_change_taken` when
 * `change` was added before with other text or readers (nothing changed),
 * which an upload settles as refused, while `handOver` doesn't yet treat
 * it as final: it throws, so the hand-over is tried again until parked.
 * And `brain.restoring` while the Brain restores an export: nothing is
 * added, and the same add made again later is.
 *
 * With `said`, the Brain also draws memories from the version on its work
 * queue, in `said.priority`'s class: whose words it is (`said.by`, the
 * producer's to know, recorded on every memory drawn) and when they were
 * said. Without it, the
 * version is kept and found, and nothing is drawn from it.
 */
export const addSource = async (
  env: BrainEnv & ReaderEnv,
  added: {
    source: SourceRef;
    change: string;
    text: string;
    readers: SourceReaders;
    said?: Said;
    group?: SourceRef;
    about?: SyncAbout;
    /**
     * When the producer read `text` where it lives: a text read before the
     * source's current version was is not added (`newer`), whatever order
     * the adds arrive in.
     */
    readAt?: Date;
  }
): Promise<SourceVersionRef & { newer?: true }> => {
  const { source, change, text, readers, said, group, about, readAt } = checked(
    newSourceSchema,
    added
  );
  if (about !== undefined && group?.producer !== "sync") {
    throw new Error(
      "Refused: only a personal sync can supply mail or calendar facts"
    );
  }
  if (
    group !== undefined &&
    (readers.kind !== "owner" || group.producer !== source.producer)
  ) {
    throw new Error(
      "Refused: only a source for one person alone is in a group, of its own producer"
    );
  }
  // What an agent read through a person's own connection is theirs alone
  // (connection-capture.ts), and so is their interview (GRA-1790,
  // onboarding/new-brain.ts): never in the shared store, so never in a
  // recall that doesn't read their own store, such as code's.
  if (
    (source.producer === "capture" || source.producer === "interview") &&
    readers.kind !== "owner"
  ) {
    throw new Error(
      `Refused: ${source.producer === "capture" ? "a capture" : "an interview"} is for one person alone`
    );
  }
  refuseOtherConnectionReaders(source, readers);
  // The store's own rules for a text, here, so a producer is told what is
  // wrong with it by a code, not by trying.
  const problem = sourceTextProblem(text);
  if (problem !== undefined) {
    throw brainSourceErrors.create(problem);
  }
  const access = await accessFor(env, readers);
  const key = sourceKeyOf(source);
  const extract =
    said === undefined ? {} : { extract: await extractOf(env, said) };
  let version: number;
  let newer: true | undefined;
  try {
    ({ version, newer } = await whileNotRestoring(
      async () =>
        await keptIn(
          env,
          key,
          access,
          async (store) =>
            await store.addSource({
              source: key,
              change,
              text,
              access,
              ...extract,
              ...(group === undefined ? {} : { group: sourceKeyOf(group) }),
              ...(about === undefined ? {} : { about }),
              ...(readAt === undefined ? {} : { readAt: readAt.getTime() }),
            })
        )
    ));
  } catch (error) {
    throw sourceRefusalOf(error);
  }
  return { source, version, ...(newer === true ? { newer } : {}) };
};

const readersChangeSchema = z.strictObject({
  source: sourceRefSchema,
  change: changeSchema,
  readers: sourceReadersSchema,
  said: saidSchema.optional(),
  readAt: z.date().optional(),
  narrowOnly: z.literal(true).optional(),
});

/**
 * Gives `source` other readers (`readers`) as the change `change`: a new
 * version with the text of its current one, so the producer never reads
 * back what it may be taking away (the Brain's `changeReaders`). Every
 * narrowing and every "gone" of a source in the shared store goes through
 * it: in one transaction everything the Brain answers follows the new
 * readers, its history and what was drawn from it included. A repeat of
 * `change` answers with the version it made; readers the current version
 * already has answer with it. Null for a source the Brain doesn't hold.
 * `readAt`, as an add's: a change read before the current version was
 * writes nothing (`newer`). `said`, as an add's: how memories are drawn
 * from the source, for the new version when it needs drawing (a widening,
 * or a drawing not yet finished; the Brain's `changeReaders`).
 * `narrowOnly`: only those of `readers` the current version has too, as
 * of the Brain's write, and nothing drawn (`said` unread): for a producer
 * that hasn't read the text the new readers were given it for, so who it
 * adds reads nothing until the add of that text.
 *
 * For producers on the server only, as `addSource`, with its codes. A
 * person's own source (`owner`) never changes readers: what one person
 * alone may read stays in their store until erased.
 */
export const changeSourceReaders = async (
  env: BrainEnv & Pick<Env, "DB" | "BETTER_AUTH_SECRET">,
  changed: {
    source: SourceRef;
    change: string;
    readers: SourceReaders;
    said?: Said;
    readAt?: Date;
    narrowOnly?: true;
  }
): Promise<(SourceVersionRef & { newer?: true }) | null> => {
  const { source, change, readers, said, readAt, narrowOnly } = checked(
    readersChangeSchema,
    changed
  );
  if (readers.kind === "owner") {
    throw new Error(
      "Refused: what one person alone may read is never given other readers"
    );
  }
  refuseOtherConnectionReaders(source, readers);
  const access = await accessFor(env, readers);
  const extract =
    said === undefined || narrowOnly === true
      ? {}
      : { extract: await extractOf(env, said) };
  try {
    const made = await whileNotRestoring(
      async () =>
        await brain(env).changeReaders({
          source: sourceKeyOf(source),
          change,
          access,
          ...extract,
          ...(narrowOnly === true ? { narrowOnly } : {}),
          ...(readAt === undefined ? {} : { readAt: readAt.getTime() }),
        })
    );
    return made === null
      ? null
      : {
          source,
          version: made.version,
          ...(made.newer === true ? { newer: made.newer } : {}),
        };
  } catch (error) {
    throw sourceRefusalOf(error);
  }
};

/** Whether `vector` is one the Brain takes: finite numbers, not all zero. */
const isUsableVector = (vector: readonly number[]): boolean =>
  vector.length > 0 &&
  vector.every((value) => Number.isFinite(value)) &&
  vector.some((value) => value !== 0);

/**
 * `question`'s vector by core's question embedder, for the Brain to
 * search by meaning too. Without a telling word or an exact part the
 * Brain ignores a vector (`find`), though it still looks up entities
 * such as Will in "Who is Will?". If the embedder fails to give a usable
 * vector in time, the Brain counts the reason for staff and recall goes
 * ahead by words and exact parts. No log names the question or the person.
 */
const meaningOf = async (
  env: Pick<Env, "EMBEDDER" | "MODEL_FILES" | "DURABLE_OBJECT_JURISDICTION">,
  question: string
): Promise<Pick<RecallRequest, "meaning" | "withoutMeaning">> => {
  if (!canUseMeaning(question)) {
    return {};
  }
  const embedded = await questionVectorOf(env, question);
  if (embedded.kind === "vector" && isUsableVector(embedded.vector)) {
    // With the floor measured for the model core ships, the one that
    // embeds its questions and passages.
    return {
      meaning: {
        model: embedded.model,
        vector: embedded.vector,
        floor: shippedModel.meaningFloor,
      },
    };
  }
  if (embedded.kind === "files_missing") {
    // Every recall goes so until the files are there: the clock says that
    // at each start (`warmQuestionEmbedder`), and a deployment without
    // them fails its probe, so a warning per recall would say nothing new.
    // Staff still count each one.
    return { withoutMeaning: "failed" };
  }
  const reason = embedded.kind === "none" ? embedded.reason : "unusable";
  log.warn("brain.recall.without_meaning", { reason });
  return { withoutMeaning: reason };
};

/**
 * What a recall reads as: the person, with their own store (`person`),
 * only with `personal` and not `company`: where its answer reaches them
 * alone; their teams; or the company.
 */
const reachOf = ({ personal, company = false }: Recall): Reach => {
  if (company) {
    return "company";
  }
  return personal ? "person" : "teams";
};

/**
 * The Brain's request of a recall by the member `personId`, as core counts
 * them now: the question checked as the Brain checks it before the
 * embedder sees any of it, and embedded while their reader is read. With
 * `personal`, as the person (`person`: their own store too); without, as
 * their teams (a reader with no person: no `owner` source matches); with
 * `company`, as the company and, of `teams`, those they are in now.
 */
const recallRequestAs = async (
  env: BrainEnv & ReaderEnv & Pick<Env, "EMBEDDER" | "MODEL_FILES">,
  personId: string,
  recall: Recall,
  sources: "search" | "automatic" | "sdk"
): Promise<{ request: RecallRequest; company?: Reader }> => {
  const { question: asked, budget, asOf, teams } = recall;
  // Code can never ask for memories or have them affect its budget.
  const only = sources === "sdk" ? "passages" : recall.only;
  const question = checked(questionSchema, asked);
  const reach = reachOf(recall);
  const [member, meaning] = await Promise.all([
    memberGroupsOf(env, personId, sources === "sdk" ? "sdk" : reach),
    // Only current passages can be found by meaning.
    asOf === undefined && only !== "memories" ? meaningOf(env, question) : {},
  ]);
  return {
    ...(sources === "automatic" && reach === "person"
      ? { company: readerFor(member, "company") }
      : {}),
    request: {
      question,
      reader: readerFor(member, reach, teams),
      budget,
      ...(only === undefined ? {} : { only }),
      ...(asOf === undefined ? {} : { asOf }),
      ...meaning,
    },
  };
};

/**
 * What a recall's stores found (`findingsOf`): the shared store's, then
 * the reader's own when the reader names them.
 */
type Findings =
  | readonly [shared: Finding]
  | readonly [shared: Finding, own: Finding];

/** What the key of every run's source starts with (`runSource`). */
const runKeyPrefix = sourceKeyOf({ producer: "run", id: "" });

/**
 * Of `keys`, sources the own store of `personId` would serve them, the
 * keys of the runs whose result they may not read now
 * (brain-run-access.ts): each served as if it was never handed over,
 * from the read that finds the loss, before the clock takes it out of use
 * (brain-run-sources.ts). Asked only when there is a run among them.
 */
const withheldOwnRuns = async (
  env: ReaderEnv,
  personId: string,
  keys: Iterable<string>
): Promise<Set<string>> => {
  const runIds = [...new Set(keys)].flatMap((key) =>
    key.startsWith(runKeyPrefix) ? [key.slice(runKeyPrefix.length)] : []
  );
  if (runIds.length === 0) {
    return new Set();
  }
  const withheld = await withheldRunsOf(env, personId, runIds);
  return new Set([...withheld].map((id) => `${runKeyPrefix}${id}`));
};

/** The own store applies the same live check before ranking and exporting. */
export const personalSourceAccess = (env: ReaderEnv) => ({
  prefix: runKeyPrefix,
  withheld: async (person: string, keys: Iterable<string>) =>
    await withheldOwnRuns(env, person, keys),
});

/**
 * What every store `request`'s reader may read from finds for it: the shared
 * store, and their own when the reader names them (`ownBrainOf`), the
 * shared store first, as ties go to the store given first. With `used`,
 * each store is given the reader's use of its own memories (`usedOf`).
 */
const findingsOf = async (
  env: BrainEnv,
  request: RecallRequest,
  used?: Used
): Promise<Findings> => {
  const own = ownBrainOf(env, request.reader);
  const asked = (store: MemoryStore): RecallRequest =>
    used === undefined ? request : { ...request, used: used[store] };
  const [shared, ownFinding] = await Promise.all([
    brain(env).find(asked("shared")),
    own?.find(asked("own")),
  ]);
  return ownFinding === undefined ? [shared] : [shared, ownFinding];
};

/** `items` of a pack, each citing its source as its producer named it. */
const recalledItems = (items: Pack["items"]): RecalledItem[] =>
  items.map(({ source, version, position, text, whole, found, readAt }) => ({
    source: sourceRefOf(source),
    version,
    position,
    text,
    whole,
    found,
    ...(readAt === undefined ? {} : { readAt }),
  }));

/**
 * The store each memory `findings` found is in (`findingsOf`: the shared
 * store's first, then the reader's own), by id.
 */
const storesOf = (findings: readonly Finding[]): Map<string, MemoryStore> =>
  new Map(
    findings.flatMap(({ memories }, at) =>
      [...memories.words, ...memories.entities, ...memories.rivals].map(
        ({ id }) => [id, at === 0 ? "shared" : "own"] as const
      )
    )
  );

/**
 * What a pack hands over, as one comparable value: each item's citation,
 * text and how it was found, the memories by id, the contested facts, the
 * words it says were not found and whether it was cut short. A memory's
 * way of being found is left out: the model is never told it (turn-recall.ts
 * `forModel`), and `isThin` reads a memory found by words or by entities
 * alike.
 */
const handedOver = ({
  items,
  memories,
  contested,
  notFound,
  truncated,
}: Pack): string =>
  JSON.stringify([
    items.map(({ source, version, position, text, found }) => [
      source,
      version,
      position,
      text,
      found,
    ]),
    memories.map(({ memory }) => memory),
    contested.map(({ about, attribute, memories: sides }) => [
      about,
      attribute,
      sides,
    ]),
    notFound,
    truncated,
  ]);

/**
 * Whether `pack`, packed from `findings`, hands over anything else than
 * the pack of the shared store's finding alone would: an item or memory
 * of the reader's own store, the same items in another order (an own
 * passage the budget left out still took a rank), or only a word it found
 * that is then not said not found, or a passage of it the budget left
 * out. Built again in memory from what was found, with no other read. An
 * own match that changes nothing handed over (one ranked past what a way
 * lists, say) gives nothing only the person may read.
 */
const differsByOwn = (
  { question, budget }: RecallRequest,
  [shared, own]: Findings,
  pack: Pack
): boolean =>
  own !== undefined &&
  !foundNothing(own) &&
  handedOver(pack) !==
    handedOver(packAcross(question, budget.tokens, [shared]));

/** A person's use of memories, per store (`usedOf`), for its requests. */
type Used = Record<MemoryStore, NonNullable<RecallRequest["used"]>>;

/**
 * When `personId` last used each memory they used, at or before `until`:
 * when a recall as them last handed it over in their own chat, as their
 * Workspace keeps it with the run (workspace.ts `memoriesUsed`), per
 * store, for each store's recall to rank by (the contract's `used`), so a
 * memory they never use fades among equals and is never dropped. Their
 * own use alone, and only in the requests: no store keeps it. Read
 * alongside the question's embedding, within the same bound
 * (`questionVectorMs`), so it adds no wait to a recall that has one. A
 * ranking hint: a lookup that fails or is slow leaves the recall unranked
 * by use, logged by the error's name alone, never failed.
 */
const usedOf = async (
  env: Pick<Env, "WORKSPACES" | "DURABLE_OBJECT_JURISDICTION">,
  personId: string,
  until: Date
): Promise<Used> => {
  try {
    return await withinTime(
      async () =>
        await workspace(env, personalWorkspaceId(personId)).memoriesUsed(
          until.getTime()
        ),
      questionVectorMs
    );
  } catch (error) {
    log.warn("brain.recall.without_use", {
      error: error instanceof Error ? error.name : "unknown",
    });
  }
  return { own: new Map(), shared: new Map() };
};

/** A version as a key of the Brain names it, as one string. */
const versionKeyOf = ({
  source,
  version,
}: {
  source: string;
  version: number;
}): string => `${version}:${source}`;

/**
 * What `check` answers of `asked`, asked of at most `readableCheckMax`
 * at a time (the store's bound on one check), all at once.
 */
const checkedInParts = async <T, R>(
  asked: readonly T[],
  check: (part: T[]) => Promise<R[]>
): Promise<R[]> => {
  const parts = Array.from(
    { length: Math.ceil(asked.length / readableCheckMax) },
    (_, at) => asked.slice(at * readableCheckMax, (at + 1) * readableCheckMax)
  );
  const answered = await Promise.all(
    parts.map(async (part) => await check(part))
  );
  return answered.flat();
};

/** Of `versions` (keys), those `reader` may read in `store` now. */
const readableIn = async (
  store: Brain,
  reader: Reader,
  versions: readonly { source: string; version: number }[]
): Promise<{ source: string; version: number }[]> =>
  await checkedInParts(
    versions,
    async (part) => await store.readableVersions({ versions: part, reader })
  );

/** Of `memories` (ids), those `reader` may read in `store` now, not retired. */
const readableMemoriesIn = async (
  store: Brain,
  reader: Reader,
  memories: readonly string[]
): Promise<string[]> =>
  await checkedInParts(
    memories,
    async (part) => await store.readableMemories({ memories: part, reader })
  );

const factKeyOf = ({ about, attribute }: Pick<Memory, "about" | "attribute">) =>
  JSON.stringify([about, attribute]);

const closeByMeaning = (hit: { score: number }) => hit.score >= 0.5;

/**
 * A weak automatic match can block every later connector call. For example,
 * "mail" alone brings a team's inbox notes into a request to check email.
 * Keep a restricted answer when the question names an entity, has an exact
 * match, shares two telling words (one if there is only one), or matches by
 * meaning well above the search floor. With the shipped model the team's
 * inbox note scored below 0.50 on unrelated mail tasks and above it on the
 * questions about that note. Explicit searches keep the full search floor.
 */
const sharedForTurn = async (
  store: Brain,
  request: RecallRequest,
  reader: Reader,
  shared: Finding,
  used: Used["shared"]
): Promise<Finding> => {
  const minimum = Math.min(2, termsOf(request.question).telling.length);
  const strong = (hit: { words: number }) => hit.words >= minimum;
  const { words, stopWords, exact, meaning, memories } = shared;
  if (
    stopWords.length === 0 &&
    words.every(strong) &&
    meaning.every(closeByMeaning) &&
    memories.words.every(strong) &&
    memories.entities.every((hit) => hit.step === 0)
  ) {
    return shared;
  }
  const versions = new Map(
    [...words, ...stopWords, ...meaning, ...exact].map((hit) => [
      versionKeyOf(hit),
      { source: hit.source, version: hit.version },
    ])
  );
  const matched = [...memories.words, ...memories.entities, ...memories.rivals];
  const ids = new Set(matched.map(({ id }) => id));
  const [visible, readable] = await Promise.all([
    readableIn(store, reader, [...versions.values()]),
    readableMemoriesIn(store, reader, [...ids]),
  ]);
  if (visible.length === versions.size && readable.length === ids.size) {
    return shared;
  }
  const open = new Set(visible.map(versionKeyOf));
  const restricted = (hit: { source: string; version: number }) =>
    !open.has(versionKeyOf(hit));
  const allowed = new Set(readable);
  // Count every side when deciding whether a contested fact is restricted.
  // Never show just the company side of a disagreement the person can see.
  const contested = new Set<string>();
  const checkSides = (hits: readonly Memory[]) => {
    for (const hit of hits) {
      if (hit.contested && !allowed.has(hit.id)) {
        contested.add(factKeyOf(hit));
      }
    }
  };
  checkSides(matched);
  const common = (hit: Memory) =>
    allowed.has(hit.id) && !contested.has(factKeyOf(hit));
  // The index finds candidates containing the words in any order.
  const parts = exactsOf(request.question);
  if (
    exact.some(
      (hit) => restricted(hit) && foundIn(hit.text, parts, hit.parts).length > 0
    ) ||
    words.some((hit) => strong(hit) && restricted(hit)) ||
    meaning.some((hit) => closeByMeaning(hit) && restricted(hit)) ||
    memories.entities.some((hit) => hit.step === 0 && !common(hit)) ||
    memories.words.some((hit) => strong(hit) && !common(hit))
  ) {
    return shared;
  }
  // Rebuild terms, caps and contested groups from the company search.
  // Reuse the already ranked public meaning hits without another vector scan.
  const company = await store.find({
    question: request.question,
    budget: request.budget,
    reader,
    used,
    ...(request.asOf === undefined ? {} : { asOf: request.asOf }),
    ...(request.only === undefined ? {} : { only: request.only }),
  });
  // Keep only memories both readers found. The company alone may see an
  // older fact that a team correction superseded, or a different dispute.
  for (const list of Object.values(company.memories)) {
    checkSides(list);
  }
  return {
    ...company,
    meaning: meaning.filter((hit) => !restricted(hit)),
    memories: {
      words: company.memories.words.filter(common),
      entities: company.memories.entities.filter(common),
      rivals: company.memories.rivals.filter(common),
    },
  };
};

/**
 * `recallAs`'s pack, with what it was packed from: the request, what each
 * store found and the pack as the stores' contract gives it.
 */
const packedAs = async (
  env: BrainEnv &
    ReaderEnv &
    Pick<Env, "EMBEDDER" | "MODEL_FILES" | "WORKSPACES">,
  personId: string,
  recall: Recall,
  mode: "automatic" | "search" = "search"
): Promise<{
  pack: RecalledPack;
  request: RecallRequest;
  findings: Findings;
  packed: Pack;
}> => {
  // Ranked by their use only where the answer reaches them alone: a
  // recall as their teams or the company (a channel, a thread, a turn
  // they didn't start, code) is ordered as for anyone, and
  // their Workspace isn't asked.
  const [{ request, company }, used] = await Promise.all([
    recallRequestAs(env, personId, recall, mode),
    reachOf(recall) === "person"
      ? usedOf(env, personId, recall.asOf ?? new Date())
      : undefined,
  ]);
  const found = await findingsOf(env, request, used);
  const findings: Findings =
    company && used && found[1]
      ? [
          await sharedForTurn(
            brain(env),
            request,
            company,
            found[0],
            used.shared
          ),
          found[1],
        ]
      : found;
  const packed = packAcross(request.question, request.budget.tokens, findings);
  const { items, memories, contested, notFound, truncated } = packed;
  const stores = storesOf(findings);
  const recalledMemories = memories.map((memory) => {
    const store = stores.get(memory.memory);
    // A packed memory is one a store found: never one of none.
    if (store === undefined) {
      throw new Error("A packed memory no store found");
    }
    return {
      ...memory,
      store,
      source: versionRefOf(memory.source),
      said: saidOf(memory, personId),
    };
  });
  return {
    pack: {
      items: recalledItems(items),
      memories: recalledMemories,
      contested,
      notFound,
      truncated,
    },
    request,
    findings,
    packed,
  };
};

/**
 * `recallAs`'s pack, and beside it whether the person's own store, where
 * everything only they may read is kept, made it differ from what the
 * shared store alone would hand over (`fromOwn`, `differsByOwn`): an item
 * or a memory of it, or only which words it says were not found or that
 * it was cut short. Core's own bookkeeping for marking the chat it goes to
 * (private-reads.ts, turn-recall.ts), never part of what recall answers,
 * nor handed to the model, code or a page.
 */
export const recallOwnedAs = async (
  env: BrainEnv &
    ReaderEnv &
    Pick<Env, "EMBEDDER" | "MODEL_FILES" | "WORKSPACES">,
  personId: string,
  recall: Recall,
  mode: "automatic" | "search" = "search"
): Promise<{ pack: RecalledPack; fromOwn: boolean }> => {
  const { pack, request, findings, packed } = await packedAs(
    env,
    personId,
    recall,
    mode
  );
  return { pack, fromOwn: differsByOwn(request, findings, packed) };
};

/**
 * A pack of what the member `personId` may read for `question`, as core
 * counts them now, within `budget.tokens` (the Brain's estimate,
 * `tokensOf`), and, with `asOf`, of each source as it was then: the
 * Brain's `recall`, by words, exact parts, the entities the question
 * names and meaning: passages and memories, each
 * citing its source, version and place, and the contested facts among
 * them; what was not found and whether the budget cut it short, all from
 * what they may read alone. With `personal`, from the shared store and
 * their own together, packed as one store holding both would pack them
 * (`packAcross`); without, from the shared store alone, as their teams
 * may read it, or with `company` as the company and, of `teams`, those they
 * are in. Refused once they are no longer a member, or when `personId`
 * isn't an ID. Each memory names the store it is in. What the chat hands
 * its model before a question (turn-recall.ts, each memory pinned and
 * checked again before every later request: `readableMemoriesAs`) and the
 * Brain page's search show. Code (`recallFor`) takes passages alone
 * (`recallPassagesAs`).
 */
export const recallAs = async (
  env: BrainEnv &
    ReaderEnv &
    Pick<Env, "EMBEDDER" | "MODEL_FILES" | "WORKSPACES">,
  personId: string,
  recall: Recall
): Promise<RecalledPack> => {
  const { pack } = await packedAs(env, personId, recall);
  return pack;
};

/**
 * A pack of the passages alone that the member `personId` may read for
 * `question`, as `recallAs` finds them, the whole budget theirs: the
 * stores find passages alone, so no memory is read,
 * takes room, reaches the caller, or counts as found in `notFound`, and
 * no memory way can fail the recall. What code recalls (`recallFor`, the
 * SDK's `BrainPack`).
 */
export const recallPassagesAs = async (
  env: BrainEnv & ReaderEnv & Pick<Env, "EMBEDDER" | "MODEL_FILES">,
  personId: string,
  recall: Recall
): Promise<RecalledPassages> => {
  // Code can never name a personal reader. Only sources the SDK can
  // cite may compete for a place in its pack.
  const { request } = await recallRequestAs(
    env,
    personId,
    { ...recall, personal: false },
    "sdk"
  );
  const { items, notFound, truncated } = packAcross(
    request.question,
    request.budget.tokens,
    await findingsOf(env, request)
  );
  return { items: recalledItems(items), notFound, truncated };
};

/** Where an item of a pack is: its source, version and place. */
const placeOf = ({ source, version, position }: RecalledItem): string =>
  JSON.stringify([sourceKeyOf(source), version, position]);

/** A memory, by its store and id, as one string. */
export const memoryKeyOf = ({ store, memory }: StoredMemoryPlace): string =>
  JSON.stringify([store, memory]);

/** A passage of a pack as the Brain counts it (`packItemTokens`). */
const itemTokens = (item: RecalledItem): number =>
  packItemTokens({ ...item, source: sourceKeyOf(item.source) });

/** A memory of a pack as the Brain counts it (`packMemoryTokens`). */
const memoryTokens = (memory: RecalledMemory): number =>
  packMemoryTokens({
    ...memory,
    source:
      memory.source === null
        ? null
        : {
            source: sourceKeyOf(memory.source.source),
            version: memory.source.version,
          },
  });

/**
 * The tokens `pack` takes, as the Brain counts them (`packItemTokens`,
 * `packMemoryTokens`): never more than the budget it was packed within.
 */
export const recalledTokens = ({ items, memories }: RecalledPack): number =>
  items.reduce((sum, item) => sum + itemTokens(item), 0) +
  memories.reduce((sum, memory) => sum + memoryTokens(memory), 0);

/**
 * Of two copies of one memory, the fuller: the one that takes more of the
 * budget holds all the other does (its statement, then its quote, then the
 * passage around it: a memory's quote and passage are its own, whatever
 * the question), `one` on a tie.
 */
const fuller = (
  one: RecalledMemory,
  other: RecalledMemory | undefined
): RecalledMemory =>
  other !== undefined && memoryTokens(other) > memoryTokens(one) ? other : one;

/**
 * The copies of one passage two recalls hold, `one` and `other` (if any):
 * one of them when its text holds the other's (the whole passage, or the
 * same excerpt), else both. Each recall chose its excerpt for its own
 * question (pack.ts `quoteOf`), so neither need hold the other: the
 * opening one found and the answer the other did are both kept, which
 * both recalls' budgets already paid for.
 */
const excerpts = (
  one: RecalledItem,
  other: RecalledItem | undefined
): RecalledItem[] => {
  if (other === undefined || one.text.includes(other.text)) {
    return [one];
  }
  return other.text.includes(one.text) ? [other] : [one, other];
};

/**
 * Two recalls for one reader as one pack, `second` packed within what
 * `first` left of the budget (`recalledTokens`), so nothing of either is
 * left out for room: the first's passages and memories in their order,
 * then the second's others in theirs. A memory both hold is held once, as
 * the fuller copy, which holds all the other does. A passage both hold
 * (the same place of the same version) is held once when one excerpt
 * holds the other, else as both excerpts, the second's right after the
 * first's (`excerpts`). So nothing shows less than either recall gave,
 * and the pack takes no more than both did: within the budget. What was
 * not found is the second's (asked for what the first meant), true of the
 * pack. A
 * contested fact is listed with every side either recall listed: each
 * packed every side of a fact or none. Cut short when either was.
 */
export const mergeRecalled = (
  first: RecalledPack,
  second: RecalledPack
): RecalledPack => {
  const secondItems = new Map(
    second.items.map((item) => [placeOf(item), item])
  );
  const secondMemories = new Map(
    second.memories.map((memory) => [memoryKeyOf(memory), memory])
  );
  const firstPlaces = new Set(first.items.map((item) => placeOf(item)));
  const firstKeys = new Set(
    first.memories.map((memory) => memoryKeyOf(memory))
  );
  const facts = new Map<string, Pack["contested"][number]>();
  for (const { about, attribute, memories } of [
    ...first.contested,
    ...second.contested,
  ]) {
    const key = factKeyOf({ about, attribute });
    const sides = facts.get(key)?.memories ?? [];
    facts.set(key, {
      about,
      attribute,
      memories: [...new Set([...sides, ...memories])],
    });
  }
  return {
    items: [
      ...first.items.flatMap((item) =>
        excerpts(item, secondItems.get(placeOf(item)))
      ),
      ...second.items.filter((item) => !firstPlaces.has(placeOf(item))),
    ],
    memories: [
      ...first.memories.map((memory) =>
        fuller(memory, secondMemories.get(memoryKeyOf(memory)))
      ),
      ...second.memories.filter(
        (memory) => !firstKeys.has(memoryKeyOf(memory))
      ),
    ],
    contested: [...facts.values()],
    notFound: second.notFound,
    truncated: first.truncated || second.truncated,
  };
};

/**
 * Version `version` of `source`, current or history, whole, for the
 * member `personId`: only if they are among that version's readers and
 * the current version's, so narrowing a source's readers hides its
 * history from those taken off. Both are read with the teams core counts
 * them in now: someone who joins a team reads the history that team
 * could read from before they joined. `null` when there is none or they
 * may not, alike. Asked of the shared store first, and of their own only
 * when the shared one has no version they may read: a source is in one of
 * them (`keptIn`), and a shared one stays readable whatever their own
 * store does. Refused once they are no longer a member. For the server
 * only, as `addSource`.
 */
export const readSourceVersionAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted: { source: SourceRef; version: number }
): Promise<SourceVersion | null> => {
  const { source, version } = checked(versionRefSchema, wanted);
  const reader = await personReaderOf(env, personId);
  const request = { source: sourceKeyOf(source), version, reader };
  const read =
    (await brain(env).readVersion(request)) ??
    (await ownBrainOf(env, reader)?.readVersion(request)) ??
    null;
  return read === null
    ? null
    : { source, version, text: read.text, addedAt: read.addedAt };
};

/** Where a page of a listing starts: after this source, as its producer named it. */
export interface SourcesAfter {
  addedAt: Date;
  source: SourceRef;
}

const sourcesAfterSchema = z.strictObject({
  addedAt: z.date(),
  source: sourceRefSchema,
});

/**
 * A source, as a listing names it: its current version, when that was
 * added, its first line (of its first passage, as its text gives it, for
 * a title: empty when that passage opens with no line of text), whether
 * it is the reader's alone (nobody else may read it, admins included),
 * and how many of its versions the reader may read.
 */
export interface ListedSource {
  source: SourceRef;
  version: number;
  addedAt: Date;
  firstLine: string;
  personal: boolean;
  versions: number;
  /** When its current version was last read where it lives, if its producer said. */
  readAt?: Date;
}

/** A page of sources, and where the next one starts: null at the last. */
export interface SourcePage {
  sources: ListedSource[];
  next: SourcesAfter | null;
}

/**
 * The shared connections whose audience holds the member
 * `personId` now, as their own reader does (`personReaderOf`): those
 * whose kept reads every read of theirs may return (GRA-1831), by ID.
 * Refused once they are no longer a member.
 */
export const readableConnectionsOf = async (
  env: ReaderEnv,
  personId: string
): Promise<string[]> => {
  const { groups } = await personReaderOf(env, personId);
  return groups.flatMap((group) =>
    group.startsWith(connectionPrefix)
      ? [group.slice(connectionPrefix.length)]
      : []
  );
};

/** A source listed, with the opening of its current version's text. */
export interface OpenedSource extends ListedSource {
  /** Its text's first characters, as the Brain keeps them for a listing. */
  opening: string;
}

/**
 * A page of the sources whose keys start with one of `prefixes` that
 * the member `personId` may read, newest first by when their current
 * version was added, after `after` when given: what they may not read
 * takes no place in it. Of the shared store and their own, merged as one
 * store holding both would list them (`sourcesAcross`); the shared one's
 * alone while their own store fails (`ownOr`). Refused once they are no
 * longer a member.
 */
const openedSourcesAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  prefixes: readonly string[],
  after: SourcesAfter | undefined
): Promise<{ sources: OpenedSource[]; next: SourcesAfter | null }> => {
  const from =
    after === undefined ? undefined : checked(sourcesAfterSchema, after);
  const reader = await personReaderOf(env, personId);
  const request = {
    reader,
    prefixes: [...prefixes],
    ...(from === undefined
      ? {}
      : { after: { addedAt: from.addedAt, source: sourceKeyOf(from.source) } }),
  };
  const { sources, more } = sourcesAcross(
    await Promise.all([
      brain(env).listSources(request),
      ownOr(
        async () =>
          (await ownBrainOf(env, reader)?.listSources(request)) ?? {
            sources: [],
            more: false,
          },
        {
          sources: [],
          more: false,
        }
      ),
    ])
  );
  const listed = sources.map(
    ({
      source,
      version,
      addedAt,
      opening,
      personal,
      versions,
      readAt,
    }): OpenedSource => ({
      source: sourceRefOf(source),
      version,
      addedAt,
      firstLine: firstLineOf(opening),
      opening,
      personal,
      versions,
      ...(readAt === undefined ? {} : { readAt }),
    })
  );
  const last = listed.at(-1);
  return {
    sources: listed,
    next:
      more && last !== undefined
        ? { addedAt: last.addedAt, source: last.source }
        : null,
  };
};

/**
 * A page of the sources the member `personId` may read, of every
 * producer's kind (never an instruction file), newest first by when their
 * current version was added, after `after` when given (`openedSourcesAs`).
 * Refused once they are no longer a member.
 */
export const listSourcesAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  { after }: { after?: SourcesAfter } = {}
): Promise<SourcePage> => {
  const { sources, next } = await openedSourcesAs(
    env,
    personId,
    listedKinds.map((kind) => `${kind}:`),
    after
  );
  return {
    sources: sources.map(({ opening: _opening, ...listed }) => listed),
    next,
  };
};

/** Where a page of a listing by what sources are about starts. */
export interface AboutAfter {
  at: Date;
  source: SourceRef;
}

const aboutAfterSchema = z.strictObject({
  at: z.date(),
  source: sourceRefSchema,
});

/** A synced source, as a listing by what it is about names it. */
export interface AboutSource {
  source: SourceRef;
  /** Its current version, the one its facts were read with. */
  version: number;
  about: SyncAbout;
}

/** What a listing by what sources are about asks for (`OwnSyncedReader.about`). */
export interface AboutWanted {
  kind: "mail" | "event";
  from: Date;
  until: Date;
  after?: AboutAfter;
  order?: "latest" | "earliest";
}

/**
 * The member's own synced items, for one task that reads many of them
 * (the Home brief, home-brief.ts). Every read asks their own store alone,
 * under its own reader rule (in its SQL) and its erasure checks, as the
 * reader `ownSyncedReaderAs` resolved.
 */
export interface OwnSyncedReader {
  /**
   * A page of what the syncs of `connectionId` kept for them whose facts
   * are of `kind` and whose time is at or after `from` and before
   * `until`, latest first (or `order` `earliest`), after `after` when
   * given. Fails when their store does, as an empty page would read as a
   * day with nothing in it.
   */
  about: (
    connectionId: string,
    wanted: AboutWanted
  ) => Promise<{ sources: AboutSource[]; next: AboutAfter | null }>;
  /**
   * A synced message or event and its own body, with the current facts.
   * A stale citation, a missing source or facts, and a refused read all
   * answer `null`. A refresh may update facts without changing the text.
   */
  version: (wanted: {
    source: SourceRef;
    version: number;
  }) => Promise<(SourceVersion & { about: SyncAbout; body: string }) | null>;
  /** Whether `connectionId` has any readable mail or event facts yet. */
  holds: (connectionId: string) => Promise<boolean>;
}

/** The start of the keys of what the syncs of `connectionId` kept. */
const syncPrefixOf = (connectionId: string): string =>
  `sync:${checked(connectionIdSchema, connectionId)}/`;

/**
 * The member `personId`'s own synced items as one reader
 * (`OwnSyncedReader`): resolved once here, as each `...As` read resolves
 * it (`personReaderOf`), rather than at every page and item, which would
 * spend a task's subrequests on reading the same person again. Facts and
 * the items of a person's own personal syncs are kept only in their own
 * store (`onlyInOwnStore`), so the shared store is never asked: nothing
 * of theirs is there, and nothing shared is read through this. Naming a
 * connection grants nothing: only what the store's rule lets this reader
 * read is listed or read. Refused once they are no longer a member. A
 * change of their membership after this is resolved isn't seen by its
 * reads, as a `...As` read under way doesn't see it either: whoever keeps
 * what was read checks them again where it keeps it (home-rpc.ts). Their
 * erasure is: their store refuses every read once it began.
 */
export const ownSyncedReaderAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string
): Promise<OwnSyncedReader> => {
  const reader = await personReaderOf(env, personId);
  const own = ownBrain(env, reader.person);
  return {
    about: async (connectionId, wanted) => {
      const after =
        wanted.after === undefined
          ? undefined
          : checked(aboutAfterSchema, wanted.after);
      const { sources, more } = await own.listAbout({
        reader,
        kind: wanted.kind,
        prefixes: [syncPrefixOf(connectionId)],
        from: wanted.from,
        until: wanted.until,
        ...(wanted.order === undefined ? {} : { order: wanted.order }),
        ...(after === undefined
          ? {}
          : { after: { at: after.at, source: sourceKeyOf(after.source) } }),
      });
      const listed = sources.map(({ source, version, about }) => ({
        source: sourceRefOf(source),
        version,
        about,
      }));
      const last = listed.at(-1);
      return {
        sources: listed,
        next:
          more && last !== undefined
            ? { at: new Date(last.about.at), source: last.source }
            : null,
      };
    },
    version: async (wanted) => {
      const { source, version } = checked(versionRefSchema, wanted);
      if (source.producer !== "sync") {
        return null;
      }
      const read = await own.readVersion({
        source: sourceKeyOf(source),
        version,
        reader,
        withAbout: true,
      });
      if (read?.about === undefined) {
        return null;
      }
      const { about, addedAt, text } = read;
      const start = text.length - about.bodyLength;
      const body = text.slice(start);
      if (start < 0 || !body.isWellFormed()) {
        // A corrupt boundary must neither reveal headers as body nor
        // prevent the owner from reading unrelated messages.
        log.warn("brain.sync.invalid_body_boundary", {});
        return null;
      }
      return { source, version, text, addedAt, about, body };
    },
    holds: async (connectionId) => {
      const { sources } = await own.listSources({
        reader,
        prefixes: [syncPrefixOf(connectionId)],
        withAbout: true,
        limit: 1,
      });
      return sources.length > 0;
    },
  };
};

/** A version of a source, as a listing names it. */
export interface ListedVersion {
  version: number;
  addedAt: Date;
}

/** A page of versions, and the version the next one starts below: null at the last. */
export interface VersionPage {
  versions: ListedVersion[];
  before: number | null;
}

const versionsWantedSchema = z.strictObject({
  source: sourceRefSchema,
  before: z.int().positive().optional(),
});

/**
 * A page of the versions of `source` the member `personId` may read,
 * newest first, below `before` when given: only while they may read its
 * current version, as `readSourceVersionAs` reads them; none, alike, for
 * a source there isn't. Of the shared store, and of their own only when
 * the shared one lists none of it: a source is in one of them, and a
 * shared one's history stays listed whatever their own store does.
 * Refused once they are no longer a member.
 */
export const listVersionsAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted: { source: SourceRef; before?: number }
): Promise<VersionPage> => {
  const { source, before } = checked(versionsWantedSchema, wanted);
  const reader = await personReaderOf(env, personId);
  const request = {
    source: sourceKeyOf(source),
    reader,
    ...(before === undefined ? {} : { before }),
  };
  const shared = await brain(env).listVersions(request);
  const { versions, more } =
    shared.versions.length > 0
      ? shared
      : ((await ownBrainOf(env, reader)?.listVersions(request)) ?? shared);
  const last = versions.at(-1);
  return {
    versions: versions.map(({ version, addedAt }) => ({ version, addedAt })),
    before: more && last !== undefined ? last.version : null,
  };
};

// Erasure: for good, apart from ordinary removal, where a new version
// keeps the one before as history. Each erasure is in the Brain's ledger
// before it returns, and nothing it covers is found or read from then on;
// the Brain deletes the rest on core's clock, its files included once no
// version holds them, and erases it again after a restore of its store.
// For core's server code only, once whoever asks may erase it: neither
// function checks, and both answer alike whatever there was to erase.

const sourceErasureSchema = z.strictObject({
  source: sourceRefSchema,
  readers: sourceReadersSchema,
  reason: z.enum(erasureReasons),
  asGroup: z.literal(true).optional(),
});

// Only an admin's erasure of a person: a withdrawal erases what is
// withdrawn as its source (`eraseSource`), and the person stays a member.
const personErasureSchema = z.strictObject({
  personId: idSchema,
  reason: z.literal("person_erased"),
});

/**
 * Erases `request` from `personId`'s own store, then closes its key in the
 * shared store: the one way anything kept in a person's own store is
 * erased (`eraseSource`, `eraseOwnGroup`), so every such erasure is in
 * the shared ledger, which staff's erasure lookup reads (brain-report.ts),
 * and none is answered "not erased" there. The shared entry is the key's
 * hash and a time, never content; the shared store holds nothing under
 * the key, and holds no group (it ignores `asGroup`). Only once the own
 * store returned: the shared ledger never says erased while a copy can
 * be read or come back after a restore. A failure of either throws, and
 * the caller's retry does both, in order; both are safe to repeat.
 * Answers what the own store answered.
 */
const erasedFromOwnStore = async (
  env: BrainEnv,
  personId: string,
  request: SourceErasure
): Promise<Awaited<ReturnType<Brain["eraseSource"]>>> => {
  const answered = await ownBrain(env, personId).eraseSource(request);
  await brain(env).eraseSource({
    source: request.source,
    reason: request.reason,
  });
  return answered;
};

/**
 * Erases `source` for good: every version, with everything kept of it,
 * and every source added in it as their group (`addSource`), all in one
 * call to the store. Its key is closed: a later add of it, or in it as a
 * group, is refused, so a producer's late retry never brings it back. Safe to repeat. For a producer's deletion
 * for good, or the end of its retention. `readers` are the source's, as
 * its producer adds it: its key is closed in the person's own store when
 * they name one, then in the shared store (`keptIn`).
 *
 * Only a call that returned is in the Brain's ledger. A call that fails
 * or throws must be retried until it succeeds: until then, a restore of
 * the Brain's store can bring the source back.
 */
export const eraseSource = async (
  env: BrainEnv,
  erased: {
    source: SourceRef;
    readers: SourceReaders;
    reason: ErasureReason;
    /**
     * That `source` is a group's (`addSource`'s `group`), though no add
     * may have named it yet: its person's own store erases it as one, so
     * every key under it stays refused, even after a restore of that
     * store. For one person's own alone; the shared store holds no group.
     */
    asGroup?: true;
  }
): Promise<void> => {
  const { source, readers, reason, asGroup } = checked(
    sourceErasureSchema,
    erased
  );
  const request = { source: sourceKeyOf(source), reason };
  if (readers.kind === "owner") {
    await erasedFromOwnStore(env, readers.personId, {
      ...request,
      ...(asGroup === undefined ? {} : { asGroup }),
    });
    return;
  }
  await brain(env).eraseSource(request);
};

const sourceRemovalSchema = z.strictObject({
  source: sourceRefSchema,
  readers: sourceReadersSchema,
});

/**
 * Takes `source` out of use for good and keeps its history (the Brain's
 * `removeSources`): from when it returns, nothing of it is found, listed
 * or read by anyone, what was drawn from it included, and nothing new is
 * drawn from it; its key is closed, so an add to it is refused
 * (`brain.source_removed`), and nothing puts it back in use. An export
 * holds it removed. `eraseSource` still erases it for good. `readers`
 * are the source's, as its producer adds it: the store they name holds
 * it. For core's server code only, once whoever asks may remove it. Safe
 * to repeat, and answers alike whatever there was.
 */
export const removeSource = async (
  env: BrainEnv,
  removed: { source: SourceRef; readers: SourceReaders }
): Promise<void> => {
  const { source, readers } = checked(sourceRemovalSchema, removed);
  const store =
    readers.kind === "owner" ? ownBrain(env, readers.personId) : brain(env);
  await store.removeSources({ sources: [sourceKeyOf(source)] });
};

const sharedRemovalSchema = z.array(sourceRefSchema);

/**
 * Takes `sources`, each one the shared store holds, out of use there as
 * `removeSource` takes one: each batch of up to `removalsMax` (the store's
 * own bound) in one call and one transaction of the store. Safe to repeat.
 * For the onboarding's team claims that stop standing, before the change
 * that drops them commits (GRA-1946).
 */
export const removeSharedSources = async (
  env: BrainEnv,
  sources: readonly SourceRef[]
): Promise<void> => {
  const keys = checked(sharedRemovalSchema, sources).map((source) =>
    sourceKeyOf(source)
  );
  const store = brain(env);
  for (let at = 0; at < keys.length; at += removalsMax) {
    // oxlint-disable-next-line no-await-in-loop -- one batch at a time
    await store.removeSources({ sources: keys.slice(at, at + removalsMax) });
  }
};

const ownRemovalSchema = z.strictObject({
  personId: idSchema,
  sources: z.array(sourceRefSchema).min(1).max(removalsMax),
});

/**
 * Takes `sources`, each one `personId`'s alone, out of use in their own
 * store, as `removeSource` takes one, all in one call and one transaction
 * of the store (up to `removalsMax`). Safe to repeat.
 */
export const removeOwnSources = async (
  env: BrainEnv,
  removed: { personId: string; sources: readonly SourceRef[] }
): Promise<void> => {
  const { personId, sources } = checked(ownRemovalSchema, removed);
  await ownBrain(env, personId).removeSources({
    sources: sources.map((source) => sourceKeyOf(source)),
  });
};

const ownGroupErasureSchema = z.strictObject({
  personId: idSchema,
  group: sourceRefSchema,
  reason: z.enum(erasureReasons),
});

/**
 * Erases the group `group` (`addSource`'s `group`) from `personId`'s own
 * store, as `eraseSource` with `asGroup` does there: every source added
 * in it, in one call, and the group closed, so a later add in it is
 * refused, also after a restore of the store. For a group only their own
 * store can hold content of: what an agent read through their own
 * connection (core's `addSource` refuses a capture any other readers).
 * Its key is then closed in the shared ledger too, as every erasure from
 * an own store is (`erasedFromOwnStore`): a record, not content, so
 * staff's lookup answers erased for it. Answers how many sources it
 * erased, the same each time it is repeated (none once their store was
 * erased whole). Safe to repeat; one that throws, in either store, must
 * be repeated until it answers.
 */
export const eraseOwnGroup = async (
  env: BrainEnv,
  erased: { personId: string; group: SourceRef; reason: ErasureReason }
): Promise<number> => {
  const { personId, group, reason } = checked(ownGroupErasureSchema, erased);
  const answered = await erasedFromOwnStore(env, personId, {
    source: sourceKeyOf(group),
    reason,
    asGroup: true,
  });
  if (answered === undefined) {
    throw new Error("A person's own store answers what it erased");
  }
  return answered.sources;
};

/**
 * Erases what only `personId` may read, for an admin's erasure of the
 * person (`person_erased`): their own store, whole, the one place it is
 * kept (their uploads, chats and runs, their instruction file, their
 * memories, every version). Deleted for good, it holds nothing and takes
 * nothing from then on. Safe to repeat. What the shared store derived
 * about them, and what is in their own word there, is
 * `erasePersonShared`'s; what they shared with a team or everyone stays.
 *
 * Answers `erased` once it is all done, or `still_deleting` while their
 * own store waits out the time an add under way has to write a file
 * (about 15 minutes after the first call): no failure, so the caller
 * keeps the erasure pending, quietly, and calls again. Throws when it
 * failed (the record of an erasure couldn't be written, say).
 *
 * Only a call that answered `erased` is done. Until then, a restore of
 * the Brain's store can bring what it covers back.
 */
export const erasePerson = async (
  env: BrainEnv & ReaderEnv,
  erased: { personId: string; reason: "person_erased" }
): Promise<"erased" | "still_deleting"> => {
  const { personId, reason } = checked(personErasureSchema, erased);
  try {
    await ownBrain(env, personId).erasePerson({ person: personId, reason });
  } catch (error) {
    if (isStillDeleting(error)) {
      return "still_deleting";
    }
    throw error;
  }
  // Only once their store is erased, so no tick of it under way can write
  // the row again (the store counts its report as a write under way). A
  // failure throws, and the caller's retry removes it.
  await forgetOwnStoreHealth(env, personId);
  return "erased";
};

const sharedPersonErasureSchema = z.strictObject({
  personId: idSchema,
  // As sign-in kept it: the Brain checks it by its own identifier rule.
  email: z.string().min(1).nullable(),
});

/**
 * Erases every memory `writer` wrote in the shared store, learned up to
 * now (the Brain's `eraseWriter`): for an App whose data is reset or whose
 * store is deleted, `app:<id>`, as core names its code's writer. Hidden
 * from every read once it returns, recorded in the Brain's ledger so a
 * restore can't bring them back; what the writer adds afterwards is kept.
 * Answers when it was recorded and how many memories it covered, the same
 * on every repeat of `change` (one per store deletion, one per data reset
 * request), which erases nothing more: what one audit event of it says. A
 * call that throws must be repeated, with the same change, until it
 * answers.
 */
export const eraseWriter = async (
  env: BrainEnv,
  erased: { writer: string; reason: ErasureReason; change: string }
): Promise<Awaited<ReturnType<Brain["eraseWriter"]>>> =>
  await brain(env).eraseWriter(erased);

/**
 * Whether a person's erasure asked for at `askedAt` has had their own store
 * answer that it is still deleting for longer than the Brain allows
 * (`stillDeletingAtMostMs`: two graces and an item's time): then it is
 * stuck, and person-erasure.ts counts and logs it.
 */
export const stillDeletingTooLong = (
  askedAt: Date,
  now: Date = new Date()
): boolean => now.getTime() - askedAt.getTime() > stillDeletingAtMostMs;

// Exports and restores (@grasp-os/brain-next exports.ts, restore.ts): the
// company's Brain, for an admin; core's route checks who asks
// (brain-next-exports.ts). A person's own export (GRA-1839) is written in
// their own store, of what only they may read, and only they start and
// read it: the person is the one core's route verified, never one a
// request names.

const exportRefSchema = z.strictObject({ id: exportIdSchema });

/** An export, by its id. */
export type ExportRef = z.infer<typeof exportRefSchema>;

const exportFileRefSchema = exportRefSchema.extend({
  file: exportFileNameSchema,
});

/** A file of an export, by its id and name. */
export type ExportFileRef = z.infer<typeof exportFileRefSchema>;

type ExportEnv = Pick<
  Env,
  "BRAIN_STORE" | "DURABLE_OBJECT_JURISDICTION" | "CLIENT_ID"
>;

/**
 * The deployment an export is of, as its manifest names it: the client
 * the admin deployed, or `local` where none is set (local development and
 * on-prem, a deployment of its own). A restore refuses another's. On-prem
 * every install is `local`, so there the check tells little: an export
 * moved from one install's bucket to another's would pass it.
 */
const deploymentOf = (env: Pick<Env, "CLIENT_ID">): string =>
  env.CLIENT_ID ?? "local";

/**
 * Starts an export of the company's Brain, or answers with the one being
 * written. Refused as `brain.export_refused` while a restore runs.
 */
export const startBrainExport = async (
  env: ExportEnv
): Promise<{ id: string }> => {
  try {
    return await brain(env).startExport(deploymentOf(env));
  } catch (error) {
    // Refused for the state the Brain is in (a restore runs).
    if (error instanceof Error && error.message.startsWith(refusalPrefix)) {
      throw brainExportErrors.create("brain.export_refused");
    }
    throw error;
  }
};

/** Where export `ref` is: null when there is none. */
export const brainExportStatus = async (
  env: ExportEnv,
  ref: ExportRef
): Promise<ExportStatus | null> =>
  await brain(env).exportStatus(checked(exportRefSchema, ref));

/**
 * A file of done export `ref`: null for any other, alike, and for one the
 * ledger made stale.
 */
export const brainExportFile = async (
  env: ExportEnv,
  ref: ExportFileRef
): Promise<string | null> => {
  // A name the Brain's one rule of an export's files doesn't take names
  // no file: answered as such.
  const asked = exportFileRefSchema.safeParse(ref);
  return asked.success ? await brain(env).exportFile(asked.data) : null;
};

/**
 * Starts restoring the company's export `exportId` into the shared store,
 * which must hold nothing, the erasure ledger applied over all it brings
 * back; nothing is added to the store while it runs. `prepare` runs once
 * the Brain says the restore may start, before it does (core's route
 * installs Grasp's own skills there), and answers whether it is done: when
 * it isn't, the restore doesn't start, refused as
 * `brain.restore_unprepared`, to try again. A restore the Brain won't start (the store holds something, one is under way, or no whole
 * export of this deployment's company has that id) is refused as
 * `brain.restore_refused`. For an admin only: core's route checks.
 */
export const startBrainRestore = async (
  env: ExportEnv,
  exportId: string,
  prepare?: () => Promise<boolean>
): Promise<RestoreStatus> => {
  const id = checked(exportIdSchema, exportId);
  try {
    // Checked first, so `prepare` runs only for a restore that may start.
    await brain(env).checkRestore(id, deploymentOf(env));
    if (prepare !== undefined && !(await prepare())) {
      throw brainExportErrors.create("brain.restore_unprepared");
    }
    return await brain(env).startRestore(id, deploymentOf(env));
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(refusalPrefix)) {
      throw brainExportErrors.create("brain.restore_refused");
    }
    throw error;
  }
};

/**
 * Starts `person`'s own export, of what only they may read, or answers
 * with the one being written. Only for the person core verified.
 */
export const startOwnBrainExport = async (
  env: ExportEnv,
  person: string
): Promise<{ id: string }> =>
  await ownBrain(env, person).startOwnExport({
    person,
    deployment: deploymentOf(env),
  });

/**
 * The export `person`'s own store shows them: their most recent one,
 * whatever came of it; null when there is none. Only for the person core
 * verified.
 */
export const ownBrainExport = async (
  env: ExportEnv,
  person: string
): Promise<ExportStatus | null> =>
  await ownBrain(env, person).ownExport({ person });

/**
 * A file of `person`'s own done export `ref`: null for any other, alike,
 * and for one the ledger made stale. Only for the person core verified.
 */
export const ownBrainExportFile = async (
  env: ExportEnv,
  person: string,
  ref: ExportFileRef
): Promise<string | null> => {
  const asked = exportFileRefSchema.safeParse(ref);
  return asked.success
    ? await ownBrain(env, person).ownExportFile({ person, ...asked.data })
    : null;
};

/** Where the restore of the company's export `exportId` is: null when none was started. */
export const brainRestoreStatus = async (
  env: BrainEnv,
  exportId: string
): Promise<RestoreStatus | null> =>
  await brain(env).restoreStatus(checked(exportIdSchema, exportId));

// Instruction files: what people write for every chat to start with (the
// company's instructions and lasting facts, a person's own file, an App's
// and an agent's), each a source of its own under `instructions:`, kept
// whole and versioned, never indexed, so recall never returns one. Who
// may read each in the Brain: a person's file, and the file of an agent
// of their own (agents.ts), that person, in their own store alone
// (`keptIn`; the shared store refuses it); an App's, the App's group,
// which core puts in a reader only once they passed the builder check;
// the company's and the company's agents', the company. Which of them
// reaches which chat or run, and who may write each, is
// instruction-files.ts's rule; the functions here only name them for the
// Brain.

/** An App's group: only for a reader who builds the App. */
const appGroup = (appId: string): string => `app:${appId}`;

/** The longest prefix of an instruction file's key. */
const instructionKeyPrefixMax = `${instructionsKind}:person:`.length;

/**
 * The ID in an instruction file's key: never empty, no control
 * characters, the key in bounds.
 */
const instructionIdSchema = producerIdSchema(
  sourceIdMaxLength - instructionKeyPrefixMax
);

/**
 * An instruction file, by its scope: one of the company's two (its
 * instructions, and its lasting facts), one person's, one App's or one
 * agent's. The wire's `InstructionFileRef`, checked: a scope added to one
 * and not the other fails to compile.
 */
const instructionFileSchema = z.discriminatedUnion("scope", [
  z.strictObject({
    scope: z.literal("company"),
    name: z.enum(["instructions", "facts"]),
  }),
  z.strictObject({
    scope: z.literal("person"),
    personId: idSchema.pipe(instructionIdSchema),
  }),
  z.strictObject({ scope: z.literal("app"), appId: instructionIdSchema }),
  z.strictObject({ scope: z.literal("agent"), agentId: instructionIdSchema }),
]) satisfies z.ZodType<InstructionFileRef>;

/**
 * An instruction file as core places it: as named on the wire, or the
 * file of an agent of a person's own with that person (`ownerId`), which
 * is kept in their own store, readable by them alone. Only core names an
 * owner, from its own records: the wire never does (`instructionFileOf`).
 */
const placedFileSchema = z.union([
  instructionFileSchema,
  z.strictObject({
    scope: z.literal("agent"),
    agentId: instructionIdSchema,
    ownerId: idSchema.pipe(instructionIdSchema),
  }),
]);

/** An instruction file, by its scope, placed (above). */
export type InstructionFile = z.infer<typeof placedFileSchema>;

/**
 * `input` as an instruction file named on the wire, checked whole:
 * refused with `permission.invalid` when it isn't one, an owner among
 * what it names. For instruction-files.ts, which checks who may write a
 * file, and places an agent's, before it is added.
 */
export const instructionFileOf = (
  input: unknown
): z.infer<typeof instructionFileSchema> =>
  permissionErrors.parse("permission.invalid", instructionFileSchema, input);

/** The Brain's key for `file`: its scope is part of it. */
const instructionKeyOf = (file: InstructionFile): SourceId => {
  switch (file.scope) {
    case "company": {
      return `${instructionsKind}:company:${file.name}`;
    }
    case "person": {
      return `${instructionsKind}:person:${file.personId}`;
    }
    case "app": {
      return `${instructionsKind}:app:${file.appId}`;
    }
    case "agent": {
      return `${instructionsKind}:agent:${file.agentId}`;
    }
    default: {
      throw new Error("Unknown instruction file");
    }
  }
};

/** Who may read `file` in the Brain (above). */
const instructionAccessOf = (file: InstructionFile): Access => {
  switch (file.scope) {
    case "person": {
      return { kind: "owner", person: file.personId };
    }
    case "app": {
      return { kind: "audience", group: appGroup(file.appId) };
    }
    case "agent": {
      return "ownerId" in file
        ? { kind: "owner", person: file.ownerId }
        : { kind: "audience", group: companyGroup };
    }
    case "company": {
      return { kind: "audience", group: companyGroup };
    }
    default: {
      throw new Error("Unknown instruction file");
    }
  }
};

const newInstructionsSchema = z.strictObject({
  file: placedFileSchema,
  change: changeSchema,
  text: instructionsTextSchema,
  after: z.int().min(0),
});

/** A version of an instruction file, whole. */
export interface InstructionFileVersion {
  file: InstructionFile;
  version: number;
  text: string;
  addedAt: Date;
}

/**
 * Adds `text` as the next version of the instruction file `file`, over
 * its version `after` (0 for none), which every add names, so none
 * overwrites a version it never saw; the one before stays as history.
 * Refused over `instructionsMaxLength` UTF-16 units as a chat's prompt
 * holds it (`instructionsTooLong`, never shorter than the text), with
 * `instructions.too_large`, and with `instructions.changed` when `after`
 * is no longer the current version, and `brain.request_invalid` for an
 * add that isn't one, one without `after` among them. Every add that
 * lands makes a new version, even of the current text (the store's rule
 * for an add with `after`). Answers when that version was added, the
 * same on a repeat of its change. Empty text empties the file: a
 * version of its own, which nothing loads. While the Brain restores an
 * export, refused with `brain.restoring`, to be made again later.
 * `change` is as `addSource`'s.
 *
 * For instruction-files.ts only, which checks who may write `file` first:
 * nothing here does.
 */
export const addInstructionFile = async (
  env: BrainEnv,
  added: { file: InstructionFile; change: string; text: string; after: number }
): Promise<{ file: InstructionFile; version: number; addedAt: Date }> => {
  // Counted as a chat's prompt holds it, escaped, which is never shorter
  // than the text: the limit bounds what reaches a model.
  if (typeof added.text === "string" && instructionsTooLong(added.text)) {
    throw instructionFileErrors.create("instructions.too_large", {
      maxLength: instructionsMaxLength,
    });
  }
  const { file, change, after } = checked(newInstructionsSchema, added);
  const access = instructionAccessOf(file);
  const key = instructionKeyOf(file);
  // The store refuses a stale `after` (`staleVersion`); a person's editor
  // gets it as `instructions.changed`. 0 is the editor's "none yet", the
  // store's null.
  const { version, addedAt } = await whileNotRestoring(async () => {
    try {
      return await keptIn(
        env,
        key,
        access,
        async (store) =>
          await store.addInstructions({
            source: key,
            change,
            text: added.text,
            access,
            after: after === 0 ? null : after,
          })
      );
    } catch (error) {
      if (error instanceof Error && error.message === staleVersion) {
        throw instructionFileErrors.create("instructions.changed");
      }
      throw error;
    }
  });
  return { file, version, addedAt };
};

const instructionFilesSchema = z.array(placedFileSchema).max(currentReadMax);

/**
 * The current version of each of `wanted` that the member `personId` may
 * read, as core counts them now, whole, in the order given: their own
 * file and their own agents', the company's and its agents', and the App
 * `builtApp`'s, never another person's, another person's agent's or
 * another App's. A file never written is left out.
 * Refused once they are no longer a member.
 *
 * For instruction-files.ts, which picks the files a context gets and
 * passes `builtApp` only once they passed its builder check: that is
 * taken here on the caller's word, so no other code may pass it. And for
 * agent-app-access.ts, which reads an agent's file, never an App's, for
 * someone who may change the agent, as instruction-files.ts lets them.
 * (Exported only because core's Brain contract is reachable from this
 * file alone.)
 */
export const readInstructionFilesAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted: InstructionFile[],
  builtApp?: string
): Promise<InstructionFileVersion[]> => {
  const files = checked(instructionFilesSchema, wanted);
  const app =
    builtApp === undefined ? undefined : checked(instructionIdSchema, builtApp);
  // An instruction file is never a team's, so its reader is the person,
  // the company and the App they build, if any: not the teams core counts
  // them in.
  const { person } = await personReaderOf(env, personId);
  const groups =
    app === undefined ? [companyGroup] : [companyGroup, appGroup(app)];
  const reader = { person, groups };
  // A file only one person reads (theirs, or their own agent's) is in
  // their own store (`keptIn`): only the reader's own are asked of,
  // there, and their store only when one is wanted. Another person's is
  // left out as a file never written is, and their store is never
  // addressed.
  const ownFile = files.filter((file) => {
    const access = instructionAccessOf(file);
    return access.kind === "owner" && access.person === reader.person;
  });
  const sharedFiles = files.filter(
    (file) => instructionAccessOf(file).kind !== "owner"
  );
  const [fromShared, fromOwn] = await Promise.all([
    brain(env).readCurrent({
      sources: sharedFiles.map((file) => instructionKeyOf(file)),
      reader,
    }),
    // Their own file is left out while their store fails, never the rest.
    ownFile.length === 0
      ? []
      : ownOr(
          async () =>
            await ownBrain(env, reader.person).readCurrent({
              sources: ownFile.map((file) => instructionKeyOf(file)),
              reader,
            }),
          []
        ),
  ]);
  const read = new Map(
    [...fromShared, ...fromOwn].map((current) => [current.source, current])
  );
  // Each file once, in the order given.
  const byKey = new Map(files.map((file) => [instructionKeyOf(file), file]));
  return [...byKey].flatMap(([key, file]) => {
    const current = read.get(key);
    return current === undefined
      ? []
      : [
          {
            file,
            version: current.version,
            text: current.text,
            addedAt: current.addedAt,
          },
        ];
  });
};

// Skills (GRA-1826, GRA-1754, GRA-1844): how things are done, as
// `SKILL.md` documents, kept whole like instruction files (never indexed,
// so recall never returns one), each a source under `skillsKind`:
//
// - Grasp's own (`scope` "grasp"), which each release ships, readable by
//   every current member, as the company's instruction file.
// - Shared ones, each for an audience (`SkillAudience`), added only as an
//   admin's decision on a share says (`writeSharedSkill`, from
//   skill-shares.ts), in the shared store: the company's (`company`),
//   readable by every current member, and a team's (`team`), readable by
//   that team's members alone, as core counts them at each read. Which
//   of them a reader gets is the store's to filter, by the reader's
//   groups, in its own statement.
// - A person's own (`person`), which they write for themselves
//   (`addOwnSkill`): in their own store (`ownBrain`), readable by them
//   alone (`owner`), never in the shared one. Its key names no person
//   (`skill:person:<name>`): the store it is in is the person's, and only
//   the reader core has just verified ever names that store.
//
// A skill is guidance and grants no access. Which skills a chat gets is
// brain-skills.ts's rule (a skill's needs, and which of one name takes
// the place of another), and who may share or decide one is
// skill-shares.ts's; each writer here checks who calls it too. No producer
// can name a skill's key (`kindsWithoutColon`).

/** Where a skill comes from: Grasp's release, the company, a team, or one person. */
const skillScopes = ["grasp", "company", "team", "person"] as const;

/** Where a skill comes from. */
export type SkillScope = (typeof skillScopes)[number];

/**
 * A skill reader's reach is the same as recall's, with one narrower
 * choice for public hints and chats with guests: only Grasp's defaults.
 */
export type SkillsReach = Reach | "grasp";

const skillSchema = z.union([
  z.strictObject({
    scope: z.enum(["grasp", "company", "person"]),
    name: skillNameSchema,
  }),
  z.strictObject({
    scope: z.literal("team"),
    team: idSchema,
    name: skillNameSchema,
  }),
]);

/** A skill, by where it comes from (a team's, by its team) and its name. */
export type Skill = z.infer<typeof skillSchema>;

const versionSchema = z.int().positive();

const skillAtSchema = z.union([
  z.strictObject({
    scope: z.enum(["grasp", "company", "person"]),
    name: skillNameSchema,
    version: versionSchema,
  }),
  z.strictObject({
    scope: z.literal("team"),
    team: idSchema,
    name: skillNameSchema,
    version: versionSchema,
  }),
]);

/** A skill at one version: what a selection pins, and a read takes. */
export type SkillAt = z.infer<typeof skillAtSchema>;

/** A skill at its current version, and when to use it. */
export type SkillCardAt = SkillAt & { description: string };

/**
 * A skill at its current version, when to use it, and what it needs to be
 * of use; a team's, with its team's name too.
 */
export type SkillListed = SkillCardAt & {
  needs: SkillNeeds;
  home: HomeSkillMeta;
  teamName?: string;
};

/** A skill at one version, whole. */
export type SkillVersion = SkillAt & { text: string };

/** The keys of the teams' skills start with this; then the team's ID, ":", and the name. */
const teamSkillPrefix = `${skillsKind}:team:`;

/** The Brain's key for `skill`: its scope is part of it, and a team's skill its team. */
const skillKeyOf = (skill: Skill): SourceId =>
  skill.scope === "team"
    ? `${teamSkillPrefix}${skill.team}:${skill.name}`
    : `${skillsKind}:${skill.scope}:${skill.name}`;

/** `key` as the skill it names, or null for one that isn't a skill's. */
const skillOfKey = (key: SourceId): Skill | null => {
  if (key.startsWith(teamSkillPrefix)) {
    // A name holds no ":": the last one ends the team's ID.
    const rest = key.slice(teamSkillPrefix.length);
    const at = rest.lastIndexOf(":");
    const parsed = skillSchema.safeParse({
      scope: "team",
      team: rest.slice(0, at),
      name: rest.slice(at + 1),
    });
    return at > 0 && parsed.success ? parsed.data : null;
  }
  const [kind, scope, name, ...rest] = key.split(":");
  const parsed = skillSchema.safeParse({ scope, name });
  return kind === skillsKind && rest.length === 0 && parsed.success
    ? parsed.data
    : null;
};

/**
 * A skill's version as a run keeps it beside what it recalled
 * (workflows/run-evidence.ts): the skills' kind, then its scope and name,
 * as its key has them, so the run's checks read it as they read a
 * recalled version (`readableVersionsAs`).
 */
export interface SkillVersionRef {
  source: { producer: typeof skillsKind; id: string };
  version: number;
}

/**
 * `skill` at its version as a run keeps it (`SkillVersionRef`), whatever
 * else it carries (a selection's description).
 */
export const skillVersionRefOf = (given: SkillAt): SkillVersionRef => {
  const at = checked(
    skillAtSchema,
    given.scope === "team"
      ? {
          scope: given.scope,
          team: given.team,
          name: given.name,
          version: given.version,
        }
      : { scope: given.scope, name: given.name, version: given.version }
  );
  return {
    source: {
      producer: skillsKind,
      id: skillKeyOf(at).slice(skillsKind.length + 1),
    },
    version: at.version,
  };
};

/** Only a pin, never a producer writing a source, may name a skill. */
const skillSourceSchema = z.strictObject({
  producer: z.literal(skillsKind),
  id: z.string().refine((id) => skillOfKey(`${skillsKind}:${id}`) !== null),
});

/** A version core checks is still readable: a source's or a skill's. */
export type PinnedVersionRef = SourceVersionRef | SkillVersionRef;

export const pinnedVersionRefSchema = z.union([
  versionRefSchema,
  versionRefSchema.extend({ source: skillSourceSchema }),
]);

const pinnedVersionRefsSchema = z.array(pinnedVersionRefSchema);

/** A personal skill's key names no owner. Only their store can answer it. */
const ownSkillPrefix = `${skillsKind}:person:`;

const keyOfPin = ({ source, version }: PinnedVersionRef) => ({
  source: sourceKeyOf(source),
  version,
});

const mayBeShared = ({ source }: { source: string }): boolean =>
  !source.startsWith(ownSkillPrefix);

const mayBeOwn = (key: string): boolean =>
  !key.startsWith(`${skillsKind}:`) || key.startsWith(ownSkillPrefix);

/**
 * Of `versions`, those the member `personId` may read now, as
 * `readSourceVersionAs` decides it, in the order given and each once,
 * without reading their text: for core to check what a chat once read
 * before it sends it again (history-access.ts), or a run what it
 * recalled (workflows/resource-reads.ts): as far as `reach` goes, as the
 * recall that handed them read; a skill's version too, as a run that
 * read it keeps it (`skillVersionRefOf`). Of the shared store, and of
 * their own for those the shared one doesn't answer (with the `person`
 * reach alone): a source is in one of them (`keptIn`). Their own store
 * refusing answers none of its own; failing, it throws (`refusedOr`), as
 * what can't be checked is never taken as unreadable. Refused once they
 * are no longer a member. For the server only, as `addSource`.
 */
export const readableVersionsAs = async <Ref extends PinnedVersionRef>(
  env: BrainEnv & ReaderEnv,
  personId: string,
  versions: readonly Ref[],
  { reach = "person" }: { reach?: Reach } = {}
): Promise<Ref[]> => {
  const asked = checked(pinnedVersionRefsSchema, versions).map(keyOfPin);
  if (asked.length === 0) {
    return [];
  }
  const reader = await readerOf(env, personId, reach);
  const keys = [
    ...new Map(asked.map((key) => [versionKeyOf(key), key] as const)).values(),
  ];
  const inShared = await readableIn(
    brain(env),
    reader,
    keys.filter(mayBeShared)
  );
  const shared = new Set(inShared.map((key) => versionKeyOf(key)));
  const rest = keys.filter(
    (key) => mayBeOwn(key.source) && !shared.has(versionKeyOf(key))
  );
  const own = ownBrainOf(env, reader);
  const inOwn =
    rest.length === 0 || own === undefined
      ? []
      : await refusedOr(async () => await readableIn(own, reader, rest), []);
  const kept = new Set([...shared, ...inOwn.map((key) => versionKeyOf(key))]);
  const seen = new Set<string>();
  // `asked` is `versions` checked, at the same places.
  return versions.filter((_, at) => {
    const ask = asked[at];
    const key = ask === undefined ? undefined : versionKeyOf(ask);
    if (key === undefined || !kept.has(key) || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

const memoryPlacesSchema = z.array(
  z.strictObject({ store: memoryStoreSchema, memory: memoryIdSchema })
);

/**
 * Can a destination gated on every one of `teams` receive the shared
 * Brain data a chat read? Use the same reader as an App's recall, so the
 * person must still belong to the relevant teams. The chat's own-store
 * reads have a different rule (personal confirmation). Only a personal
 * recall can have such a version, and only the owner's store can prove it.
 */
export const coversBrainReads = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  teams: readonly string[],
  versions: readonly (PinnedVersionRef & { personal: boolean })[],
  memories: readonly string[]
): Promise<boolean> => {
  if (versions.length === 0 && memories.length === 0) {
    return true;
  }
  const reader = await readerOf(env, personId, "company", teams);
  const keys = versions.map(keyOfPin);
  const shared = brain(env);
  const [visible, readable] = await Promise.all([
    readableIn(shared, reader, keys.filter(mayBeShared)),
    readableMemoriesIn(shared, reader, memories),
  ]);
  const allowed = new Set(readable);
  if (!memories.every((id) => allowed.has(id))) {
    return false;
  }
  const seen = new Set(visible.map(versionKeyOf));
  const missing = [];
  for (const [index, key] of keys.entries()) {
    if (!seen.has(versionKeyOf(key))) {
      if (versions[index]?.personal !== true || !mayBeOwn(key.source)) {
        return false;
      }
      missing.push(key);
    }
  }
  if (missing.length === 0) {
    return true;
  }
  const own = await readableIn(
    ownBrain(env, personId),
    { person: personId, groups: [] },
    missing
  );
  const privateKeys = new Set(own.map(versionKeyOf));
  return missing.every((key) => privateKeys.has(versionKeyOf(key)));
};

/**
 * Of `memories`, those the member `personId` may read now and their
 * writer has not retired, as the store judges it (`readableMemories`):
 * read with the teams core counts them in now, in the order given and
 * each once. One a newer memory ended, or whose time is over, stays, as
 * an older version of a source does. As far as `reach` goes, as the recall
 * that handed them read: below `person`, no memory of their own store is
 * readable, as that store is never asked. For core to check what a chat
 * once handed over before it sends it again (history-access.ts). Each is asked of the store it names, and of
 * no other: the shared one, or their own. Their own store refusing
 * answers none of its own; failing, it throws (`refusedOr`), as what can't
 * be checked is never taken as unreadable. Refused once they are no longer
 * a member. For the server only, as `addSource`.
 */
export const readableMemoriesAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  memories: readonly StoredMemoryPlace[],
  { reach = "person" }: { reach?: Reach } = {}
): Promise<StoredMemoryPlace[]> => {
  const asked = checked(memoryPlacesSchema, memories);
  if (asked.length === 0) {
    return [];
  }
  const reader = await readerOf(env, personId, reach);
  const own = ownBrainOf(env, reader);
  const idsIn = (store: MemoryStore): string[] => [
    ...new Set(
      asked.flatMap((ref) => (ref.store === store ? [ref.memory] : []))
    ),
  ];
  const shared = idsIn("shared");
  const ownIds = idsIn("own");
  const [inShared, inOwn] = await Promise.all([
    shared.length === 0 ? [] : readableMemoriesIn(brain(env), reader, shared),
    ownIds.length === 0 || own === undefined
      ? []
      : refusedOr(
          async () => await readableMemoriesIn(own, reader, ownIds),
          []
        ),
  ]);
  const kept = new Set([
    ...inShared.map((memory) => memoryKeyOf({ store: "shared", memory })),
    ...inOwn.map((memory) => memoryKeyOf({ store: "own", memory })),
  ]);
  const seen = new Set<string>();
  return asked.filter((ref) => {
    const key = memoryKeyOf(ref);
    if (!kept.has(key) || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

/**
 * What a memory rests on, as a chat pinned it when a recall handed it
 * over: the source it was drawn from, its writer, and when the store
 * learned it (ms); whose word it is, and the entity it is about and the
 * one it relates to, which a person's erasure takes it by. What the
 * erasure ledger names, so an erasure of it is told by them alone
 * (`erasedForGoodAs`), never by whether the store holds the memory now.
 */
export interface MemoryBasis {
  source: SourceRef | null;
  writer: string | null;
  learnedAt: number;
  speaker: Speaker;
  about: string;
  object: string | null;
}

/** A memory a chat was handed, with what it rests on (`MemoryBasis`). */
export interface PinnedMemory extends StoredMemoryPlace {
  basis: MemoryBasis;
}

const pinnedMemoriesSchema = z.array(
  z.strictObject({
    store: memoryStoreSchema,
    memory: memoryIdSchema,
    basis: z.strictObject({
      source: sourceRefSchema.nullable(),
      writer: z.string().min(1).nullable(),
      learnedAt: z.int().nonnegative(),
      speaker: speakerSchema,
      about: entityIdSchema,
      object: entityIdSchema.nullable(),
    }),
  })
);

/**
 * Of `keys` and `memories`, those an erasure took for good in `store`
 * (`erasedOf`): one call for as many of both as a check takes, one more
 * for each part past that (`checkedInParts`).
 */
const erasedIn = async (
  store: Brain,
  keys: readonly string[],
  memories: readonly ErasedMemory[]
): Promise<{ sources: string[]; memories: string[] }> => {
  const asked: ({ source: string } | { memory: ErasedMemory })[] = [
    ...keys.map((source) => ({ source })),
    ...memories.map((memory) => ({ memory })),
  ];
  const erased = await checkedInParts(asked, async (part) => {
    const answer = await store.erasedOf({
      sources: part.flatMap((item) => ("source" in item ? [item.source] : [])),
      memories: part.flatMap((item) => ("memory" in item ? [item.memory] : [])),
    });
    return [
      ...answer.sources.map((source) => ({ source })),
      ...answer.memories.map((memory) => ({ memory })),
    ];
  });
  return {
    sources: erased.flatMap((item) => ("source" in item ? [item.source] : [])),
    memories: erased.flatMap((item) => ("memory" in item ? [item.memory] : [])),
  };
};

const sourceRefsSchema = z.array(z.union([sourceRefSchema, skillSourceSchema]));

/**
 * Of `sources` and `memories` a chat of the member `personId`'s once
 * read, those an erasure took for good, as the erasure ledger says it
 * (`erasedOf`), whoever may read them now, in the order given: for core
 * to replace what the chat shows of them (history-access.ts
 * `erasedSources`). Never one whose readers only changed, a retired
 * memory, an older version, nor a memory a lost storage lacks: the chat
 * keeps showing those. Skills are checked only in their own store. Other
 * sources and the shared memories are asked of the
 * shared store, whose ledger an erasure from a person's own store closes
 * too, in one call; then, in one more, their own store: the sources it
 * didn't call erased (a key under an erased group of theirs: a deleted
 * chat's turns) and the memories of their own. Refused once they are no
 * longer a member, as their own store is named for them alone. Throws
 * what a store throws (one restoring an export refuses): the caller then
 * shows none of what it would replace. For the server only, as
 * `addSource`.
 */
export const erasedForGoodAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  {
    sources,
    memories,
  }: {
    sources: readonly PinnedVersionRef["source"][];
    memories: readonly PinnedMemory[];
  }
): Promise<{
  sources: PinnedVersionRef["source"][];
  memories: StoredMemoryPlace[];
}> => {
  const refs = checked(sourceRefsSchema, sources);
  const pins = checked(pinnedMemoriesSchema, memories);
  if (refs.length === 0 && pins.length === 0) {
    return { sources: [], memories: [] };
  }
  const own = ownBrainOf(env, await readerOf(env, personId, "person"));
  if (own === undefined) {
    throw new Error("A member reads as a person");
  }
  const keys = [...new Set(refs.map((ref) => sourceKeyOf(ref)))];
  const askedIn = (store: MemoryStore): ErasedMemory[] =>
    pins.flatMap(({ store: kind, memory, basis }) =>
      kind === store
        ? [
            {
              memory,
              source: basis.source === null ? null : sourceKeyOf(basis.source),
              writer: basis.writer,
              learnedAt: basis.learnedAt,
              speaker: basis.speaker,
              about: basis.about,
              object: basis.object,
            },
          ]
        : []
    );
  const shared = await erasedIn(
    brain(env),
    keys.filter((key) => !key.startsWith(ownSkillPrefix)),
    askedIn("shared")
  );
  const closed = new Set(shared.sources);
  const inOwn = await erasedIn(
    own,
    keys.filter((key) => mayBeOwn(key) && !closed.has(key)),
    askedIn("own")
  );
  for (const key of inOwn.sources) {
    closed.add(key);
  }
  const gone = new Set([
    ...shared.memories.map((memory) =>
      memoryKeyOf({ store: "shared", memory })
    ),
    ...inOwn.memories.map((memory) => memoryKeyOf({ store: "own", memory })),
  ]);
  return {
    sources: refs.filter((ref) => closed.has(sourceKeyOf(ref))),
    memories: pins.flatMap(({ store, memory }) =>
      gone.has(memoryKeyOf({ store, memory })) ? [{ store, memory }] : []
    ),
  };
};

/** Who may read Grasp's skills: every current member. */
const skillAccess: Access = { kind: "audience", group: companyGroup };

/**
 * The group a retired shared skill's last version is readable by: core
 * counts no reader in it (`skillReaderOf`, `readerOf`), so nobody lists,
 * selects or reads a retired skill, and its versions stay in the store as
 * history. Only core's reconciler reads with it (`decisionsReaderOf`),
 * answering versions, never text.
 */
const retiredGroup = "retired-skills";

/**
 * The release's own reader of skills, to compare what is stored with what
 * it ships: the company's group, which every skill is readable by, and a
 * person no member is (core's person principals are user IDs, which never
 * hold ":"), so it reads nothing but what the company may.
 */
const releaseReader: PersonReader = {
  person: "grasp:release",
  groups: [companyGroup],
};

/** The names of Grasp's skills this release ships: the only ones it adds. */
const shippedNames: ReadonlySet<string> = new Set(
  shippedSkills.map(({ name }) => name)
);

/** `text` checked as a skill named `name`: `skills.invalid` when it isn't. */
const skillTextOf = (name: string, text: unknown): string => {
  const checkedText = skillErrors.parse(
    "skills.invalid",
    instructionsTextSchema,
    text
  );
  // Its card names it, and what it says it needs, and of itself for Home,
  // is the format's (skill-needs.ts): a declaration that can't be read is
  // refused here, never read later as needing nothing.
  if (
    skillCardOf(checkedText)?.name !== name ||
    skillNeedsOf(checkedText) === null ||
    homeSkillMetaOf(checkedText) === null
  ) {
    throw skillErrors.create("skills.invalid");
  }
  return checkedText;
};

/**
 * Adds `text` as the next version of the Grasp skill `name`, one this
 * release ships, readable by every member, unless it is the skill's
 * current text already (`changed` false, and nothing written); the one
 * before stays as history. `change` is as `addSource`'s. Refused
 * (`skills.invalid`) for a name the release doesn't ship, and when the
 * text isn't a skill named `name` in the Agent Skills format (what it
 * needs, if it says, included) or is over `instructionsMaxLength` UTF-16
 * units, an instruction file's limit: both fail the same way every time,
 * until another release. While the Brain restores an export, refused with
 * `brain.restoring`, to be made again later. Two adds at once may both
 * say `changed`; the store still keeps one version per text in a row.
 *
 * Grasp's own skills only: the release's install (brain-skills.ts) is its
 * one caller. Nothing here adds a shared skill: that write needs its own
 * authorization and audit (`writeSharedSkill`).
 */
export const addShippedSkill = async (
  env: BrainEnv,
  added: { name: string; change: string; text: string }
): Promise<SkillAt & { changed: boolean }> => {
  const { name, change } = skillErrors.parse(
    "skills.invalid",
    z.strictObject({
      name: skillNameSchema,
      change: changeSchema,
      text: z.string(),
    }),
    added
  );
  if (!shippedNames.has(name)) {
    throw skillErrors.create("skills.invalid");
  }
  const text = skillTextOf(name, added.text);
  const skill: Skill = { scope: "grasp", name };
  const source = skillKeyOf(skill);
  const [current] = await brain(env).readCurrent({
    sources: [source],
    reader: releaseReader,
  });
  if (current?.text === text) {
    return { ...skill, version: current.version, changed: false };
  }
  const { version } = await whileNotRestoring(
    async () =>
      await brain(env).addInstructions({
        source,
        change,
        text,
        access: skillAccess,
      })
  );
  return { ...skill, version, changed: true };
};

/**
 * Most of the company's skills, and of the teams' a reader is in, a
 * listing answers of each: past them, the ones whose current version is
 * oldest are left out. Far more than a company writes.
 */
const sharedSkillsMax = 10 * listPageMax;

/** The isolate's skill cards (skill-cards.ts). */
const cards = skillCards;

const cardKeyOf = (source: SourceId, version: number): string =>
  `${source}\u0000${version}`;

/**
 * Keeps `card` as the card of `source` at `version` in the shared cache,
 * emptying it first when full. A response holds the cards it needs in a
 * map of its own, so emptying the cache never takes one from it.
 */
const keepCard = (
  source: SourceId,
  version: number,
  card: SkillCardText | null
): void => {
  if (cards.size >= skillCardsKept) {
    cards.clear();
  }
  cards.set(cardKeyOf(source, version), card);
};

/**
 * The card `text` declares, with what it needs and what it says of itself
 * for Home, if it is the one `source` names and both are the format's:
 * otherwise none, and the skill is listed nowhere.
 */
const declaredCard = (source: SourceId, text: string): SkillCardText | null => {
  const card = skillCardOf(text);
  const needs = skillNeedsOf(text);
  const home = homeSkillMetaOf(text);
  return card !== null &&
    needs !== null &&
    home !== null &&
    card.name === skillOfKey(source)?.name
    ? { description: card.description, needs, home }
    : null;
};

/** `source` at `version` as a listing gives it, with its card, if it has one. */
const listedOf = (
  source: SourceId,
  version: number,
  card: SkillCardText | null | undefined
): SkillListed[] => {
  const skill = skillOfKey(source);
  return skill === null || card === undefined || card === null
    ? []
    : [
        {
          ...skill,
          version,
          description: card.description,
          needs: card.needs,
          home: card.home,
        },
      ];
};

/**
 * `personId` as a reader of skills (`skillReaderOf`), and the names of the
 * teams it reads as, by their IDs: what a listing names each team's skill
 * by.
 */
const skillReaderWithTeamsOf = async (
  env: Pick<Env, "DB">,
  personId: string,
  reach: SkillsReach,
  /** `personId` as read a moment ago, for the same turn: not read again. */
  read?: Member
): Promise<{
  reader: PersonReader;
  teamNames: ReadonlyMap<string, string>;
}> => {
  const userId = checked(idSchema, personId);
  const member = read?.userId === userId ? read : await memberOf(env, userId);
  if (member === undefined) {
    throw permissionErrors.create("permission.person_inactive");
  }
  const teams = reach === "teams" || reach === "person" ? member.teams : [];
  return {
    reader: {
      person: member.userId,
      groups: [...teams.map(({ id }) => teamGroup(id)), companyGroup],
    },
    teamNames: new Map(teams.map(({ id, name }) => [id, name])),
  };
};

/**
 * `personId` as a reader of skills, as far as `reach` goes (`Reach`): the
 * person, with their teams as core counts them now and the company; or,
 * at the company's reach, the person and the company alone, so no team's
 * skill is ever read. The person is named either way, for their own
 * store, which is addressed only at the person's reach. Refused once they
 * have no current membership.
 */
const skillReaderOf = async (
  env: Pick<Env, "DB">,
  personId: string,
  reach: SkillsReach
): Promise<PersonReader> => {
  const { reader } = await skillReaderWithTeamsOf(env, personId, reach);
  return reader;
};

/** The current versions of `sources`, whole, a batch at a time, in order. */
const readEachCurrent = async (
  store: Brain,
  reader: Reader,
  sources: readonly SourceId[]
) => {
  const read: Awaited<ReturnType<Brain["readCurrent"]>> = [];
  for (let at = 0; at < sources.length; at += currentReadMax) {
    // oxlint-disable-next-line no-await-in-loop -- a few batches, in order
    const batch = await store.readCurrent({
      sources: sources.slice(at, at + currentReadMax),
      reader,
    });
    read.push(...batch);
  }
  return read;
};

/** The company's or teams' readable skills, newest first. */
const sharedSkillVersions = async (
  store: Brain,
  reader: Reader,
  prefix: string
) => {
  const listed: { source: SourceId; version: number }[] = [];
  let after: { addedAt: Date; source: SourceId } | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- a page at a time, in order
    const page = await store.listSources({
      reader,
      prefixes: [prefix],
      after,
      limit: listPageMax,
    });
    listed.push(...page.sources);
    const last = page.sources.at(-1);
    after =
      page.more && last !== undefined
        ? { addedAt: last.addedAt, source: last.source }
        : undefined;
  } while (after !== undefined && listed.length < sharedSkillsMax);
  return listed.slice(0, sharedSkillsMax);
};

/**
 * Grasp's skills by exact key in release order, or the company's or teams'
 * by prefix. Check access and version before using any cached card. The
 * keys name no person, so only the shared store may use this cache.
 */
const sharedSkillsAs = async (
  store: Brain,
  reader: Reader,
  requested: string | readonly SourceId[]
): Promise<SkillListed[]> => {
  const byName = typeof requested !== "string";
  const listed = byName
    ? await checkedInParts(
        requested,
        async (sources) => await store.currentVersionRefs({ sources, reader })
      )
    : await sharedSkillVersions(store, reader, requested);
  // Hold this response's hits even if keeping a miss empties the cache.
  // Grasp's order is fixed, so a newer version read on a miss still
  // belongs in that slot. A newer company or team skill has moved.
  const slot = (source: SourceId, version: number) =>
    byName ? source : cardKeyOf(source, version);
  const known = new Map<string, SkillListed[]>();
  const missing: SourceId[] = [];
  for (const { source, version } of listed) {
    const card = cards.get(cardKeyOf(source, version));
    if (card === undefined) {
      missing.push(source);
    } else {
      known.set(slot(source, version), listedOf(source, version, card));
    }
  }
  const read = await readEachCurrent(store, reader, missing);
  for (const { source, version, text } of read) {
    const card = declaredCard(source, text);
    keepCard(source, version, card);
    known.set(slot(source, version), listedOf(source, version, card));
  }
  return listed.flatMap(
    ({ source, version }) => known.get(slot(source, version)) ?? []
  );
};

/**
 * `reader`'s own skills, from their own store, at their current versions,
 * with their cards, newest first, every page of them: read whole each
 * time, never from the cards kept, whose keys name no person.
 */
const ownSkillsAs = async (
  env: BrainEnv,
  reader: PersonReader
): Promise<SkillListed[]> => {
  const store = ownBrain(env, reader.person);
  const listed: SourceId[] = [];
  let after: { addedAt: Date; source: SourceId } | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- a page at a time, in order
    const page = await store.listSources({
      reader,
      prefixes: [ownSkillPrefix],
      after,
      limit: listPageMax,
    });
    listed.push(...page.sources.map(({ source }) => source));
    const last = page.sources.at(-1);
    after =
      page.more && last !== undefined
        ? { addedAt: last.addedAt, source: last.source }
        : undefined;
  } while (after !== undefined);
  const read = await readEachCurrent(store, reader, listed);
  return read.flatMap(({ source, version, text }) =>
    listedOf(source, version, declaredCard(source, text))
  );
};

/**
 * Every skill `personId` may read, as far as `reach` goes (`SkillsReach`),
 * at its current version, with its description and what it needs: Grasp's
 * by the names in `shipped` (this release's), read by name, so however
 * long ago they were installed; the company's, and, beyond the company's
 * reach, their teams' (as the store filters them by the teams core counts
 * them in now), each listed on its own, newest first, at most
 * `sharedSkillsMax`; and, at the person's reach alone, their own, from
 * their own store, which is otherwise never addressed (only where what
 * the skills shape reaches the person alone: their own chat, their own
 * page). Those that declare their own name only. Every one, whatever
 * else has its name: which of one name takes the place of another, and
 * whose needs are met, is brain-skills.ts's to decide. Refused with
 * `permission.person_inactive` once they are no longer a member.
 */
export const listSkillsAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  shipped: ReadonlySet<string>,
  {
    reach,
    member,
  }: {
    reach: SkillsReach;
    /**
     * `personId` as a member, read a moment ago for the same turn's setup
     * (chat-turn.ts `memberTakingTurn`): taken in place of reading them again.
     */
    member?: Member;
  }
): Promise<SkillListed[]> => {
  const { reader, teamNames } = await skillReaderWithTeamsOf(
    env,
    personId,
    reach,
    member
  );
  const graspSources = [...shipped].flatMap((name) => {
    const skill = skillSchema.safeParse({ scope: "grasp", name });
    return skill.success ? [skillKeyOf(skill.data)] : [];
  });
  // Open the shared store before starting any reads. If that throws while
  // building the array, allInOrder never sees the reads already started.
  const store = brain(env);
  // Four reads of their own, none reading another's, so all at once, and
  // refused as one after the other would be. Their own part may go
  // missing when their store fails, never the shared part (`ownOr`).
  const [company, listedTeams, grasp, own] = await allInOrder([
    reach === "grasp"
      ? []
      : sharedSkillsAs(store, reader, `${skillsKind}:company:`),
    reach === "teams" || reach === "person"
      ? sharedSkillsAs(store, reader, teamSkillPrefix)
      : [],
    sharedSkillsAs(store, reader, graspSources),
    reach === "person"
      ? ownOr(async () => await ownSkillsAs(env, reader), [])
      : [],
  ]);
  // Each named as the reader's team: only theirs are listed.
  const teams = listedTeams.map((skill) =>
    skill.scope === "team"
      ? { ...skill, teamName: teamNames.get(skill.team) ?? skill.team }
      : skill
  );
  return [...grasp, ...company, ...teams, ...own];
};

/**
 * Read the member's preview texts in batches, under fresh membership.
 * Only pair a listing with its exact version, still current and readable.
 */
export const readListedSkillsAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  listed: readonly SkillAt[]
): Promise<(string | null)[]> => {
  if (listed.length === 0) {
    return [];
  }
  const reader = await skillReaderOf(env, personId, "person");
  const pins = skillErrors.parse(
    "skills.invalid",
    z.array(skillAtSchema),
    listed
  );
  const shared: SourceId[] = [];
  const own: SourceId[] = [];
  for (const skill of pins) {
    const sources = skill.scope === "person" ? own : shared;
    sources.push(skillKeyOf(skill));
  }
  const sharedTexts = await readEachCurrent(brain(env), reader, shared);
  const ownTexts =
    own.length === 0
      ? []
      : await ownOr(
          async () =>
            await readEachCurrent(ownBrain(env, personId), reader, own),
          []
        );
  const texts = new Map<string, string>();
  for (const { source, version, text } of [...sharedTexts, ...ownTexts]) {
    texts.set(cardKeyOf(source, version), text);
  }
  return pins.map(
    (skill) => texts.get(cardKeyOf(skillKeyOf(skill), skill.version)) ?? null
  );
};

/** The store `skill` is in for `reader`: their own for their own skills. */
const skillStoreOf = (
  env: BrainEnv,
  reader: PersonReader,
  { scope }: Skill
): Brain => (scope === "person" ? ownBrain(env, reader.person) : brain(env));

/**
 * `skill` at its version, whole, for `personId`, as far as `reach` goes,
 * current or history while they may read its current version (as
 * `readSourceVersionAs`): `null` when there is none, alike. A `person`
 * skill is only ever theirs, and only at the person's reach: their own
 * store is the only one asked, so another person's answers as one that
 * doesn't exist. A team's skill only for its members, beyond the
 * company's reach. Refused with `skills.invalid` for something that isn't
 * a skill at a version, and `permission.person_inactive` once they are no
 * longer a member, whatever is asked.
 */
export const readSkillAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted: SkillAt,
  { reach }: { reach: SkillsReach }
): Promise<SkillVersion | null> => {
  const { version, ...skill } = skillErrors.parse(
    "skills.invalid",
    skillAtSchema,
    wanted
  );
  const reader = await skillReaderOf(env, personId, reach);
  if (reach === "grasp" && skill.scope !== "grasp") {
    return null;
  }
  if (skill.scope === "person" && reach !== "person") {
    // Their own store is never addressed short of the person's reach.
    return null;
  }
  const read = await skillStoreOf(env, reader, skill).readVersion({
    source: skillKeyOf(skill),
    version,
    reader,
  });
  return read === null ? null : { ...skill, version, text: read.text };
};

/**
 * `skill` at its current version, whole, for `personId`, as `readSkillAs`
 * reads it at the person's reach: `null` when there is none they may read.
 */
export const readCurrentSkillAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted: Skill
): Promise<SkillVersion | null> => {
  const skill = skillErrors.parse("skills.invalid", skillSchema, wanted);
  const reader = await skillReaderOf(env, personId, "person");
  const [current] = await skillStoreOf(env, reader, skill).readCurrent({
    sources: [skillKeyOf(skill)],
    reader,
  });
  return current === undefined
    ? null
    : { ...skill, version: current.version, text: current.text };
};

/**
 * Whom a shared skill is for: every member (`company`), or one team's
 * members (`team`). Stored by core (skill-shares.ts) as the Brain's own
 * name of that group (`audienceKeyOf`), and read back only through
 * `audienceOf`, which never takes a missing or malformed one for the
 * company.
 */
export type SkillAudience =
  | { kind: "company" }
  | { kind: "team"; team: string };

const audienceSchema = z.union([
  z.strictObject({ kind: z.literal("company") }),
  z.strictObject({ kind: z.literal("team"), team: idSchema }),
]);

/** The group `audience` reads as, which is also how core stores it. */
export const audienceKeyOf = (audience: SkillAudience): string => {
  const checkedAudience = skillErrors.parse(
    "skills.invalid",
    audienceSchema,
    audience
  );
  return checkedAudience.kind === "company"
    ? companyGroup
    : teamGroup(checkedAudience.team);
};

/**
 * `stored` (`audienceKeyOf`) as the audience it names, or null for
 * anything else, a missing one among them: never the company unless it
 * says so.
 */
export const audienceOf = (stored: unknown): SkillAudience | null => {
  if (stored === companyGroup) {
    return { kind: "company" };
  }
  if (typeof stored !== "string" || !stored.startsWith(teamPrefix)) {
    return null;
  }
  const team = idSchema.safeParse(stored.slice(teamPrefix.length));
  return team.success ? { kind: "team", team: team.data } : null;
};

/** The shared skill `name` for `audience`, as the skill a reader names. */
const sharedSkillOf = (audience: SkillAudience, name: string): Skill =>
  skillErrors.parse(
    "skills.invalid",
    skillSchema,
    audience.kind === "company"
      ? { scope: "company", name }
      : { scope: "team", team: audience.team, name }
  );

/**
 * Core's own reader of `audience`'s skills, live and retired, for the
 * reconciler (skill-shares.ts): the release's person, which no member is,
 * so it acts for nobody; it reads versions alone, never answering text.
 */
const decisionsReaderOf = (audience: SkillAudience): Reader => ({
  person: releaseReader.person,
  groups: [audienceKeyOf(audience), retiredGroup],
});

/**
 * The current version of `audience`'s skill `name`, live or retired; null
 * while it has none. What the reconciler writes over (`after`).
 */
export const sharedSkillVersion = async (
  env: BrainEnv,
  { audience, name }: { audience: SkillAudience; name: string }
): Promise<number | null> => {
  // The newest version listed, live or retired, is the current one: read
  // without its text, which nothing here needs.
  const { versions } = await brain(env).listVersions({
    source: skillKeyOf(sharedSkillOf(audience, name)),
    reader: decisionsReaderOf(audience),
    limit: 1,
  });
  return versions[0]?.version ?? null;
};

/**
 * The version of `audience`'s skill `name` its change `change` made, live
 * or retired, if it made one: a number alone, never text. How the
 * reconciler learns what a decision did in the Brain, whether or not a
 * reply ever came back.
 */
export const sharedChangeVersion = async (
  env: BrainEnv,
  asked: { audience: SkillAudience; name: string; change: string }
): Promise<number | null> =>
  await brain(env).changeVersion({
    source: skillKeyOf(sharedSkillOf(asked.audience, asked.name)),
    change: skillErrors.parse("skills.invalid", changeSchema, asked.change),
    reader: decisionsReaderOf(asked.audience),
  });

/**
 * Writes `audience`'s skill `name` as a decision says (skill-shares.ts):
 * `text` as its next version, readable by the audience's members (every
 * member, or the team's), or `retired`, readable by no one (its versions
 * stay as history). Under `change`, the decision's own, so a retry writes
 * nothing twice (the store answers a change it has with the version it
 * made, first); and only while the current version is still `after`
 * (`sharedSkillVersion`, null for none), checked in the store's own
 * transaction: otherwise `stale`, and nothing written. Answers the
 * version it made.
 *
 * Who may decide is checked where the decision is written, in core's
 * database; this only writes what a recorded decision says. The one way
 * a shared skill is written.
 */
export const writeSharedSkill = async (
  env: BrainEnv,
  written: {
    audience: SkillAudience;
    name: string;
    change: string;
    text: string;
    retired: boolean;
    after: number | null;
  }
): Promise<number | "stale"> => {
  const source = skillKeyOf(sharedSkillOf(written.audience, written.name));
  try {
    const { version } = await brain(env).addInstructions({
      source,
      change: skillErrors.parse("skills.invalid", changeSchema, written.change),
      text: skillTextOf(written.name, written.text),
      access: {
        kind: "audience",
        group: written.retired ? retiredGroup : audienceKeyOf(written.audience),
      },
      after: written.after,
    });
    return version;
  } catch (error) {
    if (error instanceof Error && error.message === staleVersion) {
      return "stale";
    }
    throw error;
  }
};

/**
 * `text` as a person's own skill takes it (`addOwnSkill`): a skill in the
 * Agent Skills format whose card names it, what it needs readable, at
 * most an instruction file's length; `skills.invalid` otherwise. What
 * shows a skill a person may add (skill-proposals.ts) asks the same.
 */
export const ownSkillTextOf = (text: unknown): string => {
  const name = skillCardOf(
    skillErrors.parse("skills.invalid", instructionsTextSchema, text)
  )?.name;
  if (name === undefined) {
    throw skillErrors.create("skills.invalid");
  }
  return skillTextOf(name, text);
};

/**
 * Adds `text` as the next version of the member `personId`'s own skill of
 * the name its frontmatter gives, in their own store (`keptIn`, with
 * `owner` access), readable by them alone; the one before stays as
 * history. `change` as `writeSharedSkill`'s. Refused (`skills.invalid`)
 * for text that isn't a skill (what it needs, if it says, included),
 * (`skills.name_erased`) for a name of theirs they erased, and
 * `permission.person_inactive` once they are no longer a member. With
 * `onlyNew`, written only while they have no skill of that name, checked
 * in the store's transaction that writes (`after: null`), and refused
 * (`skills.name_taken`) otherwise, nothing written: so it never makes
 * text of theirs history, however a save of theirs lands meanwhile. A
 * change the store already has still answers with the version it made, so
 * a retry of the same add adds nothing twice.
 */
export const addOwnSkill = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  added: { change: string; text: string; onlyNew?: true }
): Promise<SkillAt> => {
  const reader = await skillReaderOf(env, personId, "person");
  const change = skillErrors.parse(
    "skills.invalid",
    changeSchema,
    added.change
  );
  const text = ownSkillTextOf(added.text);
  const name = skillCardOf(text)?.name;
  if (name === undefined) {
    throw skillErrors.create("skills.invalid");
  }
  const skill = { scope: "person", name } as const;
  const key = skillKeyOf(skill);
  const access: Access = { kind: "owner", person: reader.person };
  // A name they erased stays erased for good (`eraseOwnSkill`): its key
  // is closed, so a pin of one of its versions never means other text.
  if ((await ownBrain(env, reader.person).keyState(key)) === "erased") {
    throw skillErrors.create("skills.name_erased");
  }
  try {
    const { version } = await keptIn(
      env,
      key,
      access,
      async (store) =>
        await store.addInstructions({
          source: key,
          change,
          text,
          access,
          ...(added.onlyNew === true ? { after: null } : {}),
        })
    );
    return { ...skill, version };
  } catch (error) {
    if (error instanceof Error && error.message === staleVersion) {
      throw skillErrors.create("skills.name_taken");
    }
    throw error;
  }
};

/**
 * Erases the member `personId`'s own skill `name` for good, every version,
 * from their own store; its key is closed there, as `eraseSource` closes
 * one. Answers alike whether they had it. Safe to repeat; a call that
 * failed must be repeated until it returns, as `eraseSource`'s. Refused
 * once they are no longer a member (an erasure of the person erases their
 * whole store: `erasePerson`).
 *
 * The one erasure from an own store not closed in the shared ledger
 * (`erasedFromOwnStore`): a person's skill's key (`skill:person:<name>`)
 * names no person, so every member's skill of that name has the same key,
 * and closing it there would make staff's lookup of that key answer
 * erased for anyone's, once one member deleted theirs, and tell staff
 * that someone had a skill of that name. Staff's lookup answers "not
 * erased" for it, with its hedge.
 */
export const eraseOwnSkill = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  name: string
): Promise<void> => {
  const { person } = await skillReaderOf(env, personId, "person");
  const skill = skillErrors.parse("skills.invalid", skillSchema, {
    scope: "person",
    name,
  });
  await ownBrain(env, person).eraseSource({
    source: skillKeyOf(skill),
    reason: "deleted",
  });
};

// Skill proposals (GRA-1756): a draft of a person's own skill, which the
// Brain's model writes in their own store from sources of theirs that keep
// ending the same way (@grasp-os/brain-next skill-proposals.ts). Core
// decides when and from which (skill-proposals.ts); here they are named
// for the store, each call for the member core verified alone, in their
// own store alone.

/** A person's open proposal, as core reads it: its card, its text, and the sources it rests on. */
export interface OwnSkillProposal {
  key: string;
  name: string;
  description: string;
  text: string;
  restsOn: SourceRef[];
  draftedAt: Date;
}

/**
 * Asks the member `personId`'s own store to draft a skill under `key`,
 * for `subject` (core's words: the draft asks core which sources as it
 * runs, `alarmHostOf`) and `about`, unless it drafted one under it
 * already. Refused once they are no longer a member.
 */
export const proposeOwnSkill = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  { key, about, subject }: { key: string; about: string; subject: string }
): Promise<void> => {
  const { person } = await skillReaderOf(env, personId, "person");
  await ownBrain(env, person).proposeSkill({ person, key, about, subject });
};

/**
 * The member `personId`'s open proposals, each only while every source
 * version it rests on is still current and theirs to read, as their own
 * store lists them. Refused once they are no longer a member.
 */
export const ownSkillProposalsAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string
): Promise<OwnSkillProposal[]> => {
  const reader = await skillReaderOf(env, personId, "person");
  const listed = await ownBrain(env, reader.person).skillProposals({ reader });
  return listed.flatMap(({ key, text, restsOn, draftedAt }) => {
    const card = skillCardOf(text);
    return card === null
      ? []
      : [
          {
            key,
            name: card.name,
            description: card.description,
            text,
            restsOn: restsOn.map(({ source }) => sourceRefOf(source)),
            draftedAt,
          },
        ];
  });
};

/**
 * Settles the member `personId`'s proposal `key`, accepted or dismissed
 * alike: nothing is
 * drafted under it again. Refused once they are no longer a member.
 */
export const settleOwnSkillProposal = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  key: string
): Promise<void> => {
  const { person } = await skillReaderOf(env, personId, "person");
  await ownBrain(env, person).settleSkillProposal({ person, key });
};

/**
 * The gateway's refusals of a call as it is: the item's own failure. Every
 * other failure is of the way to a model, which the whole queue waits out.
 * `model.request_refused` is a provider refusing the request itself (a
 * 4xx other than its key, credit or rate: a bad request, a prompt too
 * long, a content policy), on any key. `model.failed` is not the item's:
 * on Grasp's key it is any failure of the provider, and it is connect
 * out of reach.
 */
const itemRefusals: ReadonlySet<string> = new Set<ModelErrorCode>([
  "model.invalid_call",
  "model.answer_too_long",
  "model.invalid_output",
  "model.request_refused",
]);

/**
 * The gateway's failures that need someone at the AI account: no model
 * set up or allowed, a key refused or revoked. Out of credit comes as a
 * rate limit with no wait to keep (`waitOf`).
 */
const accountTroubles: ReadonlySet<string> = new Set<ModelErrorCode>([
  "model.no_provider",
  "model.unconfigured",
  "model.not_allowed",
  "model.provider_key_failed",
  // Grasp's AI used up for the month: until the next month, or the
  // organization's own key.
  "model.grasp_limit_reached",
]);

/**
 * Room past the call's own time for the gateway's deadline: the call's
 * signal ends it first, so a call cut off is never taken for anything
 * else.
 */
const gatewayGraceMs = 5000;

/** What `error` of the gateway asks the queue to wait for, and why. */
const waitOf = (error: unknown): ModelReply => {
  const code = modelErrors.codeOf(error);
  if (code !== undefined && accountTroubles.has(code)) {
    return { kind: "busy", reason: "account" };
  }
  if (code !== "model.rate_limited") {
    return { kind: "busy", reason: "unavailable" };
  }
  const wait = isExpectedError(error)
    ? error.details?.retryAfterSeconds
    : undefined;
  // A rate limit names its wait; an account out of credit names none.
  return typeof wait === "number" && wait > 0
    ? {
        kind: "busy",
        reason: "rate_limited",
        retryAfterSeconds: Math.min(wait, modelWaitMaxSeconds),
      }
    : { kind: "busy", reason: "account" };
};

/**
 * The Brain's background work asking a model, through core's gateway like
 * every model call: the organization's model and key, judged as core's own
 * upkeep of the Brain (`brain_upkeep`), metered and audited, and cancelled
 * once the time the queue gave it is up (`timed_out`). One call is one
 * request: when the provider limits calls or the way to a model fails, the
 * gateway doesn't wait and retry; the whole queue pauses instead (`busy`).
 * The gateway's refusal of the call as it is fails the item (`refused`):
 * no provider's or gateway's words reach the Brain. Its time ends with the
 * call however it ends, as the gateway's own does (`deadline`): a timer
 * left running holds open the invocation that asked (core's clock's alarm,
 * a store's own) until it fires.
 */
const askModel =
  (env: Env): AskModel =>
  async ({ purpose, role, system, input, timeoutMs }) => {
    const limit = deadline(timeoutMs);
    const { signal } = limit;
    try {
      const { text, model } = await models(env).call({
        model: defaultModelOf(await modelSettings(env)),
        // A check asks the quick model to think little: the cheaper call.
        ...(role === "quick" ? { effort: "low" as const } : {}),
        system,
        input,
        purpose,
        trigger: { type: "system" },
        work: { platform: "brain_upkeep" },
        providerRetries: false,
        timeoutMs: timeoutMs + gatewayGraceMs,
        signal,
      });
      return { kind: "answer", text, model };
    } catch (error) {
      if (signal.aborted) {
        // No answer within the call's time, which is the item's: its own.
        return { kind: "timed_out" };
      }
      const code = modelErrors.codeOf(error);
      if (code !== undefined && itemRefusals.has(code)) {
        return { kind: "refused" };
      }
      return waitOf(error);
    } finally {
      limit.clear();
    }
  };

/**
 * The context window of the model the Brain's work asks, its quick and
 * careful work alike (the organization's default), in tokens, from the
 * gateway's catalog; null when it is an OpenAI-compatible endpoint's (the
 * catalog gives such a model a window it doesn't know), or no model is
 * set up (the calls then fail as the account's trouble). Null means a
 * version is read as one piece: a model whose window it overflows
 * refuses the call, and the item parks.
 */
const contextTokensOf = async (env: Env): Promise<number | null> => {
  let ref: ReturnType<typeof parseModelRef>;
  try {
    ref = parseModelRef(defaultModelOf(await modelSettings(env)));
  } catch {
    return null;
  }
  if (ref === undefined || ref.provider === "openai-compatible") {
    return null;
  }
  const window = ref.catalog.contextWindow;
  return window > 0 ? window : null;
};

/**
 * Core's embedders, as the Brain's background work uses them: the bulk
 * embedders, running the model core ships. Whatever an embedder answers
 * or throws, the Brain gets vectors or `unavailable`.
 */
const embeddersOf = async (env: Env): Promise<Embedders> => ({
  model: await embedderModel(),
  embed: async ({ texts, timeoutMs }) =>
    await embedInBulk(env, texts, timeoutMs),
});

// Hand-overs: what core produces reaches the Brain through its work
// queue (the contract's `handOver`). Core notes what to hand over from the
// audit events of its changes (brain-hand-overs.ts), and the clock relays
// it to the queue by key alone (brain-sources.ts `relayHandOvers`, through
// `queueHandOvers`); the queue's item asks core's producers for the source
// as their records hold it when it runs (brain-sources.ts `producersOf`,
// given to `workBrain`), and every way it ends is recorded here, the same
// for every producer: added, refused or skipped, with why. The readers are
// checked here as an add's (`sourceReadersSchema`): a producer that names
// none is refused, and nothing is added.

/**
 * A source as its producer holds it now: its change, text and readers,
 * and the text to keep instead when `text` is past a source's bound
 * (`whenTooLarge`: what it is, saying plainly that the rest was too large
 * to keep, never a cut part of it); or nothing to hand over (`gone`), and
 * why; or nothing, as the erasure of its one reader (`readers`, the store
 * that may hold it) has begun, when the Brain closes its key, as an add of
 * it may have landed after that erasure.
 */
export type Handed =
  | { kind: "gone"; skipped: HandOverSkip }
  | { kind: "erased"; readers: SourceReaders }
  | {
      kind: "source";
      change: string;
      text: string;
      whenTooLarge: string;
      readers: SourceReaders;
      /** The group it is added in (`addSource`): none for most. */
      group?: SourceRef;
      /**
       * What its producer's own code files on the version as it is added
       * (`fileOnVersion`), quoting `text`: only for a text always within a
       * source's bound, as `whenTooLarge` says none of it. None for most.
       */
      filed?: Filed;
    };

/**
 * Memories a producer's own code draws from a source's text, never a
 * model's: the entities they name, and each memory with the words of the
 * text it quotes. The system's word, as the producer wrote them.
 */
export interface Filed {
  entities: NewEntity[];
  memories: {
    about: string;
    attribute?: string;
    object?: string;
    value?: string;
    type: MemoryType;
    statement: string;
    quote: string;
  }[];
}

/**
 * Files `filed` on version `version` of `source`, which `readers` may
 * read: memories of the shared store resting on that version, readable by
 * no more than its readers (the store holds them to the version's), under
 * one change of that version, so filing it again adds nothing twice. It
 * marks the version as drawn from, so what was filed on an earlier version
 * of the source ends, and stays as history. Refused by the Brain for a
 * version erased or removed meanwhile, or a quote the version doesn't say.
 * Never for what one person alone may read: that is drawn in their own
 * store.
 */
const fileOnVersion = async (
  env: BrainEnv,
  {
    source,
    version,
    readers,
    filed,
  }: {
    source: SourceRef;
    version: number;
    readers: SourceReaders;
    filed: Filed;
  }
): Promise<void> => {
  if (readers.kind === "owner") {
    throw new Error(
      "Refused: what one person alone may read is filed in their own store"
    );
  }
  const key = sourceKeyOf(source);
  await brain(env).addMemories({
    // A source's key may take the whole length a change may: its hash.
    change: `filed:${version}:${await sha256Hex(key)}`,
    access: accessOf(readers),
    entities: filed.entities,
    memories: filed.memories.map(({ quote, ...memory }) => ({
      ...memory,
      speaker: { kind: "system" },
      basis: { kind: "source", source: key, version, quote },
    })),
    extracted: { source: key, version },
  });
};

/**
 * Why a noted source is not handed over after all, one of a fixed set:
 * its record deleted or gone, its details past their
 * retention, its reader no longer a member, its reader no longer holding
 * the role it was read under (a run's person, its workflow), or nothing of
 * it to keep (a question of no words).
 */
export type HandOverSkip =
  | "deleted"
  | "past_retention"
  | "not_a_member"
  | "no_role"
  | "no_text";

/** How a hand-over that did something ended: added, or refused for good. */
export type HandOverEnd = Exclude<HandOverResult, { kind: "nothing" }>;

/** How a hand-over ended: added, refused for good, or skipped with why. */
export type HandOverOutcome =
  | HandOverEnd
  | { kind: "skipped"; reason: HandOverSkip };

/**
 * A page of attempts at hand-overs, as core's producers answer it: each
 * source as its records hold it now, and the records of the noted
 * hand-overs this page may end, read before the sources were.
 */
export interface HandOverPage {
  /**
   * Each source's attempt, in the page's order: its source as its
   * producer reads it now, or why that read failed, and it is tried again.
   */
  handed: readonly PromiseSettledResult<Handed>[];
  /**
   * Records, in one write, that the texts of the sources at `at` (their
   * places in the page) leave core now, each only if its noted hand-over
   * is still open as this page read it; answers whether each was, in that
   * order. Nothing may leave of one that was not (an earlier attempt ended
   * it, its answer lost; or it was noted anew, which a later item hands
   * over).
   */
  started: (at: readonly number[]) => Promise<boolean[]>;
  /**
   * Records, in one write, how each of `ends` ended and ends its noted
   * hand-over, both or neither for each: nothing for one not open as this
   * page read it, so a noted hand-over ends in exactly one outcome.
   * Throws when it can't, so each is tried again.
   */
  ended: (ends: readonly PageEnd[]) => Promise<void>;
}

/** How the source at `at` (its place in its page) ended. */
export interface PageEnd {
  at: number;
  outcome: HandOverOutcome;
}

/** Core's producers, as the Brain's hand-overs reach them (brain-sources.ts). */
export interface Producers {
  /** Begins the attempts at handing each of `sources` over: a page, no source twice. */
  attempt: (sources: readonly SourceRef[]) => Promise<HandOverPage>;
}

/** The class of the Brain's work every hand-over takes. */
const handOverPriority: HandOverPriority = "conversation";

/**
 * Closes `source`'s key for good, as the erasure of its one reader
 * (`readers`) has begun: the Brain's `eraseSource`, from the store
 * `readers` say holds it.
 */
const closeKey = async (
  env: BrainEnv,
  source: SourceRef,
  readers: SourceReaders
): Promise<void> => {
  await eraseSource(env, {
    source,
    readers: checked(sourceReadersSchema, readers),
    reason: "person_erased",
  });
};

/**
 * How a hand-over is refused for good when its add was refused for a
 * closed key (`addSource`): `erased` when an erasure closed it, `removed`
 * when a removal did (`removeSource`); undefined for any other error.
 */
const closedRefusalOf = (error: unknown): "erased" | "removed" | undefined => {
  const code = brainSourceErrors.codeOf(error);
  if (code === "brain.source_erased") {
    return "erased";
  }
  return code === "brain.source_removed" ? "removed" : undefined;
};

/**
 * What a page does with a source as its producer answered it, before any
 * is added: ends it (skipped with its producer's reason, or refused for
 * good, and when its one reader's erasure began, its key closed after),
 * or adds its text, or its `whenTooLarge` when the text is past a
 * source's bound as given or as indexed (`fitsSourceText`).
 */
type Decided =
  | { kind: "end"; outcome: HandOverOutcome; closing?: SourceReaders }
  | {
      kind: "add";
      handed: Handed & { kind: "source" };
      text: string;
      readers: SourceReaders;
    };

/** Refused for good for `reason`, its key closed after when `closing`. */
const refusedFor = (
  reason: (HandOverEnd & { kind: "refused" })["reason"],
  closing?: SourceReaders
): Decided & { kind: "end" } => ({
  kind: "end",
  outcome: { kind: "refused", reason },
  ...(closing === undefined ? {} : { closing }),
});

/** What a page does with `handed` (`Decided`). */
const decidedOf = (handed: Handed): Decided => {
  if (handed.kind === "gone") {
    return {
      kind: "end",
      outcome: { kind: "skipped", reason: handed.skipped },
    };
  }
  if (handed.kind === "erased") {
    return refusedFor("erased", handed.readers);
  }
  const readers = sourceReadersSchema.safeParse(handed.readers);
  // The store's own rule for a text (`isSourceText`): a text of
  // whitespace alone, which an empty or image-only file gives, is refused
  // as `invalid` here, never tried until it is parked.
  const texts = [handed.text, handed.whenTooLarge].filter((text) =>
    isSourceText(text)
  );
  if (!readers.success || texts.length < 2) {
    return refusedFor("invalid");
  }
  const text = texts.find((each) => fitsSourceText(each));
  if (text === undefined) {
    return refusedFor("too_large");
  }
  return { kind: "add", handed, text, readers: readers.data };
};

/** What the Brain is told of a hand-over that ended as `outcome`. */
const answerOf = (outcome: HandOverOutcome): HandOverResult =>
  outcome.kind === "skipped" ? { kind: "nothing" } : outcome;

/**
 * Hands a page of sources over (`keys`), each as its producer's records
 * hold it now, through `addSource`, which takes it to the store its
 * readers belong in, and says how each ended (`HandOverAnswer`), which
 * settles its item as done:
 *
 * - nothing, when the producer has nothing to hand over: skipped, with
 *   its producer's reason;
 * - refused as `invalid`, when the producer's answer can't be added (no
 *   readers, a text that isn't one): never tried again;
 * - its text, or its `whenTooLarge` (`Decided`); refused as `too_large`
 *   when neither fits;
 * - refused as `erased` when what it adds was erased, and as `removed`
 *   when it was removed (`removeSource`): final.
 *
 * What a page reads and records it does once for all its sources: their
 * noted hand-overs and sources (`Producers`), the starts of those whose
 * texts leave core, in one write before any does, their readers'
 * erasures after every add, and every outcome, each ending its noted
 * hand-over, in one write. Each is still recorded only while its own
 * noted hand-over is open as the page read it, once
 * (`HandOverPage`). One at a time, the adds are never more at once than
 * the queue's items were.
 *
 * A source for one person alone whose erasure has begun is erased (its key
 * closed, after its refusal is recorded), never left: when the producer
 * says so (`erased`), as an add of it may have landed after the Brain's
 * erasure (began before it, the add's erasure failed or never ran), and
 * when it was added while that erasure began (core's record of it is
 * written before the Brain's erasure, and the producer checked it before
 * the add). A source fails alone, and is tried again, when its key names
 * no source, its read (a stored row of its own that can't be read
 * included), its add or its filing failed, or its close; the whole page,
 * only when a read or write of the page's failed: a store out of reach,
 * an audit write.
 */
const handOverPage = async (
  env: Env,
  producers: Producers,
  keys: readonly SourceId[]
): Promise<HandOverAnswer[]> => {
  // A key that names no source answers `failed` alone (below): tried
  // again by the queue's rules, and parked, as its item alone.
  const named = [...new Set(keys)].flatMap((key) => {
    try {
      return [{ key, source: sourceRefOf(key) }];
    } catch {
      return [];
    }
  });
  const unique = named.map(({ key }) => key);
  const sources = named.map(({ source }) => source);
  const page = await producers.attempt(sources);
  const ends: (PageEnd & { source: SourceRef; closing?: SourceReaders })[] = [];
  /** How the sources at those places ended with nothing to record. */
  const unrecorded = new Map<number, HandOverResult>();
  /** What is added, of the sources at those places. */
  interface Add {
    at: number;
    source: SourceRef;
    decided: Decided & { kind: "add" };
  }
  const adds: Add[] = [];
  for (const [at, source] of sources.entries()) {
    const read = page.handed[at];
    if (read?.status === "fulfilled") {
      const decided = decidedOf(read.value);
      if (decided.kind === "end") {
        ends.push({ at, source, ...decided });
      } else {
        adds.push({ at, source, decided });
      }
    }
  }
  const open =
    adds.length === 0 ? [] : await page.started(adds.map(({ at }) => at));
  const added: (Add & { version: number })[] = [];
  for (const [index, add] of adds.entries()) {
    const { at, source, decided } = add;
    if (open[index] === true) {
      const { handed, text, readers } = decided;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one add at a time (above)
        const { version } = await addSource(env, {
          source,
          change: handed.change,
          text,
          readers,
          ...(handed.group === undefined ? {} : { group: handed.group }),
        });
        added.push({ ...add, version });
      } catch (error) {
        const closed = closedRefusalOf(error);
        // Any other failure leaves it unanswered: tried again.
        if (closed !== undefined) {
          ends.push({ at, source, ...refusedFor(closed) });
        }
      }
    } else {
      unrecorded.set(at, { kind: "nothing" });
    }
  }
  const erased = await erasuresBegun(
    env,
    added.flatMap(({ decided: { readers } }) =>
      readers.kind === "owner" ? [readers.personId] : []
    )
  );
  for (const { at, source, decided, version } of added) {
    const { handed, readers } = decided;
    if (readers.kind === "owner" && erased.has(readers.personId)) {
      ends.push({ at, source, ...refusedFor("erased", readers) });
    } else {
      try {
        if (handed.filed !== undefined) {
          // oxlint-disable-next-line no-await-in-loop -- one at a time, as the adds
          await fileOnVersion(env, {
            source,
            version,
            readers,
            filed: handed.filed,
          });
        }
        ends.push({ at, source, outcome: { kind: "added", version } });
      } catch {
        // Unanswered: tried again, and filed then.
      }
    }
  }
  if (ends.length > 0) {
    await page.ended(ends.map(({ at, outcome }) => ({ at, outcome })));
  }
  const answers = new Map(unrecorded);
  for (const { at, source, outcome, closing } of ends) {
    if (closing === undefined) {
      answers.set(at, answerOf(outcome));
    } else {
      // After its refusal is recorded: closing the key takes its item off
      // the queue with every other of its key, so a refusal recorded after
      // could, failing, never be tried again. A close that fails leaves it
      // unanswered: tried again, it finds nothing open, and closes it then.
      try {
        // oxlint-disable-next-line no-await-in-loop -- one at a time, as the adds
        await closeKey(env, source, closing);
        answers.set(at, answerOf(outcome));
      } catch {
        // Unanswered: tried again.
      }
    }
  }
  return keys.map(
    (key) => answers.get(unique.indexOf(key)) ?? { kind: "failed" }
  );
};

/** Core's producers as the Brain's work reaches them, by its keys, a page at a time. */
const handOversOf = (env: Env, producers: Producers): HandOvers => ({
  handOver: async (keys) => await handOverPage(env, producers, keys),
});

/**
 * Puts `sources` on the shared store's work queue to be handed over, each
 * in place of one of its hand-overs still waiting or parked: their keys
 * alone, as what is added is what its producer answers when the item runs
 * (`workBrain`). One the Brain can't key (too long, a control character)
 * never will be: left out and counted in the log, never named, as an id
 * can echo what a person typed. Returns those it left out, as given. Sent
 * `handOversMax` at a time, one call after the other: a call that fails
 * leaves those after it unsent.
 */
export const queueHandOvers = async (
  env: BrainEnv,
  sources: readonly SourceRef[]
): Promise<SourceRef[]> => {
  const items: HandOverRequest["items"] = [];
  const unkeyable: SourceRef[] = [];
  for (const each of sources) {
    const source = sourceRefSchema.safeParse(each);
    if (source.success) {
      items.push({
        source: sourceKeyOf(source.data),
        priority: handOverPriority,
      });
    } else {
      unkeyable.push(each);
    }
  }
  if (unkeyable.length > 0) {
    log.warn("brain.hand_over.unkeyed", { count: unkeyable.length });
  }
  for (let at = 0; at < items.length; at += handOversMax) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other
    await brain(env).handOver({ items: items.slice(at, at + handOversMax) });
  }
  return unkeyable;
};

/**
 * One tick of the Brain's background work at `at`, the time core's clock
 * runs it: the store sweeps what adds that never finished left, repacks a
 * few blocks of vector codes, keeps its vectors to core's embedding model,
 * then runs what is due in its queue, its model calls through core's
 * gateway, its passages through core's bulk embedders and its hand-overs
 * through `producers`: core's (brain-sources.ts `producersOf`), which the
 * clock gives. Required, so no tick of the shared store forgets them; a
 * tick that hands nothing over says so with producers that read nothing.
 * Harmless late or twice.
 */
export const workBrain = async (
  env: Env,
  at: Date,
  producers: Producers
): Promise<void> => {
  await brain(env).work({
    ask: askModel(env),
    at,
    embedders: await embeddersOf(env),
    handOvers: handOversOf(env, producers),
    contextTokens: await contextTokensOf(env),
  });
};

/**
 * What a person's own store tells core of itself as its tick ends
 * (brain-own-stores.ts): numbers and flags, from its overview, field by
 * field. Nothing that names anything: no item's kind, key, error or
 * words, and no size, only whether it is near its limit.
 */
const healthOf = (overview: WorkOverview, at: Date): OwnStoreHealth => {
  let waiting = 0;
  let oldest: number | null = null;
  for (const { count, oldestAddedAt } of overview.waiting) {
    waiting += count;
    const added = oldestAddedAt.getTime();
    oldest = oldest === null ? added : Math.min(oldest, added);
  }
  return {
    reportedAt: at,
    waiting,
    oldestWaitingAt: oldest === null ? null : new Date(oldest),
    parked: overview.parkedCount,
    failing:
      overview.paused !== null ||
      overview.ledgerReplay !== "through" ||
      Object.values(overview.stepsFailed).some((failure) => failure !== null),
    notRebuilt:
      overview.embedding.model !== null && !overview.embedding.rebuilt,
    nearLimit: storeNearLimit({
      bytes: overview.storeBytes,
      limitBytes: storeBytesMax,
    }),
  };
};

/**
 * What the store named `name` works with on its own alarm (core's
 * BrainStore, brain-store.ts), when it is a person's own: core's model
 * gateway and embedders, as the clock gives the shared store's tick
 * (`workBrain`), and its health row kept for staff's totals. No
 * hand-overs: a person's own store never queues one. Only the store
 * itself asks, inside its own object, by its own name: so it works for
 * no one but its person, and its row is its own.
 */
export const alarmHostOf = async (
  env: Env,
  name: string | undefined,
  proposalRuns: (person: string, subject: string) => Promise<SourceRef[]>
): Promise<{
  ask: AskModel;
  embedders: Embedders;
  contextTokens: number | null;
  proposalSources: (subject: string) => Promise<SourceId[]>;
  report: (overview: WorkOverview) => Promise<void>;
}> => {
  const kind = storeKindOf(name);
  if (kind.kind !== "person") {
    throw new Error("Only a person's own store works on its own alarm");
  }
  return {
    ask: askModel(env),
    // Which runs a skill's draft is drawn from, as core picks them for its
    // person as it runs (skill-proposals.ts): the queue names none.
    proposalSources: async (subject) => {
      const runs = await proposalRuns(kind.person, subject);
      return runs.map((source) =>
        sourceKeyOf(checked(sourceRefSchema, source))
      );
    },
    embedders: await embeddersOf(env),
    // What extraction cuts the person's own sources to, as the shared
    // store's tick does (`workBrain`).
    contextTokens: await contextTokensOf(env),
    report: async (overview) => {
      const at = new Date();
      try {
        // A store that holds nothing any more (erasures took it all) has
        // no row: staff's count is of stores that hold anything. One
        // whose ledger isn't read through shows nothing of what it holds,
        // so it keeps its row, as failing.
        await (overview.ledgerReplay === "through" && !overview.holding
          ? forgetOwnStoreHealth(env, kind.person, at)
          : keepOwnStoreHealth(env, kind.person, healthOf(overview, at)));
      } catch {
        // Stale until the next tick: logged by a fixed name alone.
        log.warn("brain.own_store_health_unkept", {});
      }
    },
  };
};

/** The Brain's work queue, store and ledger, as staff see it (brain-report.ts). */
export const brainWorkOverview = async (env: BrainEnv): Promise<WorkOverview> =>
  await brain(env).workOverview();

/**
 * The names the store keys something by, when the report names the same
 * ones: a name either has and the other doesn't makes this `never`, so
 * the report's list fails to compile and none is dropped silently.
 */
type SameNames<Store extends string, Report extends string> = [Store] extends [
  Report,
]
  ? [Report] extends [Store]
    ? readonly Store[]
    : never
  : never;

/** Every step the store names, in the tick's order. */
const reportedSteps = brainSteps satisfies SameNames<
  keyof WorkOverview["stepsFailed"],
  BrainStep
>;

/** Every way of recall the store counts. */
const reportedWays = brainSearchWays satisfies SameNames<
  keyof WorkOverview["recall"]["ways"],
  BrainSearchWay
>;

/** Every reason the store counts a recall without meaning by. */
const reportedReasons = brainWithoutMeaningReasons satisfies SameNames<
  keyof WorkOverview["recall"]["withoutMeaning"],
  BrainWithoutMeaningReason
>;

/** A step's last failure as the staff report says it. */
const failureOf = (
  failure: StepFailure | null
): BrainReport["stepsFailed"]["ledger"] =>
  failure === null
    ? null
    : { at: failure.at.toISOString(), reason: failure.reason };

/** Each of the store's steps' last failure, as the report says it: a code and a time. */
const stepsFailedOf = (
  steps: WorkOverview["stepsFailed"]
): BrainReport["stepsFailed"] =>
  brainReportSchema.shape.stepsFailed.parse(
    Object.fromEntries(
      reportedSteps.map((step) => [step, failureOf(steps[step])])
    )
  );

/** A way's counts as the report says them, field by field. */
const wayOf = ({ recalls, failed }: WayCounts) => ({ recalls, failed });

/** Recall by each way and without meaning, as the report says it: counts. */
const recallOf = (recall: WorkOverview["recall"]): BrainReport["recall"] =>
  brainReportSchema.shape.recall.parse({
    since: recall.since.toISOString(),
    ways: Object.fromEntries(
      reportedWays.map((way) => [way, wayOf(recall.ways[way])])
    ),
    withoutMeaning: Object.fromEntries(
      reportedReasons.map((reason) => [reason, recall.withoutMeaning[reason]])
    ),
  });

/**
 * The Brain as Grasp's staff see it (brain-report.ts): its overview, field
 * by field, operational state only. What names anything is left out: a
 * work item's key and an overdue item's key (a source's key, say).
 * Erasures are counts alone: never which, when, or by what hash. What
 * its model calls spent this month comes from the gateway's records, by
 * purpose alone.
 */
export const brainStaffReport = async (
  env: BrainEnv & Pick<Env, "DB" | "SPEND_MONTH">
): Promise<
  BrainReport & Required<Pick<BrainReport, "ownStores" | "modelSpend">>
> => {
  const [overview, own, modelSpend] = await Promise.all([
    brain(env).workOverview(),
    ownStoresTotals(env),
    brainSpendByPurpose(env, spendMonth(env)),
  ]);
  return {
    now: new Date().toISOString(),
    queue: {
      waiting: overview.waiting.map(({ kind, count, oldestAddedAt }) => ({
        kind,
        count,
        oldestAddedAt: oldestAddedAt.toISOString(),
      })),
      running: overview.running,
      overdue: overview.overdue.length,
      paused:
        overview.paused === null
          ? null
          : {
              reason: overview.paused.reason,
              since: overview.paused.since.toISOString(),
              until: overview.paused.until.toISOString(),
            },
      parked: overview.parked.map((parked) => ({
        item: parked.id,
        kind: parked.kind,
        attempts: parked.attempts,
        parks: parked.parks,
        final: parked.final,
        error: parked.error,
        message: parked.message,
        parkedAt: parked.parkedAt.toISOString(),
      })),
      parkedCount: overview.parkedCount,
    },
    store: { bytes: overview.storeBytes, limitBytes: storeBytesMax },
    words: overview.words,
    embedding: {
      model: overview.embedding.model,
      chunks: overview.embedding.chunks,
      embedded: overview.embedding.embedded,
      passedOver: overview.embedding.unembeddable,
      rebuilding:
        overview.embedding.model !== null && !overview.embedding.rebuilt,
    },
    ledger: {
      replay: overview.ledgerReplay,
      erasing: overview.erasing,
      sourcesWithoutCurrent: overview.sourcesWithoutCurrent,
      source: overview.erasures.source,
      byReason: overview.erasures.byReason,
    },
    stepsFailed: stepsFailedOf(overview.stepsFailed),
    recall: recallOf(overview.recall),
    ownStores: {
      ...own,
      oldestWaitingAt: own.oldestWaitingAt?.toISOString() ?? null,
    },
    modelSpend,
  };
};

/**
 * What Grasp's staff asked of the Brain (brain-report.ts), done: a parked
 * item put back in the queue, a rebuild of the word indexes started, or
 * the embedding's rebuild started again (a re-embed).
 * `nothing` when no item of that id is parked or a rebuild is under way;
 * `unavailable` while the store reads its erasure ledger: the store's own
 * gate refuses it, applying nothing.
 */
export const actOnBrainForStaff = async (
  env: BrainEnv,
  action: BrainAction
): Promise<BrainActionOutcome> => {
  switch (action.type) {
    case "requeue": {
      return await brain(env).requeueWork(action.item);
    }
    case "rebuild_words": {
      return await brain(env).rebuildWords();
    }
    case "reembed": {
      return await brain(env).reembed();
    }
    default: {
      // A new kind of action fails to compile until it is handled here;
      // what came anyway is never echoed.
      const unhandled: never = action;
      throw new Error(`No such action (${typeof unhandled})`);
    }
  }
};

/**
 * Whether the source Grasp's staff named (brain-report.ts), by the
 * Brain's key for it, is erased, as the Brain's shared store's record of
 * its ledger says, hashed by the store as its ledger names it. The answer
 * is the store's alone, field by field: a state, and for `erased` when.
 * Never a person's own store: a staff path addresses no personal object
 * (GRA-1762), and a person's erasure is read from core's own record of it
 * alone (brain-report.ts). The answer is that the key was closed there. `eraseSource`
 * closes a source its owner keeps in their own store there first, hidden
 * and recorded in that store's ledger, and in the shared store only once
 * that returned, so the shared ledger never says erased while a copy can
 * still be read or come back after a restore. That store's hidden rows
 * are deleted by its own next tick, which this answer doesn't wait for:
 * staff name a source by its key alone, and no staff path addresses a
 * person's own store to ask.
 */
export const brainErasureForStaff = async (
  env: BrainEnv,
  source: string
): Promise<BrainErasureAnswer> => {
  const status = await brain(env).erasureStatus({ source });
  return status.state === "erased"
    ? { state: "erased", at: status.at.toISOString() }
    : { state: status.state };
};

// Memories, for a person core verified (GRA-1743): what a person's own
// chat saves of what they said (agent-remember.ts, through
// brain-memories.ts), and their undo. Everything written here is the
// person's own word (writer and speaker both them), readable by them
// alone, and kept in their own store (`person:<id>`), never in the shared
// one: the plan's rule is that a memory an agent writes is readable only
// by those who can read everything its chat read, and a person's own chat
// read only what they may. An instruction is the Brain's to keep its
// writer's own (`owner` of that writer), which this is.

const attributeNames = [...new Set(valueRules.map(({ name }) => name))];

/** Of those, the ones that hold many values side by side. */
const manyValueAttributes = [
  ...new Set(valueRules.flatMap(({ name, many }) => (many ? [name] : []))),
];

/**
 * What a memory a person says may name, as the Brain lists them, and the
 * Brain's own bounds on its texts: for the chat's tool to offer, so the
 * model chooses from these and no other number is invented.
 */
export const memoryChoices = {
  kinds: entityKinds,
  types: memoryTypes,
  attributes: attributeNames,
  manyValueAttributes,
  valueMaxLength,
  statementMaxLength,
  quoteMaxLength,
  replacesMax: memoriesPerAddMax,
} as const;

/**
 * What a memory is about: the person themselves (`own`, their own entity:
 * `ownEntityIdAs`), an entity by its id in the person's own store, or by
 * its kind and the names and exact identifiers given, linked to one the
 * store holds on an identifier alone.
 */
const memoryAboutSchema = codeMemoryAboutSchema.extend({
  own: z.literal(true).optional(),
});

const rememberedSchema = z.strictObject({
  change: changeSchema,
  about: memoryAboutSchema,
  attribute: z.enum(attributeNames).optional(),
  value: memoryText(valueMaxLength).optional(),
  type: z.enum(memoryTypes),
  statement: memoryText(statementMaxLength),
  quote: memoryText(quoteMaxLength),
  // Their own earlier memories this one replaces (`ownWordAs`), as the
  // Brain takes them (contract.ts `NewMemory.replaces`).
  replaces: z.array(memoryIdSchema).min(1).max(memoriesPerAddMax).optional(),
});

/** A memory a person said, to save for them (`rememberAs`), as its schema takes it. */
export type Remembered = z.input<typeof rememberedSchema>;

/**
 * What `rememberAs` saved: the memory and the entity it is about, and the
 * memory's own fields as the store holds them (`kept`), read back from
 * it: what the person is shown, never what the caller asked for.
 */
export interface RememberedMemory {
  memory: MemoryId;
  entity: EntityId;
  kept: Pick<Memory, "type" | "attribute" | "value" | "statement">;
}

/**
 * `error`, an erased store's or key's refusal (the Brain's own words), as
 * the code core gives it everywhere (`brain.source_erased`): final, never
 * tried again. Any other error as it is.
 */
const erasedAs = (error: unknown): unknown =>
  error instanceof Error &&
  (error.message === erasedSource || error.message === storeErased)
    ? brainSourceErrors.create("brain.source_erased")
    : error;

/**
 * Memory `memory` about `entity` in `store`, as `reader` reads it, history
 * included (with `history: false`, only while current: believed and true
 * now): every page, read at the first page's moment, until it is found.
 * Undefined when none holds it.
 */
const keptMemory = async (
  store: Brain,
  reader: Reader,
  entity: EntityId,
  memory: MemoryId,
  { history = true }: { history?: boolean } = {}
): Promise<Memory | undefined> => {
  let after: MemoriesCursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page after the last
    const page = await store.readMemories({
      entity,
      reader,
      history,
      ...(after === undefined ? {} : { after }),
    });
    const found = page.memories.find(({ id }) => id === memory);
    if (found !== undefined) {
      return found;
    }
    after = page.more ? page.next : undefined;
  } while (after !== undefined);
  return undefined;
};

/**
 * Saves what the member `personId` said as their own memory, readable by
 * them alone, in their own store: about an entity of theirs (by id, as
 * they may see it), or one found by an exact identifier there, or a new
 * one. Their new word on the same entity and one-value attribute ends
 * their earlier memory, which stays as history. `change` names this one
 * save, minted by core (a chat's tool call): the same change again
 * answers what it saved. Refused once they are no longer a member, and by
 * the Brain for what its rules refuse (an attribute their entity's kind
 * doesn't have, say).
 */
export const rememberAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  remembered: Remembered
): Promise<RememberedMemory> => {
  const { change, about, quote, ...memory } = checked(
    rememberedSchema,
    remembered
  );
  const reader = await personReaderOf(env, personId);
  const { person } = reader;
  const store = ownBrain(env, person);
  let added: Awaited<ReturnType<Brain["addMemories"]>>;
  try {
    added = await store.addMemories({
      change,
      access: { kind: "owner", person },
      // An entity's id is taken only as they may see it.
      reader,
      entities: [{ key: "about", ...about }],
      memories: [
        {
          about: "about",
          ...memory,
          speaker: { kind: "internal", person },
          basis: { kind: "writer", writer: person, quote },
        },
      ],
    });
  } catch (error) {
    throw erasedAs(error);
  }
  const [saved] = added.memories;
  const entity = added.entities.about;
  const kept =
    saved === undefined || entity === undefined
      ? undefined
      : await keptMemory(store, reader, entity, saved);
  if (saved === undefined || entity === undefined || kept === undefined) {
    throw new Error("The Brain kept no memory");
  }
  const { type, attribute, value, statement } = kept;
  return {
    memory: saved,
    entity,
    kept: { type, attribute, value, statement },
  };
};

/**
 * The statements of the member `personId`'s own memories `ids` (distinct)
 * about `entity`, in their own store, in their own word (written by them,
 * never drawn from a source), current or history (a replay of a save
 * still finds what its first try ended), in the order asked: what a save
 * of theirs that replaces them is checked against (agent-remember.ts).
 * Null when any isn't one: alike for none, one in another store, one
 * drawn from a source and one an erasure hides. Every page of the
 * entity's memories read at one moment, until each is found. Refused once
 * they are no longer a member.
 */
export const ownWordAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  entity: string,
  ids: readonly string[]
): Promise<string[] | null> => {
  const reader = await personReaderOf(env, personId);
  const store = ownBrain(env, reader.person);
  const asked = new Set(ids);
  const found = new Map<string, string>();
  let after: MemoriesCursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page after the last
    const page = await store.readMemories({
      entity: checked(entityIdSchema, entity),
      reader,
      history: true,
      ...(after === undefined ? {} : { after }),
    });
    for (const memory of page.memories) {
      // Their own word alone: written by them (one drawn from a source
      // has no writer).
      if (asked.has(memory.id) && memory.writer === reader.person) {
        found.set(memory.id, memory.statement);
      }
    }
    after = page.more ? page.next : undefined;
  } while (after !== undefined && found.size < asked.size);
  const statements = ids.flatMap((id) => found.get(id) ?? []);
  return statements.length === ids.length ? statements : null;
};

/** The names and identifiers of `entity` that `reader` may see in `store`, each page read. */
const entityNamesOf = async (
  store: Brain,
  reader: Reader,
  entity: EntityId
): Promise<{ names: string[]; identifiers: Identifier[] }> => {
  const names: string[] = [];
  const identifiers: Identifier[] = [];
  let after: EntityNamesCursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page after the last
    const page = await store.readEntityNames({
      entity,
      reader,
      ...(after === undefined ? {} : { after }),
    });
    for (const { type, value } of page.names) {
      if (type === "name") {
        names.push(value);
      } else {
        identifiers.push({ type, value });
      }
    }
    after = page.more ? page.next : undefined;
  } while (after !== undefined);
  return { names, identifiers };
};

/**
 * The exact identifier a person's own entity carries for the shared
 * entity it stands for (`correctAs`): one form, minted here alone, so
 * every correction of that shared entity links to the same entity of
 * theirs. Kept only in their own store, and never shown as one of the
 * entity's identifiers (`ownEntityAs` leaves it out).
 */
const sharedEntityRefPrefix = "grasp:shared-entity:";

/** The identifier of the person's own entity for shared entity `id`. */
const sharedEntityRefOf = (id: EntityId): Identifier => ({
  type: "ref",
  value: `${sharedEntityRefPrefix}${id}`,
});

/** Whether `identifier` is one `sharedEntityRefOf` made. */
const isSharedEntityRef = ({ type, value }: Identifier): boolean =>
  type === "ref" && value.startsWith(sharedEntityRefPrefix);

/**
 * An entity of a person's own store, as they may read it: its kind, the
 * earliest name they may see (`name`), and every name and exact
 * identifier they may see.
 */
export interface OwnEntity {
  kind: EntityKind;
  name: string | null;
  names: string[];
  identifiers: Identifier[];
}

/**
 * The entity `entity` of the member `personId`'s own store, as they may
 * read it: what a memory about it is about, named as the store holds it,
 * every page of its names read at the first page's moment. Null alike
 * when there is none or they may not. Refused once they are no longer a
 * member.
 */
export const ownEntityAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  entity: string
): Promise<OwnEntity | null> => {
  const id = checked(entityIdSchema, entity);
  const reader = await personReaderOf(env, personId);
  const store = ownBrain(env, reader.person);
  const read = await store.readEntity({ entity: id, reader });
  if (read === null) {
    return null;
  }
  const { names, identifiers } = await entityNamesOf(store, reader, id);
  return {
    kind: read.kind,
    name: read.name,
    names,
    // What stands for a shared entity is core's own link, not one of it.
    identifiers: identifiers.filter((each) => !isSharedEntityRef(each)),
  };
};

/**
 * The id of the member `personId`'s own entity: the person they are, in
 * their own store, made fresh by the first memory of their own word about
 * themselves ("me": `rememberAs` with `own`) and never found by a name or
 * an identifier. Null until then. Refused once they are no longer a
 * member.
 */
export const ownEntityIdAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string
): Promise<EntityId | null> => {
  const reader = await personReaderOf(env, personId);
  return await ownBrain(env, reader.person).ownEntity({ reader });
};

/**
 * The member `personId`'s profile (the Brain's `readProfile`, GRA-1745):
 * the current memories about their own entity in their own word, from
 * their own store, as their recall hands memories over (each with its
 * store, source and whose word), newest first, as many as fit
 * `budget.tokens`, stopping at the first that doesn't. Built now from what they
 * may read, never kept. Each is `found` along their own entity
 * (`entities`). Refused once they are no longer a member.
 */
export const profileAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  budget: { tokens: number }
): Promise<{ memories: RecalledMemory[] }> => {
  const reader = await personReaderOf(env, personId);
  const { memories } = await ownBrain(env, reader.person).readProfile({
    reader,
    budget,
  });
  return {
    memories: memories.map((memory) => {
      const { id, value: _value, endedAt: _endedAt, ...held } = memory;
      const packed: PackMemory = {
        ...held,
        memory: id,
        context: null,
        confirmed: memory.confirmed !== null,
        found: "entities",
      };
      return {
        ...packed,
        store: "own",
        source: versionRefOf(memory.source),
        said: saidOf(packed, personId),
      };
    }),
  };
};

/**
 * Undoes the save of one of the member `personId`'s own memories
 * (`rememberAs`), current, ended by a newer one of theirs, or retired
 * before: it never becomes current again, and stays as history; what the
 * save replaced is current again, whatever happened since (the Brain's
 * `RetireRequest.undo`). Only a save's own Undo calls it: the
 * notice's in Grasp and on a chat app, and the retirement of a save whose
 * notice nobody saw (unseen-memories.ts). `done` again for one they
 * retired before, so a retry never reads as not found. `nothing` alike
 * when there is no such memory (an erased one included), when it isn't
 * theirs, and when it has expired. Refused once they are no longer a
 * member.
 */
export const forgetAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  memory: string
): Promise<MemoryChangeOutcome> => {
  const id = checked(memoryIdSchema, memory);
  const reader = await personReaderOf(env, personId);
  try {
    const retired = await ownBrain(env, reader.person).retireMemory({
      memory: id,
      reader,
      writer: reader.person,
      // Their own store holds only their own word, so one forget of a
      // memory is theirs: a retry is the same change.
      change: `forget:${id}`,
      undo: true,
    });
    return retired === null ? "nothing" : "done";
  } catch (error) {
    throw erasedAs(error);
  }
};

// The Brain's Memories page (GRA-1746), for a person core verified: the
// entities they may see, what the Brain remembers about one, history
// included, the facts sources disagree on, and their confirmation or
// correction. Each reads as them, from what they may read alone, in the
// store each entity and memory is in: their own (theirs alone) or the
// shared one, whose ids are their own, so each is named with its store.
// A listing reads their own store first, then the shared one, a page of
// one store's at a time, with that store's own place to go on from: what
// they may not read takes no place in a page nor says more follow.

/** Which store: the person's own (theirs alone), or the shared one. */
export type MemoryStoreName = "own" | "shared";

export type {
  ContestedCursor,
  EntitiesCursor,
  MemoriesCursor,
  VersionChangeCursor,
} from "@grasp-os/brain-next/contract";

// The page's own lists of kinds and attributes (shared's
// brain-memories.ts, which can't reach the Brain's contract) are the
// Brain's, both ways: a kind or an attribute added to one fails here.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type AnyAttribute = {
  [K in EntityKind]: keyof (typeof entityAttributes)[K];
}[EntityKind];
const _listsAgree: [
  Same<EntityKind, BrainEntityKind>,
  Same<AnyAttribute, BrainMemoryAttribute>,
] = [true, true];

/** `store` as `reader` reaches it. */
const storeNamed = (
  env: BrainEnv,
  reader: PersonReader,
  store: MemoryStoreName
): Brain => (store === "own" ? ownBrain(env, reader.person) : brain(env));

/** Where a listing goes on: in `store`, after `after` (from its start when absent). */
export interface StorePlace<C> {
  store: MemoryStoreName;
  after?: C;
}

/** A page of a listing across both stores, and where it goes on: null at the last. */
export interface AcrossStores<T, C> {
  items: T[];
  next: StorePlace<C> | null;
}

/** A page of one store's listing, as each of the Brain's listings pages. */
interface StorePage<T, C> {
  items: T[];
  more: boolean;
  next?: C;
}

/**
 * A page of a listing across the person's own store and the shared one,
 * from `from` (their own store's start when absent): a page of the store
 * it is in, and once their own store has no more, the shared one's first
 * page with it. Their own store's part is left out while it fails
 * (`ownOr`), never the shared one's.
 */
const acrossStores = async <T, C>(
  from: StorePlace<C> | undefined,
  read: (store: MemoryStoreName, after?: C) => Promise<StorePage<T, C>>
): Promise<AcrossStores<T, C>> => {
  const place: StorePlace<C> = from ?? { store: "own" };
  const page =
    place.store === "own"
      ? await ownOr(async () => await read("own", place.after), {
          items: [],
          more: false,
        })
      : await read("shared", place.after);
  const { items } = page;
  if (page.more && page.next !== undefined) {
    return { items, next: { store: place.store, after: page.next } };
  }
  if (place.store === "shared") {
    return { items, next: null };
  }
  const shared = await read("shared");
  return {
    items: [...items, ...shared.items],
    next:
      shared.more && shared.next !== undefined
        ? { store: "shared", after: shared.next }
        : null,
  };
};

/** An entity in one of the stores, as a listing names it. */
export interface StoredEntity {
  store: MemoryStoreName;
  id: EntityId;
  kind: EntityKind;
  name: string | null;
  /**
   * The person's own entity stands for a shared one (a correction made
   * it) that they may no longer read: shown with no name at all, as for
   * one there isn't.
   */
  unreadable: boolean;
  /**
   * The person's own entity stands for a shared one, whose name it is
   * shown by (`liveNamed`): a name others said, so what is about it is
   * never shared (`publishAs`).
   */
  borrowed: boolean;
  /**
   * The shared entity a borrowed one stands for, while they may read it:
   * what a forgotten memory of theirs about it is saved again about
   * (`addAs`), as no name of it is theirs to keep.
   */
  standsFor?: EntityId;
}

/**
 * `entity` as the page names it, as `reader` may see it now. One of the
 * person's own that a correction made stands for a shared entity
 * (`sharedEntityRefOf`) and holds no name of its own: its name is that
 * shared entity's earliest name the reader may see, read live from the
 * shared store, as the page reads a shared entity, never kept; when they
 * may no longer read it, or it is gone, alike, `unreadable`. Any other
 * entity as the store gives it. Per entity: the store has no read of
 * several entities at once, so a page of own entities takes at most a
 * page of these, each two reads (its identifiers, the shared entity).
 */
const liveNamed = async (
  env: BrainEnv,
  reader: PersonReader,
  store: MemoryStoreName,
  entity: Entity
): Promise<StoredEntity> => {
  const plain = { store, ...entity, unreadable: false, borrowed: false };
  if (store !== "own" || entity.name !== null) {
    return plain;
  }
  const { identifiers } = await entityNamesOf(
    ownBrain(env, reader.person),
    reader,
    entity.id
  );
  const standsFor = identifiers.find(isSharedEntityRef);
  if (standsFor === undefined) {
    return plain;
  }
  const shared = await brain(env).readEntity({
    entity: standsFor.value.slice(sharedEntityRefPrefix.length),
    reader,
  });
  return shared === null
    ? { ...plain, unreadable: true, borrowed: true }
    : { ...plain, name: shared.name, borrowed: true, standsFor: shared.id };
};

/**
 * Most entities a page of the shelf holds (`shelfAs`): each is read whole
 * for its card, so a page is a screen's worth, never a store's.
 */
const shelfPageSize = 24;

/** Most statements a card of the shelf shows of its entity. */
const shelfPreviewMemories = 3;

/**
 * An entity on the person's shelf (`shelfAs`), as `StoredEntity` names it,
 * with its card: whether it is the person themselves (`ownEntityIdAs`),
 * how many memories about it are current for them, the first few of those
 * statements, in the store's order, and whether sources disagree on a
 * fact of it that nobody settled yet as they may see it (`contested`: a
 * confirmation settles it, its sides staying current). Read as they may
 * read it, alone.
 */
export interface ShelfEntity extends StoredEntity {
  you: boolean;
  count: number;
  /** Whether it holds more current memories than `count`, which the card read no further. */
  more: boolean;
  preview: string[];
  contested: boolean;
}

/**
 * `entity`'s card, as `reader` may read it in `store`: the first page of
 * its current memories they may read, so nothing hidden from them is
 * counted, shown or makes it contested, and a card costs the shared Brain
 * one read however much it holds (`more` past it). A store gives a fact's
 * sides together, its confirmed one first, so a fact on that page is
 * judged whole; one only later pages hold isn't seen.
 */
const shelvedOf = async (
  store: Brain,
  reader: PersonReader,
  entity: StoredEntity,
  you: boolean
): Promise<ShelfEntity> => {
  let count = 0;
  // The one-value attributes sources disagree on, and those a person
  // settled: a confirmation stands beside the sides, which stay current.
  const disputed = new Set<string>();
  const settled = new Set<string>();
  const preview: string[] = [];
  const page = await store.readMemories({ entity: entity.id, reader });
  for (const memory of page.memories) {
    count += 1;
    if (memory.contested && memory.attribute !== null) {
      disputed.add(memory.attribute);
      if (memory.confirmed !== null) {
        settled.add(memory.attribute);
      }
    }
    if (preview.length < shelfPreviewMemories) {
      preview.push(memory.statement);
    }
  }
  const contested = [...disputed].some((attribute) => !settled.has(attribute));
  return { ...entity, you, count, more: page.more, preview, contested };
};

const shelfWantedSchema = z.strictObject({
  // A word of one letter would match nearly everything the Brain holds.
  search: memoryText(valueMaxLength)
    .refine((search) => search.trim().length >= brainShelfSearchMinLength)
    .optional(),
  from: z
    .strictObject({
      store: memoryStoreSchema,
      after: entitiesCursorSchema.optional(),
    })
    .optional(),
});

/**
 * A page of the member `personId`'s shelf: the entities they may see, of
 * every kind, matching `search` when given (the Brain's `findEntities`:
 * their names, and what memories they may read say), their own store's
 * first, then the shared one's, each in the order the store finds them,
 * from `from`, each with its card (`ShelfEntity`). Unsearched, the person
 * themselves leads the first page, once they said anything about
 * themselves, and no later one. Refused once they are no longer a member.
 */
export const shelfAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted:
    | { search?: string; from?: StorePlace<EntitiesCursor> }
    | Readonly<Record<string, unknown>>
): Promise<AcrossStores<ShelfEntity, EntitiesCursor>> => {
  const { search, from } = checked(shelfWantedSchema, wanted);
  // The person on their own Brain page: both stores (`"person"` reach).
  const reader = await personReaderOf(env, personId);
  const own = ownBrain(env, reader.person);
  const yours = await ownOr(async () => await own.ownEntity({ reader }), null);
  const isYou = (store: MemoryStoreName, id: EntityId): boolean =>
    store === "own" && id === yours;
  // Unsearched, the person themselves stands first, alone of the listing.
  const pinned = search === undefined && yours !== null;
  const page = await acrossStores(from, async (name, after) => {
    const store = storeNamed(env, reader, name);
    const found = await store.findEntities({
      reader,
      limit: shelfPageSize,
      ...(search === undefined ? {} : { search }),
      ...(after === undefined ? {} : { after }),
    });
    const listed = found.entities.filter(
      ({ id }) => !(pinned && isYou(name, id))
    );
    return {
      items: await Promise.all(
        listed.map(
          async (each) =>
            await shelvedOf(
              store,
              reader,
              await liveNamed(env, reader, name, each),
              isYou(name, each.id)
            )
        )
      ),
      more: found.more,
      next: found.next,
    };
  });
  if (!pinned || from !== undefined || yours === null) {
    return page;
  }
  const you = await ownOr(
    async () => await own.readEntity({ entity: yours, reader }),
    null
  );
  if (you === null) {
    return page;
  }
  const shelved = await ownOr(
    async () =>
      await shelvedOf(
        own,
        reader,
        { store: "own", ...you, unreadable: false, borrowed: false },
        true
      ),
    null
  );
  return shelved === null
    ? page
    : { items: [shelved, ...page.items], next: page.next };
};

const entityRefSchema = z.strictObject({
  store: memoryStoreSchema,
  id: entityIdSchema,
});

/**
 * A memory as the page shows it: the store's own, with the source it was
 * drawn from as its producer named it, and the entity it relates to with
 * its earliest name the reader may see.
 */
export interface StoredMemory extends Omit<Memory, "source" | "object"> {
  store: MemoryStoreName;
  source: { source: SourceRef; version: number } | null;
  object: { id: EntityId; name: string | null } | null;
}

/** `memories` of `store`, as the page shows them to `reader` (above). */
const storedMemories = async (
  store: Brain,
  name: MemoryStoreName,
  reader: Reader,
  memories: readonly Memory[]
): Promise<StoredMemory[]> => {
  const objects = [
    ...new Set(
      memories.flatMap(({ object }) => (object === null ? [] : [object]))
    ),
  ];
  const names = new Map(
    await Promise.all(
      objects.map(async (id) => {
        const read = await store.readEntity({ entity: id, reader });
        return [id, read?.name ?? null] as const;
      })
    )
  );
  return memories.map(({ source, object, ...memory }) => ({
    ...memory,
    store: name,
    source:
      source === null
        ? null
        : { source: sourceRefOf(source.source), version: source.version },
    object:
      object === null ? null : { id: object, name: names.get(object) ?? null },
  }));
};

const memoriesWantedSchema = z.strictObject({
  entity: entityRefSchema,
  after: memoriesCursorSchema.optional(),
});

/** A page of an entity's memories, and where it goes on: null at the last. */
export interface StoredMemoryPage {
  /**
   * The entity as the reader may see it now (`liveNamed`), what the page
   * names it by: null alike when there is none and when they may no
   * longer see it.
   */
  entity: StoredEntity | null;
  memories: StoredMemory[];
  next: MemoriesCursor | null;
}

/**
 * A page of what the Brain remembers about `entity` that the member
 * `personId` may read, history included, in the store's order, after
 * `after`: none, alike, for an entity there isn't or they may not see.
 * Refused once they are no longer a member.
 */
export const memoriesAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted:
    | { entity: { store: MemoryStoreName; id: string }; after?: MemoriesCursor }
    | Readonly<Record<string, unknown>>
): Promise<StoredMemoryPage> => {
  const { entity, after } = checked(memoriesWantedSchema, wanted);
  // The person on their own Brain page: both stores (`"person"` reach).
  const reader = await personReaderOf(env, personId);
  const store = storeNamed(env, reader, entity.store);
  const [page, read] = await Promise.all([
    store.readMemories({
      entity: entity.id,
      reader,
      history: true,
      ...(after === undefined ? {} : { after }),
    }),
    store.readEntity({ entity: entity.id, reader }),
  ]);
  return {
    entity:
      read === null ? null : await liveNamed(env, reader, entity.store, read),
    memories: await storedMemories(store, entity.store, reader, page.memories),
    next: page.more && page.next !== undefined ? page.next : null,
  };
};

/** A fact sources disagree on, as the page shows it. */
export interface StoredContestedFact {
  about: StoredEntity;
  attribute: string;
  sides: StoredMemory[];
  more: boolean;
}

const contestedWantedSchema = z.strictObject({
  from: z
    .strictObject({
      store: memoryStoreSchema,
      after: contestedCursorSchema.optional(),
    })
    .optional(),
});

/**
 * A page of the facts sources disagree on that the member `personId` may
 * read, their own store's first, then the shared one's, from `from`: each
 * with the entity it is about and its first sides, as the store gives
 * them. Refused once they are no longer a member.
 */
export const contestedAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted:
    | { from?: StorePlace<ContestedCursor> }
    | Readonly<Record<string, unknown>> = {}
): Promise<AcrossStores<StoredContestedFact, ContestedCursor>> => {
  const { from } = checked(contestedWantedSchema, wanted);
  // The person on their own Brain page: both stores (`"person"` reach).
  const reader = await personReaderOf(env, personId);
  return await acrossStores(from, async (name, after) => {
    const store = storeNamed(env, reader, name);
    const page = await store.listContested({
      reader,
      ...(after === undefined ? {} : { after }),
    });
    const facts = await Promise.all(
      page.facts.map(async ({ about, attribute, memories, more }) => {
        const entity = await store.readEntity({ entity: about, reader });
        // Read after the listing: who may read a source can change in
        // between, and a fact they may no longer read is left out, as the
        // store leaves out what that change hides (contract v11).
        return entity === null
          ? []
          : [
              {
                about: await liveNamed(env, reader, name, entity),
                attribute,
                sides: await storedMemories(store, name, reader, memories),
                more,
              },
            ];
      })
    );
    return { items: facts.flat(), more: page.more, next: page.next };
  });
};

/** A memory of a version's change, as the page shows it (`versionChangeAs`). */
export interface ChangedStoredMemory {
  part: VersionChangePart;
  memory: StoredMemory;
  rivals: StoredMemory[];
  moreRivals: boolean;
}

/** An entity a page of a version's change names, as the page shows it. */
export interface ChangedStoredEntity extends StoredEntity {
  /** The version made it seen: their first memory of it rests on it. */
  firstSeen: boolean;
}

/** A page of what a version of a source changed, and where it goes on: null at the last. */
export interface StoredVersionChange {
  memories: ChangedStoredMemory[];
  entities: ChangedStoredEntity[];
  next: VersionChangeCursor | null;
}

const versionChangeWantedSchema = versionRefSchema.extend({
  after: versionChangeCursorSchema.optional(),
});

/**
 * A page of what version `version` of `source` changed that the member
 * `personId` may read (the Brain's `readVersionChange`): what it added,
 * what it ended, the rivals of what it added that stands contested, and
 * the entities those name, after `after`. Null alike for a version there
 * isn't and one they may not read. Of the store the source is kept in:
 * the shared one, else their own, as `readSourceVersionAs` reads it.
 * Refused once they are no longer a member.
 */
export const versionChangeAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted:
    | { source: SourceRef; version: number; after?: VersionChangeCursor }
    | Readonly<Record<string, unknown>>
): Promise<StoredVersionChange | null> => {
  const { source, version, after } = checked(versionChangeWantedSchema, wanted);
  // The person on their own Brain page: both stores (`"person"` reach).
  const reader = await personReaderOf(env, personId);
  const request = {
    source: sourceKeyOf(source),
    version,
    reader,
    ...(after === undefined ? {} : { after }),
  };
  const shared = await brain(env).readVersionChange(request);
  const name: MemoryStoreName = shared === null ? "own" : "shared";
  const store = storeNamed(env, reader, name);
  const page = shared ?? (await store.readVersionChange(request));
  if (page === null) {
    return null;
  }
  const shown = async (memories: readonly Memory[]) =>
    await storedMemories(store, name, reader, memories);
  return {
    memories: await Promise.all(
      page.memories.map(async ({ part, memory, rivals, moreRivals }) => {
        const [[stored], storedRivals] = await Promise.all([
          shown([memory]),
          shown(rivals),
        ]);
        if (stored === undefined) {
          throw new Error("A memory of a change shown as none");
        }
        return { part, memory: stored, rivals: storedRivals, moreRivals };
      })
    ),
    entities: await Promise.all(
      page.entities.map(async ({ firstSeen, ...entity }) => ({
        ...(await liveNamed(env, reader, name, entity)),
        firstSeen,
      }))
    ),
    next: page.more && page.next !== undefined ? page.next : null,
  };
};

const memoryRefSchema = z.strictObject({
  store: memoryStoreSchema,
  entity: entityIdSchema,
  memory: memoryIdSchema,
});

/** A memory, by its store and id, with the entity it is about. */
export type StoredMemoryRef = z.infer<typeof memoryRefSchema>;

const memoryPlaceSchema = memoryRefSchema.omit({ entity: true });

/** A memory, by its store and id. */
export type StoredMemoryPlace = z.infer<typeof memoryPlaceSchema>;

/**
 * The member `personId` settles a fact sources disagree on: confirms
 * memory `memory`, current and one they may read, over the current
 * memories they may read that say otherwise, as their own word (the
 * Brain's `confirmMemory`): `nothing` alike for one there isn't, they may
 * not read, that isn't current, or that nothing they may read contests (a
 * saved memory is taken as correct). Refused once they are no longer a
 * member.
 */
export const confirmAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  memory: StoredMemoryPlace | Readonly<Record<string, unknown>>
): Promise<MemoryChangeOutcome> => {
  const { store, memory: id } = checked(memoryPlaceSchema, memory);
  // The person on their own Brain page: both stores (`"person"` reach).
  const reader = await personReaderOf(env, personId);
  try {
    return await storeNamed(env, reader, store).confirmMemory({
      memory: id,
      reader,
    });
  } catch (error) {
    throw erasedAs(error);
  }
};

const correctionSchema = z.strictObject({
  wrong: memoryRefSchema,
  right: memoryText(valueMaxLength),
  // Minted once by the page when the person starts the correction.
  change: z.uuid(),
});

/** A correction, as `correctAs` takes it. */
export type Correction = z.input<typeof correctionSchema>;

/**
 * The member `personId` says memory `wrong` is wrong, and what is right
 * (`right`): saved as their own word, readable by them alone, in their own
 * store (`rememberAs`), and confirmed there over what they may read that
 * says otherwise. About the same entity: in their own store by its id;
 * from the shared one, the entity of theirs that stands for it, found by
 * its exact identifier (`sharedEntityRefOf`) alone, made at the first
 * correction with no name of its own (`liveNamed` names it). Under the same
 * attribute when it holds a value, so a newer correction of a one-value
 * attribute ends the one before. A wrong memory that is their own word is
 * one the correction replaces (`NewMemory.replaces`): ended, kept as
 * history, whatever its attribute (on a many-value one the correction
 * would otherwise stand beside it), and current again once the
 * correction's own save is undone, never what it replaced in turn.
 *
 * The shared store is left as it is: a correction others may read would
 * widen what the person read, theirs to publish, not this. What is saved
 * is built from what never changes for one correction (the entity's id
 * and kind, the memory's attribute and type, the text), so the same
 * `change` again answers what it saved while the wrong memory is one they
 * may still read, whatever else has happened to it since (ended by it, or
 * retired), and confirms again, a repeat that records nothing new. Once they may no longer read it (its source narrowed or
 * erased), a retry answers null, as for any memory they may not read: a
 * correction an earlier try saved stays in their own store, where the
 * page shows it. The same `change`
 * with other text is refused (`brain.correction_reused`). Null alike when
 * the memory isn't one they may read and when it is a relation. Refused
 * once they are no longer a member.
 */
export const correctAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  correction: Correction | Readonly<Record<string, unknown>>
): Promise<RememberedMemory | null> => {
  const { wrong, right, change } = checked(correctionSchema, correction);
  // The person on their own Brain page: both stores (`"person"` reach).
  const reader = await personReaderOf(env, personId);
  const store = storeNamed(env, reader, wrong.store);
  const [read, entity] = await Promise.all([
    keptMemory(store, reader, wrong.entity, wrong.memory),
    store.readEntity({ entity: wrong.entity, reader }),
  ]);
  // A relation names another entity, which the person's own word can't:
  // it is not one a correction takes, alike for one there isn't.
  if (read === undefined || entity === null || read.object !== null) {
    return null;
  }
  // No name of the shared entity is copied: a copy would outlive a
  // narrowing or an erasure of the source that gave it. The page names
  // it live (`liveNamed`).
  const about =
    wrong.store === "own"
      ? { id: entity.id, kind: entity.kind }
      : { kind: entity.kind, identifiers: [sharedEntityRefOf(entity.id)] };
  const attribute = read.attribute ?? undefined;
  // Their own word it replaces (`NewMemory.replaces`): ended, kept as
  // history, and current again once the correction's save is undone.
  const theirs = wrong.store === "own" && read.writer === reader.person;
  let saved: RememberedMemory;
  try {
    saved = await rememberAs(env, personId, {
      change: `correct:${change}`,
      about,
      ...(attribute === undefined ? {} : { attribute, value: right }),
      type: read.type,
      statement: right,
      quote: right,
      ...(theirs ? { replaces: [read.id] } : {}),
    });
  } catch (error) {
    if (error instanceof Error && error.message === changeReused) {
      throw brainMemoryErrors.create("brain.correction_reused");
    }
    throw error;
  }
  try {
    // A correction takes a side against what it corrects: confirmed as
    // it is saved, whatever contests it in their own store.
    await ownBrain(env, reader.person).confirmMemory({
      memory: saved.memory,
      reader,
      correction: true,
    });
  } catch (error) {
    throw erasedAs(error);
  }
  return saved;
};

/** Whether the store refused an add as a change it holds with other content. */
const reused = (error: unknown): boolean =>
  error instanceof Error && error.message === changeReused;

// The page's bound on a memory a person adds (its field's `maxLength`) is
// the Brain's on a statement: a type error the day the two part.
const addedStatementMax: typeof statementMaxLength =
  brainMemoryStatementMaxLength;

/**
 * Control characters and the marks that turn text's direction: a name the
 * page showed carries none (`addingSchema`), so none can make one of the
 * person's own read as another.
 */
const unshownCharacters =
  /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

const addingSchema = z.strictObject({
  about: entityRefSchema,
  shown: z
    .strictObject({
      kind: z.enum(entityKinds),
      name: memoryText(valueMaxLength).refine(
        (name) => !unshownCharacters.test(name),
        "a name the page showed holds no control or direction marks"
      ),
    })
    .optional(),
  type: z.enum(memoryTypes).default("fact"),
  attribute: z.enum(attributeNames).optional(),
  value: memoryText(valueMaxLength).optional(),
  statement: memoryText(addedStatementMax),
  // Minted once by the page when the person starts writing it.
  change: z.uuid(),
});

/** A memory the person adds on their Memories page, as `addAs` takes it. */
export type Adding = z.input<typeof addingSchema>;

/**
 * The member `personId` adds a memory on their Memories page, in their
 * own word (`statement`, its own quote), readable by them alone, in their
 * own store (`rememberAs`): about `about` as they may see it now, in their
 * own store by its id, or from the shared one, the entity of theirs that
 * stands for it, found by its exact identifier alone (`sharedEntityRefOf`,
 * as `correctAs` finds it), so no name of the shared entity is copied and
 * nothing of it outlives their access. Of `type` (a fact unless given),
 * under `attribute` with `value` when given (the Brain's rules refuse one
 * the entity's kind lacks): what a forgotten memory of theirs said, saved
 * again by the page's Undo. The person's own entity takes it whatever is
 * left of it (a forget of its last memory hides it from every read). The
 * same `change` again answers what it saved; with other content it is
 * refused (`brain.memory_reused`). Null when the entity isn't one they may
 * see, alike for one there isn't and one of theirs whose every memory they
 * forgot, unless the page says how it showed one of their own (`shown`,
 * its kind and name, for an Undo): then about that name, which links to
 * the entity a forgotten memory named as any add by its name does
 * (linking.ts `linkedByName`), or makes one of theirs by that name. One
 * of theirs that stands for a shared entity is saved again about that
 * shared one (`standsFor`), by its exact identifier, never a name.
 * The same Undo again answers what it saved, also once the first revived
 * the entity so that its id finds it now: the change, as it was asked by
 * name, is asked again so. Refused once they are no longer a member.
 */
export const addAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  adding: Adding | Readonly<Record<string, unknown>>
): Promise<RememberedMemory | null> => {
  const { about, change, shown, ...memory } = checked(addingSchema, adding);
  const reader = await personReaderOf(env, personId);
  const own = ownBrain(env, reader.person);
  let entity: Entity | null;
  let yours: EntityId | null;
  try {
    [entity, yours] = await Promise.all([
      storeNamed(env, reader, about.store).readEntity({
        entity: about.id,
        reader,
      }),
      about.store === "own" ? own.ownEntity({ reader }) : null,
    ]);
  } catch (error) {
    throw erasedAs(error);
  }
  let aboutThem: Remembered["about"] | undefined;
  if (yours !== null && yours === about.id) {
    // The person themselves, also once every memory about them was
    // forgotten, which no read sees: their own entity is never lost.
    aboutThem = { kind: "person", own: true };
  } else if (entity !== null) {
    aboutThem =
      about.store === "own"
        ? { id: entity.id, kind: entity.kind }
        : { kind: entity.kind, identifiers: [sharedEntityRefOf(entity.id)] };
  } else if (about.store === "own" && shown !== undefined) {
    // Theirs, hidden once they forgot its last memory: named again as
    // they saw it, in their own store alone.
    aboutThem = { kind: shown.kind, names: [shown.name] };
  }
  if (aboutThem === undefined) {
    return null;
  }
  // As a first Undo asked it, when its id finds the entity now because
  // that Undo revived it: only ever the same change again, which the store
  // answers with what it saved, or refuses for other content.
  const asFirstAsked: Remembered["about"] | undefined =
    about.store === "own" && shown !== undefined && "id" in aboutThem
      ? { kind: shown.kind, names: [shown.name] }
      : undefined;
  const saveAbout = async (
    them: Remembered["about"]
  ): Promise<RememberedMemory> =>
    await rememberAs(env, personId, {
      change: `add:${change}`,
      about: them,
      ...memory,
      quote: memory.statement,
    });
  try {
    return await saveAbout(aboutThem);
  } catch (error) {
    if (!reused(error)) {
      throw error;
    }
  }
  if (asFirstAsked !== undefined) {
    try {
      return await saveAbout(asFirstAsked);
    } catch (error) {
      if (!reused(error)) {
        throw error;
      }
    }
  }
  throw brainMemoryErrors.create("brain.memory_reused");
};

// Sharing a memory (GRA-1815, threat model on the issue): a person
// widens one of their own memories on purpose, as a new memory in the
// shared store, in their own word, for a team they are in or the
// company. Their own stays as it is, theirs alone: nothing only one
// person may read leaves their own store but the text they confirmed.
// Only the person, on their own session, shares (brain-memories-rpc.ts):
// no agent, App or workflow reaches this.

/** The types a person may share: what is true, never how Grasp acts for them. */
const shareableTypes: ReadonlySet<MemoryType> = new Set(["fact", "decision"]);

/**
 * The attributes a person never shares, whatever its type: how Grasp acts
 * for them (contract.ts `isPersonsOwnWordOnly`), which would steer
 * colleagues' agents.
 */
const personalAttributes: ReadonlySet<string> = new Set([
  "instruction",
  "preference",
]);

/** A moment as the page shows it and sends it back: ISO 8601, or null for none. */
const shownMoment = z.iso.datetime().nullable();

const shareSchema = z.strictObject({
  memory: z.strictObject({ entity: entityIdSchema, memory: memoryIdSchema }),
  shown: z.strictObject({
    about: z.string(),
    attribute: z.string().nullable(),
    type: z.enum(memoryTypes),
    value: z.string().nullable(),
    statement: z.string(),
    validFrom: shownMoment,
    validUntil: shownMoment,
  }),
  audience: z.union([z.literal("company"), z.strictObject({ team: idSchema })]),
  // Minted once by the page when the person opens the share.
  change: z.uuid(),
});

/** A share, as `publishAs` takes it. */
export type Share = z.input<typeof shareSchema>;

/**
 * What `publishAs` shared: the new memory and its entity, in the shared
 * store, and the change and stored time that made it (one audit event per
 * share, however often it is repeated).
 */
export interface Shared {
  memory: MemoryId;
  entity: EntityId;
  once: { change: string; at: Date };
}

/**
 * Whether `memory`, about an entity of kind `kind`, is of a kind a person
 * may share: a fact or decision naming no second entity, never how Grasp
 * acts for them, and never about a person (a colleague, a contact, or
 * themselves): what may be said of a person to others is the owner's to
 * decide first, so none is shared for now.
 */
const isShareable = (
  { object, type, attribute }: Memory,
  kind: EntityKind
): boolean =>
  kind !== "person" &&
  object === null &&
  shareableTypes.has(type) &&
  (attribute === null || !personalAttributes.has(attribute));

/** `at` as the page shows a moment (`shownMoment`). */
const momentShown = (at: Date | null): string | null =>
  at === null ? null : at.toISOString();

/**
 * Memory `ref` of `reader`'s own store, what a share of it copies: the
 * memory, its entity's kind and its entity's own earliest name, read now.
 * Null alike when there is none current, when it isn't of a kind shared
 * (`isShareable`), when its entity has no name of its own (none at all, or
 * only one borrowed from the shared entity it stands for: `liveNamed`),
 * and when its name, value, statement or dates aren't exactly what
 * `shown` says.
 */
const toShare = async (
  env: BrainEnv,
  reader: PersonReader,
  ref: { entity: EntityId; memory: MemoryId },
  shown: z.infer<typeof shareSchema>["shown"]
): Promise<{ read: Memory; kind: EntityKind; name: string } | null> => {
  const own = ownBrain(env, reader.person);
  let read: Memory | undefined;
  let entity: Entity | null;
  try {
    [read, entity] = await Promise.all([
      keptMemory(own, reader, ref.entity, ref.memory, { history: false }),
      own.readEntity({ entity: ref.entity, reader }),
    ]);
  } catch (error) {
    throw erasedAs(error);
  }
  // Named only by its own names: one that takes its name from a shared
  // entity it stands for (a correction made it, `liveNamed`) would carry
  // a name others said, read by whoever may read it there, to readers who
  // may not: never shared, as one with no name isn't.
  const name = entity?.name ?? null;
  if (
    read === undefined ||
    entity === null ||
    name === null ||
    !isShareable(read, entity.kind)
  ) {
    return null;
  }
  // Every field the copy carries, each as the page showed it: what it is
  // about, its attribute and type, its value, statement and dates.
  const asShown =
    name === shown.about &&
    read.attribute === shown.attribute &&
    read.type === shown.type &&
    read.value === shown.value &&
    read.statement === shown.statement &&
    momentShown(read.validFrom) === shown.validFrom &&
    momentShown(read.validUntil) === shown.validUntil;
  return asShown ? { read, kind: entity.kind, name } : null;
};

/**
 * Whom the member `personId` may share a memory with (`publishAs`): the
 * company, when it has at least `shareAudienceMembersMin` members, and
 * the teams they are in now with as many, by name. Refused once they are
 * no longer a member.
 */
export const shareAudiencesAs = async (
  env: ReaderEnv,
  personId: string
): Promise<{ company: boolean; teams: { id: string; name: string }[] }> => {
  const member = await memberOf(env, checked(idSchema, personId));
  if (member === undefined) {
    throw permissionErrors.create("permission.person_inactive");
  }
  const large = await largeEnoughAudiences(
    env.DB,
    member.teams.map(({ id }) => id)
  );
  return {
    company: large.company,
    teams: member.teams
      .filter(({ id }) => large.teams.has(id))
      .map(({ id, name }) => ({ id, name })),
  };
};

/**
 * The member `personId` shares a memory of their own store with a team
 * they are in now, or the company: a new memory in the shared store, in
 * their own word (speaker and writer them), readable by that group, with
 * its own history. Their own memory keeps its readers and its history.
 *
 * Only a current fact or decision about a named entity that isn't a
 * person, naming no second entity (`isShareable`), and only while it says
 * exactly what `shown` says they were shown: what it is about (the name
 * the page shows for its entity, `liveNamed`), its value, its statement
 * and the dates it is true. What is shared is those and the entity's
 * kind, its attribute and type, so a time-bound fact ends for its readers
 * when it ends for them: never the quote it rests on (their chat's words,
 * a mail's), its source, the entity's other names or exact identifiers,
 * nor core's link to a shared entity. So its entity links only on that
 * one name, within the audience's own readers (the Brain's `coveredSql`).
 *
 * Null alike when there is no such memory of theirs (someone else's, a
 * shared one, one ended, erased or out of use), when it is of a kind
 * never shared, and when it no longer says what was shown. Refused with
 * `brain.audience_not_yours` for a team they aren't in, alike whether the
 * team exists; with `brain.share_reused` for a change shared before with
 * other content (another audience, say); with `brain.share_taken_back`
 * for a change whose share they took back since, or that a newer share of
 * theirs replaced. The same `change` again answers what it shared, while
 * the memory still says what was shown. Refused once they are no longer a
 * member.
 */
export const publishAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  share: Share | Readonly<Record<string, unknown>>
): Promise<Shared | null> => {
  const { memory, shown, audience, change } = checked(shareSchema, share);
  const reader = await personReaderOf(env, personId);
  const group =
    audience === "company" ? companyGroup : teamGroup(audience.team);
  // Their teams as core counts them now, and the company.
  if (!reader.groups.includes(group)) {
    throw brainMemoryErrors.create("brain.audience_not_yours");
  }
  const shared = await toShare(env, reader, memory, shown);
  if (shared === null) {
    return null;
  }
  // Each large enough that a reader can't tell who shared it
  // (`largeEnoughAudiences`): refused as a team they aren't in is.
  const large = await largeEnoughAudiences(
    env.DB,
    audience === "company" ? [] : [audience.team]
  );
  const largeEnough =
    audience === "company" ? large.company : large.teams.has(audience.team);
  if (!largeEnough) {
    throw brainMemoryErrors.create("brain.audience_not_yours");
  }
  const { read, kind, name } = shared;
  const { person } = reader;
  const store = brain(env);
  let added: Awaited<ReturnType<Brain["addMemories"]>>;
  try {
    added = await store.addMemories({
      // One share of one person: another's key can't answer theirs.
      change: `publish:${person}:${change}`,
      access: { kind: "audience", group },
      entities: [{ key: "about", kind, names: [name] }],
      memories: [
        {
          about: "about",
          // Each optional field on its own: a value may stand without an
          // attribute, and is copied as it was shown.
          ...(read.attribute === null ? {} : { attribute: read.attribute }),
          ...(read.value === null ? {} : { value: read.value }),
          type: read.type,
          statement: read.statement,
          ...(read.validFrom === null ? {} : { validFrom: read.validFrom }),
          ...(read.validUntil === null ? {} : { validUntil: read.validUntil }),
          speaker: { kind: "internal", person },
          basis: { kind: "writer", writer: person },
        },
      ],
    });
  } catch (error) {
    if (error instanceof Error && error.message === changeReused) {
      throw brainMemoryErrors.create("brain.share_reused");
    }
    throw erasedAs(error);
  }
  const [saved] = added.memories;
  const { about } = added.entities;
  if (saved === undefined || about === undefined) {
    throw new Error("The Brain kept no memory");
  }
  // A replay of a share taken back since answers the copy the change
  // made, which they retired: said so, never answered as shared. One
  // another share of theirs ended since (two at once, or a newer one) is
  // still theirs, and answered as shared: it was.
  const [copy, readable] = await Promise.all([
    keptMemory(store, reader, about, saved),
    store.readableMemories({ memories: [saved], reader }),
  ]);
  if (copy === undefined || !readable.includes(saved)) {
    throw brainMemoryErrors.create("brain.share_taken_back");
  }
  return {
    memory: saved,
    entity: about,
    once: { change: `publish:${person}:${change}`, at: copy.learnedAt },
  };
};

/**
 * The member `personId` takes back a memory they shared (`publishAs`),
 * whoever may read it now, themselves included (they may have left the
 * team they shared it with): it is retired in the shared store by their
 * own lineage alone (the Brain's `retireWritten`), with every older copy
 * of theirs it ended, current for nobody from then on, and stays as
 * history for its readers: when and by which change, the same again for
 * one taken back before. Nothing of it is read. Null alike when there is
 * no such memory and when it isn't their own word. Refused once they are
 * no longer a member.
 */
export const unpublishAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  memory: string
): Promise<RetiredMemory | null> => {
  const id = checked(memoryIdSchema, memory);
  const { person } = await personReaderOf(env, personId);
  try {
    return await brain(env).retireWritten({
      memory: id,
      writer: person,
      // One take-back of one memory of theirs: a retry is the same change.
      change: `unpublish:${person}:${id}`,
    });
  } catch (error) {
    throw erasedAs(error);
  }
};

/** Whom a memory a person shared is read by: a team, by its id, the company, or neither. */
export type SharedAudience = { team: string } | "company" | null;

/**
 * A memory a person shared and hasn't taken back: its id, whom it is
 * shared with, when, and the memory as they read it now (`StoredMemory`),
 * or null when they may no longer read it (out of the team): then its id,
 * audience and time alone.
 */
export interface SharedMemory {
  id: MemoryId;
  audience: SharedAudience;
  sharedAt: Date;
  memory: StoredMemory | null;
}

/** A page of what a person shared, and where it goes on: null at the last. */
export interface SharedPage {
  memories: SharedMemory[];
  next: WrittenCursor | null;
}

/** The audience a share's `access` names (`publishAs`). */
const sharedAudienceOf = (access: Access | null): SharedAudience => {
  if (access?.kind !== "audience") {
    return null;
  }
  if (access.group === companyGroup) {
    return "company";
  }
  return access.group.startsWith(teamPrefix)
    ? { team: access.group.slice(teamPrefix.length) }
    : null;
};

/**
 * A page of what the member `personId` shared and hasn't taken back
 * (`publishAs`: their own word in the shared store), after `after`, by
 * when they shared it: each with whom it is shared with, and the memory
 * itself only while they may read it. Refused once they are no longer a
 * member.
 */
export const sharedAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  after?: unknown
): Promise<SharedPage> => {
  const cursor =
    after === undefined || after === null
      ? undefined
      : checked(writtenCursorSchema, after);
  const reader = await personReaderOf(env, personId);
  const store = brain(env);
  const page = await store.listWritten({
    writer: reader.person,
    reader,
    ...(cursor === undefined ? {} : { after: cursor }),
  });
  const readable = page.memories.flatMap(({ memory }) =>
    memory === null ? [] : [memory]
  );
  const stored = await storedMemories(store, "shared", reader, readable);
  const shown = new Map(stored.map((each) => [each.id, each]));
  return {
    memories: page.memories.map(({ id, access, learnedAt }) => ({
      id,
      audience: sharedAudienceOf(access),
      sharedAt: learnedAt,
      memory: shown.get(id) ?? null,
    })),
    next: page.more && page.next !== undefined ? page.next : null,
  };
};

// Entities for code (GRA-1837, threat model on the issue): the entities
// an App's action or a workflow's step reads, and their cards. All of it
// in the shared store, read as the company alone (`company`): code never
// reads a person's own store or a team's. Whether code may read at all
// (its grant) is its caller's to decide first (brain-recall.ts).

/**
 * `error` as core gives it: an erased store's or key's as
 * `brain.source_erased` (`erasedAs`); a refusal of the Brain's rules
 * (an id it doesn't name, a cursor it didn't give) as
 * `brain.request_invalid`, the same whatever the rule, so
 * an id the reader may not read is refused as one nobody holds. A store
 * restoring an export, or any other error, as it is: not the caller's to
 * mend.
 */
const refusedAs = (error: unknown): unknown => {
  if (error instanceof Error && error.message === staleWriter) {
    return functionErrors.create("permission.brain_write_erased");
  }
  const erased = erasedAs(error);
  if (erased !== error) {
    return erased;
  }
  return error instanceof Error &&
    error.message.startsWith(refusalPrefix) &&
    error.message !== restoringNow
    ? brainSourceErrors.create("brain.request_invalid")
    : error;
};

/**
 * Where a page ended, as code holds it: the store's cursor as JSON, in
 * base64, which code passes back untouched and the store checks again.
 */
const cursorTextOf = (cursor: object | undefined): string | null =>
  cursor === undefined ? null : btoa(JSON.stringify(cursor));

/** The moments a store's cursor holds, which JSON wrote as text. */
const cursorMoments = ["at", "learned", "learnedAt"] as const;

/**
 * A cursor `cursorTextOf` wrote, read back as `schema` (the store's own,
 * which the store checks again): refused as `brain.request_invalid` when
 * it isn't one.
 */
const cursorOfText = <T>(schema: z.ZodType<T>, text: string): T => {
  let read: unknown;
  try {
    read = JSON.parse(atob(text));
  } catch {
    throw brainSourceErrors.create("brain.request_invalid");
  }
  if (typeof read !== "object" || read === null || Array.isArray(read)) {
    throw brainSourceErrors.create("brain.request_invalid");
  }
  const cursor: Record<string, unknown> = { ...read };
  for (const moment of cursorMoments) {
    const value = cursor[moment];
    if (typeof value === "string") {
      cursor[moment] = new Date(value);
    }
  }
  return checked(schema, cursor);
};

/**
 * An App's users, as the Brain's group (GRA-1883): what App `appId`'s
 * code remembers is read by it (`rememberForAppAs`). Core puts it in a
 * reader only for that App's own code, and only once core admitted the
 * person the call acts for to the App now (brain-app-writes.ts): who is
 * in it is decided as each call reads, never stored, so someone taken
 * off the App reads none of it, history included, from their next call
 * on. Apart from `appGroup` (`app:<id>`), the App's builders' group for
 * its instruction file: neither ever reads the other's.
 */
const appUsersGroup = (appId: AppId): string =>
  `app-users:${checked(appIdSchema, appId)}`;

/**
 * Code's reader at `reach` (`CodeReach`), for the member `personId`, and
 * with `appUsers` that App's users' group too (`appUsersGroup`): given
 * only for that App's own code, by a caller that admitted the person to
 * it now.
 */
const codeReaderOf = async (
  env: ReaderEnv,
  personId: string,
  reach: CodeReach,
  appUsers: AppId | undefined
): Promise<Reader> => {
  // A card or name can rest on a synced file. Exclude the same place
  // groups as SDK recall, before the store finds or matches an entity.
  const reader = await readerOf(env, personId, reach, [], "sdk");
  return appUsers === undefined
    ? reader
    : { ...reader, groups: [...reader.groups, appUsersGroup(appUsers)] };
};

/**
 * Whom code reads entities as, from the shared store alone, never anyone's
 * own: the company alone (`company`), as an App, a workflow and a chat's
 * code anywhere but its person's own chat do; or its person's teams and
 * the company, as no person (`teams`), as a chat's code does in their own
 * chat alone, in Grasp or their direct message on a chat app
 * (agent-brain.ts), the reach its recall reads at there. Set by core,
 * never by the code.
 */
export type CodeReach = Extract<Reach, "teams" | "company">;

/** A memory on a card, its source as core names it. */
export interface CardMemory extends Omit<Memory, "source"> {
  source: SourceVersionRef | null;
}

/** An entity as code reads it. */
export interface CodeEntity {
  id: EntityId;
  kind: EntityKind;
  name: string | null;
}

/**
 * Everything what code is handed rests on (contract `restsOn`,
 * `restsOnMemories`), core's to keep with the run or the chat and never
 * code's to see: each version of a source, and each memory, with what it
 * rests on (`PinnedMemory`), of the shared store; and which of those
 * memories it hands over itself (`handed`), as a card's facts, relations
 * and notes. What a person's erasure takes (her word, her card: GRA-1982)
 * is told by those memories' records, never by the versions, which stay.
 */
export interface CodeRestsOn {
  versions: SourceVersionRef[];
  memories: PinnedMemory[];
  handed: MemoryId[];
}

/**
 * What `answer` of the shared store rests on, as core names it, with the
 * ids of the memories it hands over (`handed`). A version of a kind no
 * producer has fails the read (`sourceRefOf`): what can't be pinned is
 * never handed over.
 */
const codeRestsOnOf = (
  answer: {
    restsOn: readonly { source: SourceId; version: number }[];
    restsOnMemories: readonly ErasedMemory[];
  },
  handed: readonly Memory[] = []
): CodeRestsOn => ({
  versions: answer.restsOn.map(({ source, version }) => ({
    source: sourceRefOf(source),
    version,
  })),
  memories: answer.restsOnMemories.map(({ memory, source, ...basis }) => ({
    store: "shared",
    memory,
    basis: { ...basis, source: source === null ? null : sourceRefOf(source) },
  })),
  handed: handed.map(({ id }) => id),
});

/**
 * A page of an entity's card as code reads it: the shared store's,
 * memories cited as core names sources, with everything what it says
 * rests on (`restsOn`): core's to keep, never code's to see.
 */
export interface CodeCard {
  entity: CodeEntity;
  attributes: {
    attribute: string;
    memories: CardMemory[];
    contested: boolean;
  }[];
  relations: {
    attribute: string | null;
    side: "about" | "object";
    other: CodeEntity;
    memory: CardMemory;
  }[];
  notes: CardMemory[];
  next: string | null;
  restsOn: CodeRestsOn;
}

/** `memory` with its source as core names it. */
const cardMemoryOf = ({ source, ...memory }: Memory): CardMemory => ({
  ...memory,
  source: versionRefOf(source),
});

/**
 * A page of entity `entity`'s card as `reach` may read it (`CodeReach`),
 * and with `appUsers` what that App's code remembered (`codeReaderOf`),
 * for the member `personId`, from the shared store alone, as now or as of
 * `asOf`, after `after` (a page's `next`): null alike when they may see no
 * such entity and when nobody holds one. Refused once `personId` is no
 * longer a member, and as `brain.request_invalid` for a request or cursor
 * that isn't one.
 */
export const codeCardAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  reach: CodeReach,
  request: unknown,
  appUsers?: AppId
): Promise<CodeCard | null> => {
  const { entity, asOf, after } = checked(
    brainCatalog["entities.get"].input,
    request
  );
  const reader = await codeReaderOf(env, personId, reach, appUsers);
  let card: Awaited<ReturnType<Brain["readCard"]>>;
  try {
    card = await brain(env).readCard({
      entity,
      reader,
      ...(asOf === undefined ? {} : { asOf: new Date(asOf) }),
      ...(after === undefined
        ? {}
        : { after: cursorOfText(memoriesCursorSchema, after) }),
    });
  } catch (error) {
    throw refusedAs(error);
  }
  if (card === null) {
    return null;
  }
  return {
    entity: card.entity,
    attributes: card.attributes.map(({ memories, ...attribute }) => ({
      ...attribute,
      memories: memories.map((memory) => cardMemoryOf(memory)),
    })),
    relations: card.relations.map(({ memory, ...relation }) => ({
      ...relation,
      memory: cardMemoryOf(memory),
    })),
    notes: card.notes.map((memory) => cardMemoryOf(memory)),
    next: cursorTextOf(card.next),
    restsOn: codeRestsOnOf(card, [
      ...card.attributes.flatMap(({ memories }) => memories),
      ...card.relations.map(({ memory }) => memory),
      ...card.notes,
    ]),
  };
};

/** A page of entities as code reads it, with everything it rests on (`restsOn`, core's alone). */
interface CodeEntities {
  entities: CodeEntity[];
  next: string | null;
  restsOn: CodeRestsOn;
}

/**
 * A page of the entities `reach` may see (`CodeReach`), and with
 * `appUsers` what that App's code remembered (`codeReaderOf`), that match
 * `request`'s kind, name (whole, folded) or exact identifier, for the
 * member `personId`, from the shared store alone, after `after` (a page's
 * `next`), in the order of the first memory the reader may read that
 * mentions each. Refused once `personId` is no longer a member, and as
 * `brain.request_invalid` for a request or cursor that isn't one.
 */
export const codeEntitiesAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  reach: CodeReach,
  request: unknown,
  appUsers?: AppId
): Promise<CodeEntities> => {
  const { after, ...asked } = checked(
    brainCatalog["entities.find"].input,
    request
  );
  const reader = await codeReaderOf(env, personId, reach, appUsers);
  let page: Awaited<ReturnType<Brain["findEntities"]>>;
  try {
    page = await brain(env).findEntities({
      reader,
      ...asked,
      ...(after === undefined
        ? {}
        : { after: cursorOfText(entitiesCursorSchema, after) }),
    });
  } catch (error) {
    throw refusedAs(error);
  }
  return {
    entities: page.entities,
    next: cursorTextOf(page.next),
    restsOn: codeRestsOnOf(page),
  };
};

/** What code asks of the Brain's entities: `ctx.brain.entities.<name>`. */
export type CodeEntitiesOperation = Extract<BrainRead, `entities.${string}`>;

/**
 * Whether `input` is a request code may make of `operation`, as the
 * functions above take it: for core to refuse it before anything else
 * is looked at, as a recall's (`codeRecallOf`).
 */
export const isCodeEntitiesRequest = (
  operation: CodeEntitiesOperation,
  input: unknown
): boolean =>
  isBrainRead(operation) &&
  operation.startsWith("entities.") &&
  brainCatalog[operation].input.safeParse(input).success;

// What an App's code remembers and forgets (GRA-1883, threat model on the
// issue): in the shared store, in the App's own word (`app:<id>`), read
// by the App's users alone (`appUsersGroup`), through its own code. Who
// may call these, for which App, and whether its code may write at all
// (where the call comes from, the person a user of the App now, its
// tables and everything it reaches) is brain-app-writes.ts's to decide
// first: these only ever write under that App's users' group.

/** Who writes for App `app`'s code, as the Brain names a writer. */
const appWriterOf = (app: AppId): string => `app:${checked(appIdSchema, app)}`;

/** Read once before a page action runs. Never accepted from App code. */
export const appMemoryEpoch = async (
  env: BrainEnv,
  app: AppId
): Promise<number> => await brain(env).writerEpoch(appWriterOf(app));

interface AppMemoryChange {
  app: AppId;
  change: string;
  writerEpoch: number;
}

/**
 * Whether identifier `value` is a credential by its own shape: a known
 * key format (`holdsKnownCredential`), or a link (a URL with a host) that
 * `redact` signs or grants away. Never by a name before it: a `ref`'s
 * system (`session:…`, `token:ETH`) or an id's own words
 * (`checkout_session:cs_test_…`) are ordinary ids. An id shaped like a
 * key (`sk-` and sixteen more letters, digits or dashes) is refused
 * whatever words it spells, and so is a link with a `code`: neither can
 * be told from a credential without a rule of our own.
 */
const credentialShaped = ({ type, value }: Identifier): boolean => {
  // A ref's own system names where the id lives, never a credential.
  const id = type === "ref" ? value.slice(value.indexOf(":") + 1) : value;
  const link = URL.canParse(id) && new URL(id).host !== "";
  return holdsKnownCredential(id) || (link && redact(id) !== id);
};

/**
 * Why code may not remember `request` (a valid `remember`
 * request) as it is, as `details.issues` say it (GRA-2003), each by its
 * path, never its value; none when it may:
 * - each identifier that is a credential by its own shape
 *   (`credentialShaped`): an identifier finds an entity, so it is never
 *   redacted, which would move the memory; refused instead, so a
 *   credential is never kept as one;
 * - each name `redact` changes, on an entity given no `id` and no
 *   identifier: such an entity is found by its names (linking.ts
 *   `linkedByName`), and two names redacted alike (`Token: ETH`, `Token:
 *   BTC`) would be one entity. Refused, so two things are never merged;
 *   given an `id` or an identifier, the name is kept redacted.
 */
export const credentialIssues = (request: unknown): string[] => {
  const parsed = brainCatalog.remember.input.safeParse(request);
  if (!parsed.success) {
    return [];
  }
  const { id, names, identifiers } = parsed.data.about;
  const matchedByName = id === undefined && identifiers.length === 0;
  return [
    ...identifiers.flatMap((identifier, index) =>
      credentialShaped(identifier)
        ? [
            `about.identifiers.${index}: looks like a password, key, token or signed link, which the Brain never keeps as an identifier. Leave it out, or identify the entity another way.`,
          ]
        : []
    ),
    ...(matchedByName
      ? names.flatMap((name, index) =>
          redact(name) === name
            ? []
            : [
                `about.names.${index}: holds what looks like a password, key or token, and an entity with no id or identifier is found by its names. Leave it out of the name, or give the entity its id or an identifier.`,
              ]
        )
      : []),
  ];
};

/** What App code writes to the Brain: `ctx.brain.<operation>`. */
export type CodeWriteOperation = BrainWrite;

/**
 * Whether `input` is a write App code may ask for as `operation`: for
 * core to refuse it before anything else is looked at, as a recall's.
 */
export const isCodeWriteRequest = (
  operation: CodeWriteOperation,
  input: unknown
): boolean =>
  isBrainWrite(operation) &&
  brainCatalog[operation].input.safeParse(input).success;

/**
 * Remembers a fact App `app`'s code says, in the App's word, its
 * credentials redacted (`redact`, each text whole), for the
 * member `personId` (admitted to the App by the caller), in the shared
 * store, read by the App's users alone: about an entity the App's code
 * may see (by id), or one an exact identifier finds there, or a new one;
 * never a preference or an instruction. Its new word on the same entity
 * and one-value attribute ends its earlier one, which stays as history.
 * `change` names this one write, from the call's own key: the same change
 * again answers what it wrote, with the time the store learned it, the
 * same on every repeat. Refused once `personId` is no longer a member,
 * and as `brain.request_invalid` for what the Brain's rules refuse (an id
 * the App's code may not see among them, as one nobody holds).
 */
export const rememberForAppAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  { app, change, writerEpoch }: AppMemoryChange,
  request: unknown
): Promise<{ memory: MemoryId; entity: EntityId; learnedAt: Date }> => {
  const { about, statement, value, attribute } = checked(
    brainCatalog.remember.input,
    request
  );
  const issues = credentialIssues(request);
  if (issues.length > 0) {
    throw brainSourceErrors.create("brain.request_invalid", { issues });
  }
  const writer = appWriterOf(app);
  const reader = await codeReaderOf(env, personId, "company", app);
  let added: Awaited<ReturnType<Brain["addMemories"]>>;
  try {
    added = await brain(env).addMemories({
      change: checked(changeSchema, change),
      writerEpoch,
      access: { kind: "audience", group: appUsersGroup(app) },
      // An entity's id is taken only as the App's code may see it.
      reader,
      // Credentials redacted from what is kept and recalled, each text
      // whole (GRA-2003): code may copy an outside system's answer. The
      // same request redacts the same, so a repeat of `change` compares
      // as what was kept.
      entities: [
        {
          key: "about",
          ...about,
          names: about.names.map((name) => redact(name)),
        },
      ],
      memories: [
        {
          about: "about",
          ...(attribute === undefined ? {} : { attribute }),
          ...(value === undefined ? {} : { value: redact(value) }),
          type: "fact",
          statement: redact(statement),
          speaker: { kind: "agent", agent: writer },
          basis: { kind: "writer", writer },
        },
      ],
    });
  } catch (error) {
    throw refusedAs(error);
  }
  const [saved] = added.memories;
  const entity = added.entities.about;
  // When the store learned it, read back as the App's code reads it.
  const kept =
    saved === undefined || entity === undefined
      ? undefined
      : await keptMemory(brain(env), reader, entity, saved);
  if (saved === undefined || entity === undefined || kept === undefined) {
    throw new Error("The Brain kept no memory");
  }
  return { memory: saved, entity, learnedAt: kept.learnedAt };
};

/**
 * Retires one of App `app`'s own memories (`{ memory }`), as its code
 * reads, for the member `personId` (admitted to the App by the caller),
 * under `change`, this one call's: when the store retired it and the
 * change that did (`change`, the stored one: this call's when it was this
 * call, another's for one retired before), the same on every repeat;
 * null alike for none, another writer's (a person's, a source's, another
 * App's), one its code may not read and an expired one. Refused once
 * `personId` is no longer a member.
 */
export const forgetForAppAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  { app, change, writerEpoch }: AppMemoryChange,
  request: unknown
): Promise<RetiredMemory | null> => {
  const { memory } = checked(brainCatalog.forget.input, request);
  const reader = await codeReaderOf(env, personId, "company", app);
  try {
    return await brain(env).retireMemory({
      memory,
      reader,
      writer: appWriterOf(app),
      writerEpoch,
      change: checked(changeSchema, change),
    });
  } catch (error) {
    throw refusedAs(error);
  }
};

// Events (GRA-1763): what happened in people's work, kept by the Brain to
// find routines in, never read back by anyone (@grasp-os/brain-next's
// events.ts). A producer names the person who did a step; core turns them
// into their teams here, from its own records read now, and hands the
// Brain only those teams' groups, never the person. The ways an event
// could still point at one person, and how each is closed:
//
// - A small team's events are its few people's trail: an event is kept
//   only for a team of at least `minTeamShown` current members now, the
//   floor every figure about people holds to. A smaller team, no team, or
//   someone no longer a member, gives none, so a person's erasure has
//   nothing of theirs to find.
// - A row joined back to the audit log, or an item to its system: the
//   event's key is a MAC of the producer's key (for a call, its audit
//   event's id) and the team, and the item a MAC of its ID, each under a
//   key of core's own (`derivedHmacKey`), so whoever holds the Brain's
//   rows alone can't compute either.
// - A call pinned by its time: the Brain keeps each to the hour.
// - Figures from five events of one person, and events outliving their
//   person: each event carries who took it as a MAC of the person and the
//   team under a third key (`eventWhoPurpose`), so figures can count
//   distinct people, no tag can be computed or matched to a person
//   without core's key (one person's tags in two teams differ, though one
//   call's events in each of their teams co-occur), and a person's
//   erasure finds and deletes their events in every team
//   (`erasePersonShared`). A member removed but not erased keeps theirs, as
//   history.
// - A drain that read a person's teams before their erasure writing after
//   it: the erasure closes their tags in the Brain, which then refuses an
//   event under one.
// - A rotated auth secret, after which no erasure could compute the old
//   tags: each call names its key (`eventKeyIdLabel`), and the Brain drops
//   every event and closed tag made under another.
//
// The Brain deletes every event past its time on core's clock
// (`expireEvents`).

/** What the key of each event's MAC is derived for (`derivedHmacKey`). */
const eventKeyPurpose = "grasp-os/brain-event-key/v1";

/** What the key of each event item's MAC is derived for (`derivedHmacKey`). */
const eventItemPurpose = "grasp-os/brain-event-item/v1";

/** What the key of each event's tag of who took it is derived for (`derivedHmacKey`). */
const eventWhoPurpose = "grasp-os/brain-event-who/v1";

const observedStepSchema = z.strictObject({
  /** The producer's key for the step, the same on every retry. */
  key: changeSchema,
  personId: idSchema,
  /** What kind of step: a connection's action, as connect bounds it. */
  step: permissionActionSchema,
  /** The system it was in: its connector, as connect's catalog names it. */
  system: wellFormedString().min(1).max(identifierMaxLength),
  /** Whether it changed something in that system. */
  writes: z.boolean(),
  item: wellFormedString().min(1).nullable(),
  at: z.date(),
});

/**
 * One step a person took, as a producer hands it to `recordEvents`: its
 * key, the same on every retry; who took it, turned into their teams and
 * never kept; what kind of step (a connection's action); the ID of the
 * item it was on as its system names it, or null; and when, which the
 * Brain keeps to the hour.
 */
export type ObservedStep = z.infer<typeof observedStepSchema>;

/** `text`'s HMAC-SHA256 under `key`, in hex. */
const macOf = async (key: CryptoKey, text: string): Promise<string> =>
  toHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text))
    )
  );

/**
 * What names the keys events are made under, for the Brain (`keyId`): a
 * MAC of this under the `who` key, which identifies the key without
 * revealing it. The three event keys derive from the same secret, so one
 * id stands for all three; when it changes, the Brain drops what was made
 * under the old ones (its events.ts `underKey`).
 */
const eventKeyIdLabel = "grasp-os/brain-event-key-id";

/** `personId`'s tag in team `team` (a group, `teamGroup`), under `whoKey`. */
const whoOf = async (
  whoKey: CryptoKey,
  personId: string,
  team: string
): Promise<string> => await macOf(whoKey, JSON.stringify([personId, team]));

/**
 * Keeps `steps` as the Brain's events, one per team each person is in
 * now that has at least `minTeamShown` current members: safe to repeat,
 * as each is kept once by its key and team. Server-side, for producers
 * alone: nothing answers them back.
 */
export const recordEvents = async (
  env: BrainEnv & ReaderEnv & Pick<Env, "BETTER_AUTH_SECRET">,
  steps: readonly ObservedStep[]
): Promise<void> => {
  const observed = checked(z.array(observedStepSchema), steps);
  const db = drizzle(env.DB);
  const teamsOf = new Map<string, string[]>();
  for (const personId of new Set(observed.map((step) => step.personId))) {
    // oxlint-disable-next-line no-await-in-loop -- one person at a time
    const [membership, memberTeams] = await db.batch(
      memberReads(env, db, personId)
    );
    const member = memberFrom(personId, membership, memberTeams);
    teamsOf.set(personId, member?.teams.map(({ id }) => id) ?? []);
  }
  const large = await teamsOfAtLeast(
    env.DB,
    [...new Set([...teamsOf.values()].flat())],
    minTeamShown
  );
  const [keyKey, itemKey, whoKey] = await Promise.all([
    derivedHmacKey(env, eventKeyPurpose, ["sign"]),
    derivedHmacKey(env, eventItemPurpose, ["sign"]),
    derivedHmacKey(env, eventWhoPurpose, ["sign"]),
  ]);
  const events: NewEvent[] = [];
  for (const { key, personId, step, system, writes, item, at } of observed) {
    // oxlint-disable-next-line no-await-in-loop -- one MAC at a time
    const marked = item === null ? null : await macOf(itemKey, item);
    for (const teamId of teamsOf.get(personId) ?? []) {
      if (large.has(teamId)) {
        const team = teamGroup(teamId);
        events.push({
          // oxlint-disable-next-line no-await-in-loop -- one MAC at a time
          key: await macOf(keyKey, JSON.stringify([key, team])),
          team,
          step,
          system,
          writes,
          item: marked,
          // oxlint-disable-next-line no-await-in-loop -- one MAC at a time
          who: await whoOf(whoKey, personId, team),
          at: at.toISOString(),
        });
      }
    }
  }
  for (let start = 0; start < events.length; start += eventsPerAddMax) {
    // oxlint-disable-next-line no-await-in-loop -- one page at a time
    await brain(env).addEvents({
      // oxlint-disable-next-line no-await-in-loop -- one page at a time
      keyId: await macOf(whoKey, eventKeyIdLabel),
      events: events.slice(start, start + eventsPerAddMax),
    });
  }
};

/**
 * `personId`'s events for their erasure: their tag in each of the
 * organization's teams, as core keeps them now (they may have left one),
 * under core's key now; none in an organization with no team. A team
 * deleted since is no longer known: its events of theirs go only with
 * their time (`eventsKeptMs`).
 */
const eventsOfPerson = async (
  env: Env,
  personId: string
): Promise<PersonEvents | undefined> => {
  const teamRows = await teamsWithMembers(env);
  if (teamRows.length === 0) {
    return undefined;
  }
  const whoKey = await derivedHmacKey(env, eventWhoPurpose, ["sign"]);
  const who = await Promise.all(
    teamRows.map(async ({ id }) => await whoOf(whoKey, personId, teamGroup(id)))
  );
  return { keyId: await macOf(whoKey, eventKeyIdLabel), who };
};

/**
 * Erases from the shared store, for an admin's erasure of the member
 * `personId`, what the Brain derived about them and what is in their own
 * word, and keeps the company's documents, even where their text names
 * them (decided 16 November, GRA-1747: how the plan's "removes their
 * personal content everywhere" reads for what others may read). Which
 * entity is theirs is decided on `email` alone, the address their
 * sign-in verified, never on a name (the Brain's people.ts). With it, the
 * events of the steps they took (GRA-1763), by their tag in each team
 * (`eventsOfPerson`). Hidden from every read once it returns, and in the
 * Brain's ledger, so a restore of its storage can't bring any of it back;
 * deleted by the Brain's tick. Safe to repeat: the same person is the
 * same erasure, its email and events the first call's. One that throws
 * must be repeated.
 */
export const erasePersonShared = async (
  env: Env,
  erased: { personId: string; email: string | null }
): Promise<void> => {
  const { personId, email } = checked(sharedPersonErasureSchema, erased);
  const events = await eventsOfPerson(env, personId);
  await brain(env).erasePersonShared({
    person: personId,
    identifiers: email === null ? [] : [{ type: "email", value: email }],
    reason: "person_erased",
    ...(events === undefined ? {} : { events }),
  });
};

/** Deletes every event the Brain keeps past its time: core's clock runs it. */
export const expireEvents = async (env: BrainEnv): Promise<void> => {
  await brain(env).expireEvents();
};

/**
 * The routines seen in the teams' activity now (GRA-1764), each team by
 * its id: every move in one made by at least `minTeamShown` distinct
 * people of that team, as the Brain holds it in its read (@grasp-os/
 * brain-next's routines-observed.ts). Worked out at each call, never
 * kept. For admins' opportunities (opportunities.ts).
 */
export const observedRoutinesOf = async (
  env: BrainEnv
): Promise<SeenInTeam[]> => {
  const routines = await brain(env).observedRoutines();
  return routines.flatMap((routine) =>
    routine.team.startsWith(teamPrefix)
      ? [{ ...routine, team: routine.team.slice(teamPrefix.length) }]
      : []
  );
};

/** A routine seen in a team's activity (`observedRoutinesOf`): the team by its id. */
export type SeenInTeam = ObservedRoutine;
