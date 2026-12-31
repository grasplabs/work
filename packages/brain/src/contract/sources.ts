import {
  wellFormedString,
  sourceIdMaxLength,
} from "@grasp-os/shared/brain-contract";
import {
  isOverInstructionsLimit,
  instructionsMaxLength,
} from "@grasp-os/shared/instruction-files";
import { syncAboutSchema } from "@grasp-os/shared/sync";
import type { SyncAbout } from "@grasp-os/shared/sync";
import { syncItemLimits } from "@grasp-os/shared/sync-limits";
import { z } from "zod";

import { foldForSearch } from "../words.ts";
import {
  principalSchema,
  workPriorities,
  readerGroupsMax,
  readableCheckMax,
  refusalPrefix,
} from "./common.ts";

// The Brain's one way in. Its host (core) adds sources and recalls them
// through `Brain`, and nothing else reaches the store: its data lives in
// the store's own Durable Object, which only its own code can read.
//
// The Brain knows no people, teams or Apps. A source says who may read it
// as principals, opaque IDs the host names: a person, or a group. A
// recall names its reader the same way: the person, and every group the
// host counts them in now. The host decides both, from its own records,
// never from what a caller claims: so a group's membership is the host's,
// read at each recall, and a change in it rewrites nothing here.

/** Most bytes of a source's text (UTF-8), as given and as indexed. */
export const sourceTextMaxBytes = 1_000_000;

/** What a store has of a key (`Brain.keyState`). */
export type KeyState = "free" | "held" | "erased";

/**
 * What an add says that an erasure closed: to an erased source, whose key
 * is closed for good (erasure.ts). Said only to the producer that adds it,
 * which never retries it: the message alone, so a producer tells it from
 * any other failure by comparing it whole.
 */
export const erasedSource = "The Brain refused it: what this adds was erased";

/**
 * What an add to a removed source says (`Brain.removeSources`): it is out
 * of use for good, its key closed while its history is kept, and the add
 * is never tried again. Said only to the producer that adds it, which
 * compares it whole.
 */
export const removedSource = "The Brain refused it: what this adds was removed";

/**
 * What an add says whose change was added before with other text, readers
 * or upload consent. The original version stays. Only the producer sees
 * this message and compares it whole.
 */
export const changeTaken =
  "The Brain refused it: this change was added before with other text, readers or upload consent";

/**
 * What `addMemories` answers a change added before with other memories:
 * the message alone, so a caller tells it from any other failure by
 * comparing it whole (a host that lets a person retry by a change key
 * answers it as theirs to start again).
 */
export const changeReused =
  "The Brain refused it: this change was added before with other memories";

/**
 * What a person's own store erased whole answers an add, or any call that
 * would write: they were erased, for good, so the add is refused as
 * `erasedSource` is, and never tried again.
 */
export const storeErased = "The Brain refused it: this store was erased";

/**
 * What the shared store answers an add only one person may read (`owner`
 * access): a source, an instruction file or memories. That is kept only
 * in that person's own store (`personalBrainOf`), so the shared store
 * refuses it whoever calls, before it reads or writes anything. The
 * message alone, naming no one, so a host tells it from any other failure
 * by comparing it whole: for a host that routes by readers, it is a bug.
 */
export const onlyInOwnStore =
  "The Brain refused it: what only one person may read is kept in that person's own store";

/**
 * What an add with an expected current version (`NewInstructions.after`)
 * says when the source's current version is another by the time it would
 * write: nothing is written. The caller reads the source again and decides;
 * the message alone, compared whole, tells it from any other failure.
 */
export const staleVersion =
  "The Brain refused it: the current version is not the one expected";

/** A write from a call that began before the writer's last erasure. */
export const staleWriter =
  "The Brain refused it: this writer was erased during the call";

/** Most sources one read of current versions names. */
export const currentReadMax = 10;

const encoder = new TextEncoder();

/** `text`'s length in UTF-8 bytes. */
const byteLengthOf = (text: string): number => encoder.encode(text).byteLength;

/**
 * A source's identity, as the host names it (this upload, this chat): the
 * same for every version of it, so a new version of the same thing is
 * added under the same identity. The host keeps one producer's sources
 * apart from another's in how it names them.
 */
export const sourceIdSchema = wellFormedString().min(1).max(sourceIdMaxLength);
export type SourceId = z.infer<typeof sourceIdSchema>;

/**
 * The key of one change to a source, from its producer: an upstream
 * revision, a message id, or an id minted before the first try. Unique per
 * source: every retry of that change carries it.
 */
