// The Brain's sources as a person reads them on the Brain's Sources page
// (`session.brainSources`): the sources they may read, a page at a time;
// one source's versions and text; and search, which is recall itself for
// that person: the pack as recall answers it, nothing ranked again. Core
// answers each from what the person may read alone, as if nothing else
// existed. A person also uploads a file here, straight into the Brain,
// choosing who may read it; its uploader re-uploads it as its next
// version, and deletes it for good.

import { z } from "zod";

import type {
  BrainEntityListed,
  BrainMemoryShown,
  BrainStoreCursor,
} from "./brain-memories.ts";
import { defineErrorFamily } from "./errors.ts";

/**
 * Who added a source: an upload, a chat, a conversation in a chat app
 * (`channel`: their direct message with the assistant in Teams), a
 * workflow run, what an agent
 * fetched through a connection (`capture`), the person's own interview,
 * a claim five or more of their team made in theirs, a drawing of a
 * team's piece of work from what five or more of its people told, an
 * opinion five or more people across the company hold, the company's
 * vision from the onboarding's kickoff, the company's teams from its
 * staff list, what agents read through a shared connection
 * (`connected`), or an item native sync copied from a connected system
 * (`sync`).
 */
export type BrainSourceProducer =
  | "upload"
  | "chat"
  | "channel"
  | "run"
  | "capture"
  | "interview"
  | "claim"
  | "drawing"
  | "opinion"
  | "kickoff"
  | "roster"
  | "connected"
  | "sync";

/** A source, as its producer names it. */
export interface BrainSourceRef {
  producer: BrainSourceProducer;
  id: string;
}

/**
 * Who else the Brain may answer with a source for, as far as core can
 * say without reading anyone else's records: the person alone (`own`:
 * nobody else, admins included); everyone in the company; one team's
 * members (its name, null for a team since deleted); or, for an item
 * synced from a connected system, whoever may read it where it lives
 * (`synced`): its readers follow that system's own sharing, never a
 * fixed audience of Grasp's. `shared` when others may read it too and
 * core can't say who as one of those: never guessed as the company.
 */
export type BrainSourceScope =
  | { kind: "own" }
  | { kind: "company" }
  | { kind: "team"; teamId: string; teamName: string | null }
  | { kind: "synced"; connectionId: string }
  | { kind: "shared" };

/**
 * What a listing of sources is narrowed to, each left out narrowing
 * nothing: the producers (of those the Sources page lists: never a chat's
 * turns, a chat app's or a shared connection's reads), the store (`own`:
 * what is the person's alone; `shared`: what others may read too), and
 * what was read or synced through one connection.
 */
export interface BrainSourcesFilter {
  producers?: readonly BrainSourceProducer[];
  scope?: "own" | "shared";
  connectionId?: string;
}

/**
 * A source the person may read: its current version and when that was
 * added (ISO 8601), its first line as its text gives it (empty when it
 * opens with none), who else it answers for (`scope`), and how many of
 * its versions they may read.
 */
/**
 * Who made an upload, as a list names them: the person reading (`you`),
 * or a member by their name. Left out where core can't say, or may not:
 * a source that isn't an upload, or one whose uploader is no longer an
 * active member.
 */
export type BrainUploadMaker =
  | { kind: "you" }
  | { kind: "member"; name: string };

export interface BrainSourceListed {
  source: BrainSourceRef;
  version: number;
  addedAt: string;
  firstLine: string;
  scope: BrainSourceScope;
  versions: number;
  /** Who made it, for an upload: see `BrainUploadMaker`. */
  madeBy?: BrainUploadMaker;
  /**
   * When its current version was last read where it lives (ISO 8601), for
   * a source whose producer said: what an agent read through a
   * connection. A read again of the same text moves it on, with no new
   * version.
   */
  readAt?: string;
}