export const changeKeySchema = wellFormedString().min(1).max(sourceIdMaxLength);

/** A version of a source: 1 for its first, counting up. */
export const versionSchema = z.int().positive();

/**
 * Who may read a source: one person (`owner`: theirs alone, admins
 * included), a named group (`audience`), anyone in any of several groups
 * (`readers`: a list the host copied from where the source lives, each
 * once), or nobody, when who may read it isn't known (`none`). Readers of
 * one group are that group's audience: the same set, read back as
 * `audience`.
 */
export const accessSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("owner"), person: principalSchema }),
  z.strictObject({ kind: z.literal("audience"), group: principalSchema }),
  z.strictObject({
    kind: z.literal("readers"),
    groups: z
      .array(principalSchema)
      .min(1)
      .refine((groups) => new Set(groups).size === groups.length, {
        message: "Names a group twice",
      }),
  }),
  z.strictObject({ kind: z.literal("none") }),
]);
export type Access = z.infer<typeof accessSchema>;

/**
 * Whose word a memory is: an internal person's (`person`, as the host
 * names them: the one who said it, or who confirmed it), an outside
 * party's (a customer's mail, a supplier's document), an agent's (`agent`,
 * as the host names it) or the system's.
 */
export const speakerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("internal"), person: principalSchema }),
  z.strictObject({ kind: z.literal("outside") }),
  z.strictObject({ kind: z.literal("agent"), agent: principalSchema }),
  z.strictObject({ kind: z.literal("system") }),
]);
export type Speaker = z.infer<typeof speakerSchema>;

/** Whether `timeZone` is a time zone the runtime knows (IANA, as `Intl` takes it). */
const isTimeZone = (timeZone: string): boolean => {
  try {
    // Throws a RangeError for a zone it doesn't know.
    return (
      new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone !==
      ""
    );
  } catch {
    return false;
  }
};

/**
 * Memories to draw from a version as it is added (extraction.ts): whose
 * words its text is (`speaker`, a `Speaker`: the host's to say, never a
 * model's), when they were said (`saidAt`), in which time zone their
 * relative dates count ("next Friday"), and which class of work the
 * drawing takes (`workPriorities`). A version added without it is kept
 * and found, and no memory is drawn from it. The text is one message's
 * own words: a thread is one version per message, its quoted or
 * forwarded history stripped by the host (core's `said`).
 */
export const extractSchema = z.strictObject({
  speaker: speakerSchema,
  // From 1970 on: the queue keeps it as milliseconds since then.
  // Null for an undated document. Its upload time says nothing about authorship.
  saidAt: z.date().min(new Date(0)).nullable(),
  timeZone: z.string().min(1).max(64).refine(isTimeZone, {
    message: "Is no time zone",
  }),
  priority: z.enum(workPriorities),
});
export type Extract = z.infer<typeof extractSchema>;

/**
 * Whether `text` is within a source's bound (`sourceTextMaxBytes`), as
 * given and as the word index takes it: folding can grow a text many
 * times (a compatibility form such as "ﷺ" is 3 bytes, and 33 folded), so
 * the bound holds for both. The one rule of it, which an add checks and a
 * host fits a text to before it adds.
 */
export const fitsSourceText = (text: string): boolean =>
  byteLengthOf(text) <= sourceTextMaxBytes &&
  byteLengthOf(foldForSearch(text)) <= sourceTextMaxBytes;

/** Something other than whitespace. */
const notBlank = /\S/u;

/**
 * Whether `text` is one a source can be: well-formed, and something other
 * than whitespace, which has no passage to keep or find. With
 * `fitsSourceText`, the store's whole rule for a source's text, which an
 * add checks and a host checks before it adds, so what fails it is
 * refused as what it is, never tried again.
 */
export const isSourceText = (text: unknown): text is string =>
  wellFormedString().safeParse(text).success && notBlank.test(String(text));

/** A producer's title for passage context, such as a mail subject or file name. */
export const sourceTitleSchema = wellFormedString()
  .trim()
  .max(syncItemLimits.titleLength)
  .optional();

/** Newest supporting approval, precise only to the ISO week. */
export const evidenceWeekSchema = z
  .string()
  .regex(/^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/u);

/**
 * A version of a source to add: which source, the change it is, its text,
 * who may read this version; in a person's own store alone, the group it
 * is erased with (`Brain.eraseSource` of the group's key): a key its own
 * key starts with, then "/", a source keeping the group of its first
 * version; and, to draw memories from it, whose words it is (`extract`).
 */