/** Where the next page of sources starts: after this one. */
export interface BrainSourcesAfter {
  addedAt: string;
  source: BrainSourceRef;
}

/** A page of sources, newest first, and where the next starts: null at the last. */
export interface BrainSourcePage {
  sources: BrainSourceListed[];
  next: BrainSourcesAfter | null;
}

/** A page of a source's versions, newest first, and the version the next starts below. */
export interface BrainSourceVersionPage {
  versions: { version: number; addedAt: string }[];
  before: number | null;
}

/**
 * The pictures a person may upload into the Brain beside the files core
 * reads text from (`uploadTypes`, @grasp-os/shared/uploads), by the
 * extension their name ends in. Core reads no text from one: the Brain
 * keeps its name and type as its text, and the file itself as it came.
 * Each is told by its header alone, never by its name (core's
 * files/image-header.ts), so an SVG, or anything else named as a picture,
 * is refused.
 */
export const brainImageTypes = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
} as const;
export type BrainImageExtension = keyof typeof brainImageTypes;

const imageExtensionPattern = /\.(?<extension>[A-Za-z]+)$/u;

const isImageExtension = (value: string): value is BrainImageExtension =>
  Object.hasOwn(brainImageTypes, value);

/** The picture type of a file name, by its extension; `undefined` for none. */
export const brainImageExtensionOf = (
  name: string
): BrainImageExtension | undefined => {
  const extension = imageExtensionPattern
    .exec(name)
    ?.groups?.extension?.toLowerCase();
  return extension !== undefined && isImageExtension(extension)
    ? extension
    : undefined;
};

/** Where core serves the files uploaded into the Brain, as they came. */
export const brainUploadFilesPrefix = "/api/brain/uploads/";

/**
 * Where the file version `version` of the upload `uploadId` came from is
 * served, to whoever may read that upload now. `?download=1` asks for it
 * as an attachment rather than to show.
 */
export const brainUploadFilePath = (uploadId: string, version: number) =>
  `${brainUploadFilesPrefix}${encodeURIComponent(uploadId)}/versions/${version}/file`;

/**
 * The file a version of an upload came from, as it came: where to fetch
 * it (`brainUploadFilePath`), its name, the type its bytes were found to
 * be, and its size in bytes.
 */
export interface BrainOriginalFile {
  url: string;
  fileName: string;
  mediaType: string;
  bytes: number;
}

/** A version of a source, whole. */
export interface BrainSourceText {
  source: BrainSourceRef;
  version: number;
  addedAt: string;
  text: string;
  /**
   * For an upload's version, the file it came from, when core keeps it:
   * none for a version uploaded before core kept files.
   */
  originalFile?: BrainOriginalFile;
}

/**
 * How recall found a passage: as the question wrote it (`exact`), by its
 * words, by its commonest words alone (`stop words`), or by meaning alone.
 */
export type BrainFoundBy = "exact" | "words" | "stop words" | "meaning";

/** A passage of a pack: where it is, its text, and how it was found. */
export interface BrainSearchItem {
  source: BrainSourceRef;
  version: number;
  /** Its place in the version, from 0. */
  position: number;
  text: string;
  /** Whether `text` is the whole passage, not its best part. */
  whole: boolean;
  found: BrainFoundBy;
}

/**
 * How recall found a memory: by its words, along the entities the
 * question names, or as another side of a contested fact it found.
 */
export type BrainMemoryFoundBy = "words" | "entities" | "contested";

/**
 * A memory of a pack: the Brain's store it is in (the person's own, theirs
 * alone, or the shared one) and that store's id for it; what it says; the
 * words of its source it rests on and the passage around them, when the
 * pack holds them; the source's version it was drawn from, if any, and
 * whose word it is (`said`: the person's own, another person's, an
 * outside party's, an agent's or a system's, as its producer said it);
 * whether a person confirmed it, whether sources disagree on it, and how
 * it was found.
 */
export interface BrainSearchMemory {
  store: "own" | "shared";
  id: string;
  statement: string;
  quote: string | null;
  context: { position: number; text: string } | null;
  source: { source: BrainSourceRef; version: number } | null;
  said: "you" | "person" | "outside" | "agent" | "system";
  confirmed: boolean;
  contested: boolean;
  found: BrainMemoryFoundBy;
}

/**
 * What a search found, as recall packs it: the passages and the memories,
 * each best first (a contested memory with every other side of its fact
 * right after it, or none of them); the parts of the question nothing the
 * person may read holds; and whether the budget left something out.
 */
export interface BrainSearchPack {
  items: BrainSearchItem[];
  memories: BrainSearchMemory[];
  notFound: string[];
  truncated: boolean;
}

/**
 * The first line of `text` that holds something, trimmed: a source's
 * title, as its listing and its page show it. Empty when none does.
 */
export const firstLineOf = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? "";

/** Most characters of a question: the Brain's own limit, which the search box holds to too. */
export const brainQuestionMaxLength = 2000;

/** How many tokens a search's pack may hold (the Brain's own estimate). */
export const brainSearchBudget = 4000;

/**
 * Who may read an upload, as its uploader chooses: only them (nobody
 * else, admins included), one of their teams, or everyone in the
 * organization. Fixed for the upload's life: other readers are a new
 * upload.
 */
export const brainUploadReadersSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("me") }),
  z.strictObject({ kind: z.literal("team"), teamId: z.string().min(1) }),
  z.strictObject({ kind: z.literal("everyone") }),
]);
export type BrainUploadReaders = z.infer<typeof brainUploadReadersSchema>;

/**
 * A shared connection whose kept reads the person may read (GRA-1831):
 * the system's name, the account it reads as, how many records the Brain
 * keeps of it, and when the last was read (ISO 8601).
 */
export interface BrainConnectedSource {
  connectionId: string;
  name: string;
  account: string | null;
  records: number;
  lastReadAt: string;
}

/**
 * What a person has to do about a connection whose sync stopped: connect
 * it again (`reconnect`), have Grasp support switch the service on for
 * Grasp (`service_off`), or have whoever manages the service at their
 * company allow Grasp (`org_blocked`).
 */
export type BrainSyncAttention = "reconnect" | "service_off" | "org_blocked";

/**
 * A connection the Brain syncs that the person may see: their own, or a
 * shared one whose audience holds them. Its system's name and the
 * account it reads as, whether it is theirs alone, whether it is still
 * copying what it holds for the first time (`listing`) or going on as it
 * changes (`syncing`), what they have to do about it when it stopped
 * (null while it goes on), how many items the Brain holds of it, and when
 * a read of it last went through (ISO 8601, null before the first).
 * Never why it failed in the service's or Grasp's own words.
 */
export interface BrainSyncStatus {
  connectionId: string;
  name: string;
  account: string | null;
  own: boolean;
  state: "listing" | "syncing";
  attention: BrainSyncAttention | null;
  items: number;
  syncedAt: string | null;
}

/** A file to upload into the Brain: its name and itself. */
export interface BrainUploadFile {
  /** Such as `Travel policy.docx`: its type is read from its extension. */
  name: string;
  bytes: Uint8Array;
}

/** An upload in the Brain, as the person may act on it. */
export interface BrainUpload {
  source: BrainSourceRef;
  readers: BrainUploadReaders;
  /** Whether they may upload its next version: its uploader alone. */
  mayAddVersion: boolean;
  /**
   * What their Delete does, if they may delete it: `erase`, for good,
   * every version, for its uploader when it is theirs alone, and for an
   * admin when it is shared with a team or everyone (removed or not);
   * `remove`, for its uploader when it is shared: out of use for everyone
   * for good, its history kept, until an admin erases it. Null when they
   * may not.
   */
  deletes: BrainUploadDeletion | null;
}