export const newSourceSchema = z.strictObject({
  evidenceWeek: evidenceWeekSchema.nullish(),
  source: sourceIdSchema,
  change: changeKeySchema,
  group: sourceIdSchema.optional(),
  title: sourceTitleSchema,
  /** Private facts of a synced message or event, refreshed even for unchanged text. */
  about: syncAboutSchema.optional(),
  text: wellFormedString()
    .refine((text) => isSourceText(text), {
      message: "Holds no text",
      abort: true,
    })
    .refine((text) => byteLengthOf(text) <= sourceTextMaxBytes, {
      message: `At most ${sourceTextMaxBytes} bytes`,
      abort: true,
    })
    .refine((text) => fitsSourceText(text), {
      message: `At most ${sourceTextMaxBytes} bytes as indexed`,
    }),
  access: accessSchema,
  extract: extractSchema.optional(),
  /**
   * Whether the source is a thread: one version per message, each holding
   * that message's own words alone (`extract`). Said with its first
   * version and kept for good, as its group: an add saying otherwise is
   * refused. A later version of a thread never puts out or ends what an
   * earlier one said (memories.ts); a document's current version puts out
   * a memory of an earlier one whose quote it no longer holds (quotes.ts).
   */
  thread: z.boolean().optional(),
  /**
   * When the producer read this text from where it lives, in milliseconds
   * since the epoch, if it read it: an add of a text read before the
   * source's current version was read writes nothing (`AddedVersion`'s
   * `newer`), so a late add of an older read never replaces a newer one,
   * whatever order the adds arrive in. A `newer` answer records nothing,
   * not even its change, so a retry of that change is judged afresh.
   */
  readAt: z.int().nonnegative().optional(),
});
export type NewSource = z.infer<typeof newSourceSchema>;

/**
 * A change of who may read a source: the change `change` of `source` as a
 * new version with the text and title of its current one and these readers
 * (`access`). `readAt` as an add's: when the producer read who may read
 * it, so a late change of an older read never replaces a newer one.
 * `extract` as an add's: how memories are drawn from the source, for the
 * new version when it needs drawing (`Brain.changeReaders`).
 */
export const readersChangeSchema = z.strictObject({
  source: sourceIdSchema,
  change: changeKeySchema,
  access: accessSchema,
  readAt: z.int().nonnegative().optional(),
  extract: extractSchema.optional(),
  narrowOnly: z.literal(true).optional(),
});
export type ReadersChange = z.infer<typeof readersChangeSchema>;

/**
 * An instruction file's text: at most `instructionsMaxLength` UTF-16
 * units (`.length`), the one rule for it, which the host checks with
 * too. It may be empty: an emptied file is a version of its own, and
 * its host loads nothing for it.
 */
export const instructionsTextSchema = wellFormedString()
  // Not zod's `max`, which counts code points.
  .refine((text) => !isOverInstructionsLimit(text), {
    message: `At most ${instructionsMaxLength} UTF-16 units`,
  });

/**
 * A version of an instruction file to add: a source whose text is
 * `instructionsTextSchema`'s. It is kept whole and versioned like any
 * source, but never cut into chunks or indexed, so recall never finds it:
 * it is read whole (`readCurrent`).
 */
// Neither a group nor when it was read: an instruction file is written by
// a person over the version they saw (`after`), never a read that a later
// one may hold off.
export const newInstructionsSchema = newSourceSchema
  .omit({
    about: true,
    evidenceWeek: true,
    extract: true,
    group: true,
    readAt: true,
    thread: true,
    title: true,
  })
  .extend({
    text: instructionsTextSchema,
    /**
     * The current version the caller saw, null for none yet: the add writes
     * only while it still is, checked in the transaction that writes, and
     * is refused with `staleVersion` otherwise. Given, the add always makes
     * a new version, even of the current text and readers, so every add
     * that lands moves the version. A change the store already has answers
     * with the version it made first, so a retry still adds nothing twice;
     * sent over a version at or past that one, it is no retry, and is
     * refused with `staleVersion`.
     * Left out, an add writes whatever is current, and current text and
     * readers make no new version.
     */
    after: versionSchema.nullable().optional(),
  });
export type NewInstructions = z.infer<typeof newInstructionsSchema>;

/**
 * Who reads, as the host resolves them now: the person, and each group the
 * host counts them in. No person (`null`) reads as the groups alone, so
 * no `owner` source matches: what the host's code recalls for someone
 * never holds what only they may read.
 */