/** What deleting an upload does: erase it for good, or remove it and keep its history. */
export type BrainUploadDeletion = "erase" | "remove";

/**
 * An upload shared with a team or everyone, as an admin's listing shows
 * it to erase: its file's name, who may read it, who uploaded it and
 * when, and when its uploader removed it. Never its text.
 */
export interface BrainSharedUpload {
  source: BrainSourceRef;
  /**
   * The file's name: null when the admin may not read the upload (a
   * team's they aren't in, or one removed, which no one reads), as its
   * name is its readers' alone too.
   */
  name: string | null;
  readers: BrainUploadReaders;
  /** The team's name, for a team's upload: null for everyone's, and for a team since deleted. */
  teamName: string | null;
  uploaderName: string;
  /** ISO 8601. */
  uploadedAt: string;
  /** When its uploader removed it, ISO 8601: null while it is in use. */
  removedAt: string | null;
}

/** Where the next page of shared uploads starts: after this one. */
export interface BrainSharedUploadsAfter {
  uploadedAt: string;
  id: string;
}

/** A page of shared uploads, newest first, and where the next starts: null at the last. */
export interface BrainSharedUploadPage {
  uploads: BrainSharedUpload[];
  next: BrainSharedUploadsAfter | null;
}

/**
 * An upload someone else shared with the person, with a team they are in
 * or with everyone: its file's name, who made it (null once they are no
 * longer an active member), who may read it, as a listed source says it,
 * and when it was shared.
 */
export interface BrainSharedWithMe {
  source: BrainSourceRef;
  name: string;
  madeBy: string | null;
  scope: Extract<BrainSourceScope, { kind: "team" | "company" }>;
  /** ISO 8601. */
  uploadedAt: string;
}

/** A page of what others shared with the person, newest first, and where the next starts: null at the last. */
export interface BrainSharedWithMePage {
  uploads: BrainSharedWithMe[];
  next: BrainSharedUploadsAfter | null;
}

/**
 * A memory of what a version changed: one it added (current, or history
 * since), an earlier one a memory of it replaced (`ended`), or, for the
 * current version, an earlier one no longer in its text (`out`); one it
 * added that another memory they may read contradicts comes with those
 * (the first few, and whether more follow).
 */
export interface BrainLearnedMemory {
  part: "added" | "ended" | "out";
  memory: BrainMemoryShown;
  rivals: BrainMemoryShown[];
  moreRivals: boolean;
}

/**
 * A page of what the Brain learned from a version of a source, as they
 * may read it: what it added, then what it ended, each by when the Brain
 * learned it; the entities those name, each marked when this version is
 * where they first saw it; and where the next page goes on: null at the
 * last.
 */
export interface BrainLearned {
  memories: BrainLearnedMemory[];
  entities: (BrainEntityListed & { firstSeen: boolean })[];
  next: BrainStoreCursor | null;
}