export const readerSchema = z.strictObject({
  person: principalSchema.nullable(),
  groups: z.array(principalSchema).max(readerGroupsMax),
});
export type Reader = z.infer<typeof readerSchema>;

/**
 * A reader who acts as their person, as a change made in their name (a
 * memory they confirm) needs: never one with no person.
 */
export const personReaderSchema = readerSchema.extend({
  person: principalSchema,
});
export type PersonReader = z.infer<typeof personReaderSchema>;

/** Most key prefixes one listing of sources, or a recall's `checked`, names. */
export const listPrefixesMax = 16;

/** A version of a source, as an add records it. */
export interface SourceVersionRef {
  source: SourceId;
  version: number;
}

/**
 * What an instruction file's add answers: the version it made or already
 * is, and when that version was added, the same on every repeat of its
 * change.
 */
export interface AddedInstructions extends SourceVersionRef {
  addedAt: Date;
}

/**
 * What an add answers: the version it made or already is, or, `newer`, the
 * source's current version, read later than the add's text (`readAt`):
 * then the add wrote nothing.
 */
export interface AddedVersion extends SourceVersionRef {
  newer?: true;
}

/** A version to read whole, and who reads it. */
export const versionRequestSchema = z.strictObject({
  source: sourceIdSchema,
  version: versionSchema,
  reader: readerSchema,
  /** Require the current version and its personal sync facts together. */
  withAbout: z.literal(true).optional(),
});
export type VersionRequest = z.infer<typeof versionRequestSchema>;

/** A change of a source to look up, and who asks. */
export const changeRequestSchema = z.strictObject({
  source: sourceIdSchema,
  change: changeKeySchema,
  reader: readerSchema,
});
export type ChangeRequest = z.infer<typeof changeRequestSchema>;

/** Only the owner may bookmark a full, indexed change. The host resolves
 * its expected file. Without one only an existing mark can be read or removed. */
export const bookmarkRequestSchema = z.strictObject({
  person: principalSchema,
  source: sourceIdSchema,
  change: changeKeySchema,
  file: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .nullable(),
  saved: z.boolean().optional(),
});
export type BookmarkRequest = z.infer<typeof bookmarkRequestSchema>;
export interface SourceBookmark {
  version: number;
  saved: boolean;
}

/** Sources whose current versions to read whole, and who reads them. */
export const currentRequestSchema = z.strictObject({
  sources: z.array(sourceIdSchema).max(currentReadMax),
  reader: readerSchema,
});
export type CurrentRequest = z.infer<typeof currentRequestSchema>;

/** The same check without file reads, at the bound for version checks. */
export const currentRefsRequestSchema = currentRequestSchema.extend({
  sources: z.array(sourceIdSchema).max(readableCheckMax),
});

/** Most sources, or versions of one, a listing answers at a time. */
export const listPageMax = 50;

/** Most characters of a listed source's opening (`ListedSource`). */
export const openingMaxLength = 200;

/**
 * Sources to list, and who reads them: those whose key starts with one of
 * `prefixes` (the host names its producers so), at most `limit` (at most
 * `listPageMax`, and that when left out), after `after`: the last item of
 * the page before, by its current version's time and its key.
 */
export const sourceListRequestSchema = z.strictObject({
  reader: readerSchema,
  savedOnly: z.literal(true).optional(),
  prefixes: z
    .array(wellFormedString().min(1).max(sourceIdMaxLength))
    .min(1)
    .max(listPrefixesMax),
  after: z
    .strictObject({ addedAt: z.date(), source: sourceIdSchema })
    .optional(),
  limit: z.int().min(1).max(listPageMax).optional(),
});
export type SourceListRequest = z.infer<typeof sourceListRequestSchema>;

/**
 * A source, as a listing names it: its current version and when that was
 * added; the opening of its text (of its first passage, at most
 * `openingMaxLength` characters), for a title; whether it is the
 * reader's alone (listed by their own store: the shared store keeps
 * nothing one person alone may read); and how many of its versions the
 * reader may read.
 */
export interface ListedSource {
  source: SourceId;
  version: number;
  addedAt: Date;
  opening: string;
  personal: boolean;
  versions: number;
  /**
   * When its current version was last read where it lives: the latest of
   * its producer's read times (`NewSource.readAt`), for a source whose
   * producer said.
   */
  readAt?: Date;
}

/** A page of sources, and whether more follow it. */
export interface SourceList {
  sources: ListedSource[];
  more: boolean;
}

/** One current source per group, newest first. The representative's file and opening identify the request. */
export interface RepeatedSource {
  file: string;
  source: string;
  opening: string;
  groups: number;
}

export const repeatedSourcesSchema = z.strictObject({
  /** A producer's stand-in for missing text, excluded from all matches. */
  placeholder: wellFormedString().max(openingMaxLength).optional(),
  reader: personReaderSchema,
  prefix: sourceIdSchema,
});
export type RepeatedSourcesRequest = z.infer<typeof repeatedSourcesSchema>;

/**
 * Sources to list by what their current version is about (a person's own
 * mail or calendar sync's facts, `NewSource.about`), and who reads them:
 * those of `kind` whose key starts with one of `prefixes` and whose time
 * (a message's, an event's start) is at or after `from` and before
 * `until`, latest first or (`order` `earliest`) earliest first, at most
 * `limit` (at most `listPageMax`, and that when left out), after `after`:
 * the last item of the page before, by its time and its key. With `who`, an
 * address in lower case, only mails from it or to it.
 */
export const aboutListRequestSchema = z.strictObject({
  reader: readerSchema,
  kind: z.enum(["mail", "event"]),
  prefixes: z
    .array(wellFormedString().min(1).max(sourceIdMaxLength))
    .min(1)
    .max(listPrefixesMax),
  from: z.date(),
  until: z.date(),
  after: z.strictObject({ at: z.date(), source: sourceIdSchema }).optional(),
  order: z.enum(["latest", "earliest"]).optional(),
  who: wellFormedString().min(1).max(syncItemLimits.idLength).optional(),
  limit: z.int().min(1).max(listPageMax).optional(),
});
export type AboutListRequest = z.infer<typeof aboutListRequestSchema>;

/** A source, as a listing by what it is about names it. */
export interface ListedAbout {
  source: SourceId;
  /** Its current version, the one the facts were read with. */
  version: number;
  /** The facts, as its sync gave them with that version's text. */
  about: SyncAbout;
}

/** A page of sources by what they are about, and whether more follow it. */
export interface AboutList {
  sources: ListedAbout[];
  more: boolean;
}

/**
 * Versions of a source to list, and who reads them: at most `limit` (at
 * most `listPageMax`, and that when left out), those numbered below
 * `before` when given.
 */
export const versionListRequestSchema = z.strictObject({
  source: sourceIdSchema,
  reader: readerSchema,
  before: versionSchema.optional(),
  limit: z.int().min(1).max(listPageMax).optional(),
});
export type VersionListRequest = z.infer<typeof versionListRequestSchema>;

/** A version of a source, as a listing names it. */
export interface ListedVersion {
  version: number;
  addedAt: Date;
}

/** A page of a source's versions, and whether more follow it. */
export interface VersionList {
  versions: ListedVersion[];
  more: boolean;
}

/** Versions to check a reader may still read, and who reads them. */
export const readableRequestSchema = z.strictObject({
  withEpoch: z.literal(true).optional(),
  versions: z
    .array(z.strictObject({ source: sourceIdSchema, version: versionSchema }))
    .max(readableCheckMax),
  reader: readerSchema,
});
export type ReadableRequest = z.infer<typeof readableRequestSchema>;

/** A version of a source, whole: its original text, and when it was added. */
export interface SourceVersion extends SourceVersionRef {
  evidenceWeek?: string;
  text: string;
  addedAt: Date;
  /** Only on a current version explicitly read with `withAbout`. */
  about?: SyncAbout;
}

/**
 * A partial restore may lack evidence that changes who a name refers
 * to. Ask for the read or write again after the restore finishes.
 */
export const restoringNow = `${refusalPrefix} it is restoring an export, so it adds nothing, nor reads an entity's links, until that is done: ask again shortly`;

/**
 * What every call but the overview answers from a store that failed its
 * check as it opened (open-check.ts): it holds a version of a source with
 * no subject, which an erasure, finding sources by their subject, would
 * pass over. A fault of its storage, never a refusal of what was asked,
 * and no later call mends it: the host must repair the storage. Exact, so a
 * host tells it from every other failure.
 */
export const storeUnsupported =
  "The Brain can't use this store: it holds a source with no recorded subject, which erasures can't reach, so it answers nothing and changes nothing until its storage is repaired";

/**
 * The keys of what is kept whole, never indexed for recall: instruction files
 * (`instructions:`) and skills (`skill:`), both added
 * with `addInstructions`. `addInstructions` takes only such keys and
 * `addSource` none, so their bodies never enter recall. Skill metadata has a separate index.
 */