/** The Brain's sources, for the person signed in. */
export interface BrainSourcesApi {
  /** A page of the sources they may read, newest first, after `after`, narrowed to `filter`. */
  list: (
    after?: BrainSourcesAfter | null,
    filter?: BrainSourcesFilter
  ) => Promise<BrainSourcePage>;
  /** A page of a source's versions they may read, newest first, below `before`. */
  versions: (
    source: BrainSourceRef,
    before?: number
  ) => Promise<BrainSourceVersionPage>;
  /** A version of a source, whole: null when there is none or they may not read it, alike. */
  read: (
    source: BrainSourceRef,
    version: number
  ) => Promise<BrainSourceText | null>;
  /**
   * A page of what the Brain learned from a version of a source, after
   * `next`: null when there is none or they may not read it, alike.
   */
  learned: (
    source: BrainSourceRef,
    version: number,
    next?: BrainStoreCursor | null
  ) => Promise<BrainLearned | null>;
  /** Recall for `question` as them, within `brainSearchBudget` tokens. */
  search: (question: string) => Promise<BrainSearchPack>;
  /**
   * The shared connections whose kept reads the person may read now
   * (GRA-1831), each with what is kept: none for one outside its
   * audience, as if it kept nothing.
   */
  connections: () => Promise<BrainConnectedSource[]>;
  /**
   * The native sync of each connection the person may see (their own,
   * and the shared ones whose audience holds them), by name: none of
   * anyone else's own.
   */
  syncStatus: () => Promise<BrainSyncStatus[]>;
  /**
   * Uploads `file` into the Brain for `readers`: a new source, its text
   * read from the file, findable at once. Returns its first version.
   */
  upload: (
    file: BrainUploadFile,
    readers: BrainUploadReaders,
    /**
     * The upload's id, a UUID the page mints for the file it was given
     * and sends again when it retries: a retry is the same upload.
     */
    uploadId: string
  ) => Promise<{ source: BrainSourceRef; version: number }>;
  /** Uploads `file` as the next version of their upload `uploadId`, for the same readers. */
  uploadVersion: (
    uploadId: string,
    file: BrainUploadFile,
    /**
     * The version's id, a UUID the page mints for the file it was given
     * and sends again when it retries: a retry is the same version.
     */
    versionId: string
  ) => Promise<{ source: BrainSourceRef; version: number }>;
  /** An upload they may read, with what they may do to it: null when there is none or they may not read it, alike. */
  uploadOf: (uploadId: string) => Promise<BrainUpload | null>;
  /**
   * Deletes an upload as `BrainUpload.deletes` says: erases it for good,
   * every version, from the Brain and core alike, or removes it.
   */
  deleteUpload: (uploadId: string) => Promise<void>;
  /**
   * For an admin: a page of the uploads shared with a team or everyone,
   * newest first, after `after`, to erase one they may not read.
   */
  sharedUploads: (
    after?: BrainSharedUploadsAfter | null
  ) => Promise<BrainSharedUploadPage>;
  /**
   * A page of the uploads others shared with the person, that they may
   * read now and are in use, newest first, after `after`.
   */
  sharedWithMe: (
    after?: BrainSharedUploadsAfter | null
  ) => Promise<BrainSharedWithMePage>;
}

/**
 * Why core's Brain refused a call: a producer's add it refuses (final,
 * never retried), or an argument that isn't of the kind the call takes.
 */
export const brainSourceErrors = defineErrorFamily({
  "brain.source_erased":
    "This was erased from the Brain and can't be added again.",
  "brain.source_removed":
    "This was removed from the Brain, so it can't be added again.",
  "brain.request_invalid": "That isn't a valid request to the Brain.",
  /** It was added before with other text or readers. */
  "brain.source_change_taken":
    "This change was already made with different content, so nothing changed.",
  "brain.source_no_text": "There's no text in this to save.",
  "brain.source_too_large":
    "This text is too long for the Brain. Split it into smaller parts.",
});

export const brainUploadErrors = defineErrorFamily({
  "brain.upload_not_found":
    "This upload no longer exists, or you can't see it.",
  /** An admin can delete one that isn't one person's own. */
  "brain.upload_not_allowed":
    "Only the person who uploaded this file can do that. An admin can delete it if it's shared.",
  "brain.upload_readers":
    "You can share an upload only with yourself, a team you're in, or everyone.",
  "brain.upload_deleted":
    "This file was deleted, so you can't add a new version.",
  "brain.upload_text_too_long":
    "This file's text is too long to keep. Split it into smaller files and upload those.",
  /** The other file is kept as it was. */
  "brain.upload_other_file":
    "This upload was started with a different file. Choose the file again to upload it separately, or add it as a new version.",
  "brain.upload_retry_refused":
    "This upload can't go on. Choose the file again to upload it.",
  "brain.upload_busy":
    "Files are being read for many people at the moment. Upload it again in a minute.",
});