export const wholeKeyPrefixes = ["instructions:", "skill:"] as const;

/** Whether `source` is a key of what is kept whole (`wholeKeyPrefixes`). */
export const isWholeKey = (source: string): boolean =>
  wholeKeyPrefixes.some((prefix) => source.startsWith(prefix));

/**
 * The deployment an export is of, as the host names it: its manifest says
 * so, and a restore refuses another deployment's export.
 */
export const deploymentSchema = wellFormedString().min(1).max(256);

/** An export, by its id: random, made by the store. */
export const exportIdSchema = z.uuid();

/** An export to ask about. */
export const exportRequestSchema = z.strictObject({
  id: exportIdSchema,
});
export type ExportRequest = z.infer<typeof exportRequestSchema>;

/**
 * The name of part `index`'s file of an export (`jsonl`), or of what it
 * holds (`holds.json`): its number in four digits at least, more past
 * 9,999. The one rule of a part's name, for its writer and every reader
 * (`exportPartOf`): nothing sorts parts by their names.
 */
export const exportPartNameOf = (
  index: number,
  kind: "jsonl" | "holds.json"
): string => `part-${String(index).padStart(4, "0")}.${kind}`;

const exportPartPattern =
  /^part-(?<index>\d{4,})\.(?<kind>jsonl|holds\.json)$/u;

/**
 * The part a file's name says, and whether it is what the part holds:
 * only for a name in the writer's own form (`exportPartNameOf`), so no two
 * names are one part.
 */
export const exportPartOf = (
  name: string
): { index: number; holds: boolean } | undefined => {
  const groups = exportPartPattern.exec(name)?.groups;
  const kind = groups?.kind === "holds.json" ? "holds.json" : "jsonl";
  const index = Number(groups?.index);
  return groups !== undefined &&
    Number.isSafeInteger(index) &&
    exportPartNameOf(index, kind) === name
    ? { index, holds: kind === "holds.json" }
    : undefined;
};

/** An export's file a download asks for: its manifest, or one of its parts. */
export const exportFileNameSchema = z
  .string()
  .max(64)
  .refine(
    (name) => name === "manifest.json" || exportPartOf(name)?.holds === false,
    { message: "Not a file of an export" }
  );

/** A file of an export to read. */
export const exportFileRequestSchema = exportRequestSchema.extend({
  file: exportFileNameSchema,
});
export type ExportFileRequest = z.infer<typeof exportFileRequestSchema>;

/**
 * A person's own export, asked by that person: their store answers no one
 * else (store.ts).
 */
export const ownExportRequestSchema = z.strictObject({
  person: principalSchema,
});
export type OwnExportRequest = z.infer<typeof ownExportRequestSchema>;

/** A person's start of their own export, for `deployment`. */
export const ownExportStartSchema = ownExportRequestSchema.extend({
  deployment: deploymentSchema,
});
export type OwnExportStart = z.infer<typeof ownExportStartSchema>;

/** A file of a person's own export, asked by that person. */
export const ownExportFileRequestSchema = exportFileRequestSchema.extend({
  person: principalSchema,
});
export type OwnExportFileRequest = z.infer<typeof ownExportFileRequestSchema>;

/**
 * Where an export is: being written; adopted by a restore that hasn't yet
 * checked every part (`restoring`: served to no one); done, with its files (the manifest
 * first); failed (a file it was to read was gone: its files deleted);
 * erased, as the erasure ledger names a version it holds, and its files
 * are deleted; or expired, replaced by a newer one of its scope or
 * holding a source removed from a person's own store, its files deleted.
 * Start a new one.
 */
export interface ExportStatus {
  id: string;
  state: "writing" | "restoring" | "done" | "failed" | "erased" | "expired";
  /** Versions written so far. */
  versions: number;
  /** Its files, once done: none before. */
  files: string[];
}

/** Where a restore of a company export is, and how many versions it restored. */
export interface RestoreStatus {
  export: string;
  /**
   * Failed restores start again while the store holds nothing but what they
   * wrote, also once an erasure (of a source, a person, or a writer, as an
   * App's data reset) names what the export holds: started again, they
   * leave it out, and the export's files are kept meanwhile. Abandoned
   * once the store took something since (a version added, or a write of
   * memories: an add, a confirmation, a retire, an extraction mark), or
   * once its check found a part of the export damaged; by nothing else.
   */
  state: "running" | "done" | "failed" | "abandoned";
  restored: number;
}
