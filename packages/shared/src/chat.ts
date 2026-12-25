import { z } from "zod";

import type { ChatSavedMemory } from "./brain-memories.ts";
import type { WebSearchRequest } from "./capability.ts";
import { companyToolClassSchema } from "./company-tool-classes.ts";
import type {
  ChatConnectionProposal,
  HeldCall,
  HeldOutcome,
  PendingAction,
} from "./connect.ts";
import type { DependencyRequest } from "./dependencies.ts";
import { heldEditsSchema } from "./held-edits.ts";
import type { HeldStart } from "./held-starts.ts";
import { lazy } from "./lazy.ts";
import type {
  ChatQuestionCredential,
  ModelEffort,
  ModelErrorCode,
  ModelWait,
  OfferedModels,
} from "./models.ts";
import type { PageBundle } from "./pages.ts";
import {
  carriesAddress,
  isPrivateHost,
  isMetadataHost,
} from "./private-hosts.ts";
import type { Role } from "./roles.ts";
import type { RoutineAnswer, RoutineAsk } from "./routines.ts";
import { chatTeammateSchema } from "./subject.ts";
import type { ChatAbout, ChatSubject, ChatSubjectKind } from "./subject.ts";
import type {
  NoteProposal,
  SoulMade,
  SoulProposal,
  SoulYes,
} from "./teammates.ts";
import type { ThinkingStep } from "./thinking.ts";
import { uploadTypes } from "./uploads.ts";

// A person's chats with the organization's agent, as the frontend sees them
// (core's chats-rpc.ts). Each chat belongs to the person who made it: only
// they list, rename, delete, ask in or follow it.

/**
 * A chat app a person talks to the agent through, by the name of its Chat
 * SDK adapter (`teams` first, any platform after): lowercase, so it reads
 * the same in a chat, an audit event and the door it came through
 * (`/api/channels/<platform>`). Never `web`, which is Grasp's own.
 */
export const chatPlatformSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,31}$/u)
  .refine((platform) => platform !== "web", {
    message: "web is Grasp's own channel, not a chat platform",
  });

export type ChatPlatform = z.infer<typeof chatPlatformSchema>;

/**
 * The chat platforms and mail Grasp is reached through, as each writes its
 * own name, by adapter name: the same in every language. Every list of
 * chat accounts, places and chats names them from here.
 */
export const chatPlatformNames: Readonly<Record<string, string>> = {
  teams: "Microsoft Teams",
  slack: "Slack",
  discord: "Discord",
  gchat: "Google Chat",
  "google-chat": "Google Chat",
  github: "GitHub",
  linear: "Linear",
};

/** A chat platform as people know it, or its adapter's name for one not listed. */
export const chatPlatformName = (platform: string): string =>
  chatPlatformNames[platform] ?? platform;

/**
 * Which channel a chat came through: Grasp's own app (`web`), or a chat
 * platform.
 */
export const chatChannelSchema = z.union([
  z.literal("web"),
  chatPlatformSchema,
]);
export type ChatChannel = z.infer<typeof chatChannelSchema>;

/**
 * The kinds of thing a question may mention: what the person picks with
 * `/` (skills) or `@` (context) in the composer. Agents appear only in history.
 */
export const chatMentionKinds = [
  "skill",
  "connector",
  "app",
  "workflow",
  "agent",
  "person",
] as const;
export type ChatMentionKind = (typeof chatMentionKinds)[number];

/** One thing a question mentions: of a kind, by its ID (a person's user ID). */
export const chatMentionSchema = z.strictObject({
  kind: z.enum(chatMentionKinds),
  id: z.string().min(1).max(256),
});
export type ChatMention = z.infer<typeof chatMentionSchema>;

/**
 * A member of the organization a question can mention (`ChatsApi.people`):
 * by name and user ID, and by role for the organization's admins alone,
 * whose member list shows it.
 */
export interface MentionablePerson {
  id: string;
  name: string;
  role?: Role;
}

/** Only the fields a question needs to draw its tokens, as resolved when sent. */
export const shownMentionSchema = chatMentionSchema.extend({
  label: z.string(),
  provider: z.string().optional(),
  hasLogo: z.boolean().optional(),
  face: z.string().optional(),
});
export type ShownMention = z.infer<typeof shownMentionSchema>;

export interface MentionableConnector {
  id: string;
  name: string;
  provider: string;
  hasLogo: boolean;
}

/** Most things one question mentions. */
export const chatMentionsMax = 20;

/** A question's mentions: at most {@link chatMentionsMax}, each once. */
export const chatMentionsSchema = z
  .array(chatMentionSchema)
  .max(chatMentionsMax)
  .refine(
    (mentions) =>
      new Set(mentions.map(({ kind, id }) => `${kind}:${id}`)).size ===
      mentions.length,
    { message: "Each mention once" }
  );

/** The longest a chat's title may be. */
export const chatTitleMaxLength = 200;
/** A chat's title: what the person, or their first question, named it. */
export const chatTitleSchema = z.string().trim().min(1).max(chatTitleMaxLength);

/** The longest seed (`seedTitleOf`), in UTF-16 units, its ellipsis included. */
const seedMaxLength = 80;

/**
 * A new chat's first title, its seed: the start of its first question
 * without its references to files (`withoutFileReferences`), which the page
 * names the chat with as it makes it; of files alone, the first one's name,
 * which core leaves as it is. Core names it anew
 * from that question in the background, only while it is still this
 * (core's chat-titles.ts), so the page and core must make the same seed,
 * and it must be the title the chat keeps of it:
 * - its first line trimmed, as `chatTitleSchema` keeps it (a space before
 *   the next line, the `\r` of a `\r\n`), without a leading quote mark
 *   (`> `);
 * - well-formed: SQLite keeps a lone half of a two-unit character as
 *   bytes it reads back as three replacement characters;
 * - past {@link seedMaxLength} units, its first 79 with "…", or 78 when
 *   the 79th is the first half of a pair: cut between code points, the
 *   same on every engine, as a cut between graphemes (Unicode's version
 *   of each engine's ICU) is not. A flag or a family at the cut shows in
 *   part until the title replaces it.
 */
export const seedTitleOf = (question: string): string => {
  const line = (question.trim().split("\n")[0] ?? "")
    .trim()
    .replace(/^>\s+/u, "")
    .toWellFormed();
  if (line.length <= seedMaxLength) {
    return line;
  }
  const last = seedMaxLength - 2;
  const end = (line.codePointAt(last) ?? 0) > 0xff_ff ? last : last + 1;
  return `${line.slice(0, end)}…`;
};

/** A chat in the person's list. */
export interface ChatSummary {
  id: string;
  title: string;
  /** When it was made (ISO 8601). */
  createdAt: string;
  /**
   * When it last had a message, or when it was made before it had any
   * (ISO 8601): what `ChatsApi.list` orders by, the most recent first.
   */
  lastAt: string;
  /** Whether its agent is working on a question now. */
  running: boolean;
  /**
   * Whether its answer waits on its person's OK of a change instead: never
   * while `running`.
   */
  waiting: boolean;
  /**
   * Whether an answer came that its person hasn't seen (`markRead`), now
   * that its agent is done working on it: never while `running` or
   * `waiting`.
   */
  unread: boolean;
  /** What it was started to make, for good; null for any other chat. */
  make: ChatMake | null;
  /** The agent ID recorded by a past setup chat, if any. */
  madeAgentId: string | null;
  /**
   * Whether its person archived it: out of `list`, unless asked for
   * (`ChatListOptions`), and otherwise a chat as any other.
   */
  archived: boolean;
  /**
   * The App or workflow it is about, or the teammate it is with, for good
   * (`ChatBinding.about`); null for a chat about nothing in particular. A
   * copy for lists: what the chat's own record said last, and before its
   * first question the teammate it was started with (`ChatStart.about`).
   */
  about: ChatAbout | null;
  /** Whether it is in Plan mode (`ChatBinding.mode`), as that copy says. */
  planMode: boolean;
}

/**
 * The most chats a page of the person's list holds (`ChatsApi.list`, and
 * `ChatsApi.watchList`'s first update): a shorter page is the last.
 */
export const chatListPage = 50;

/**
 * Where a chat stands in the person's list (`ChatSummary`'s `lastAt` and
 * `id`): the list goes by when each was last active, the most recent
 * first, and by ID, the higher first, between two active in the same
 * millisecond, so every chat has a place of its own.
 */
export const chatListPlaceSchema = z.strictObject({
  lastAt: z.iso.datetime(),
  id: z.string(),
});

export type ChatListPlace = z.infer<typeof chatListPlaceSchema>;

/**
 * Whether `a` comes before `b` in the person's list (`ChatListPlace`):
 * below 0 if it does, above if it comes after, as `toSorted` takes it.
 * ISO 8601 times of one form order as their text does.
 */
export const listOrder = (a: ChatListPlace, b: ChatListPlace): number => {
  if (a.lastAt !== b.lastAt) {
    return a.lastAt > b.lastAt ? -1 : 1;
  }
  if (a.id === b.id) {
    return 0;
  }
  return a.id > b.id ? -1 : 1;
};

/** Which of the person's chats `ChatsApi.list` gives. */
export const chatListOptionsSchema = z
  .object({
    /** Only those the person archived (`ChatsApi.archive`); else only the rest. */
    archived: z.boolean().optional(),
    /**
     * Only those after this place in the list (`ChatListPlace`): the next
     * page after a chat the page has. A chat that became active since
     * moved up, out of what comes after, so none comes twice.
     */
    before: chatListPlaceSchema.optional(),
  })
  .strict();

export type ChatListOptions = z.infer<typeof chatListOptionsSchema>;

/** Which of the person's chats `ChatsApi.listForSubject` gives. */
export const subjectChatsOptionsSchema = chatListOptionsSchema.extend({
  /**
   * Of their chats with a teammate, only those they asked something in
   * themselves, or went on with (Continue, Try again): never one that only
   * their routine or another chat of theirs asked in. Allow alone doesn't
   * make such a chat theirs: a daily routine may ask for it every time.
   */
  asked: z.boolean().optional(),
});

export type SubjectChatsOptions = z.infer<typeof subjectChatsOptionsSchema>;

/**
 * How a chat's questions are answered: `plan`, where its agent only reads
 * and plans until its person approves the plan or leaves Plan mode, or
 * `default`, where it changes what its person asks.
 */
export const chatModes = ["default", "plan"] as const;
export type ChatMode = (typeof chatModes)[number];

/**
 * Where the chat's latest plan of a change to its App stands
 * (`ChatAppPlanned`): `pending` while it waits for its person to approve
 * it; `approved` from then on, built by the turn its approval started; and
 * `cancelled` once Plan mode was left without approving it.
 */
export interface ChatPlanStanding {
  /** The call that wrote the plan. */
  callId: string;
  state: "pending" | "approved" | "cancelled";
  /** The revision of the App's draft an approval counts for: what approving names. */
  revision: number;
  /**
   * What changed in the draft since the plan was written or last approved,
   * by path (`definition` for the data model), oldest name first: for its
   * person to see before they approve it at `revision`. Empty for none.
   */
  changed: string[];
}

/**
 * What a chat is about, how its questions are answered, and where its
 * latest plan stands: the chat's own record, which core goes by whatever
 * page asks.
 */
export interface ChatBinding {
  /**
   * The App or workflow it is about, the only one its agent changes
   * besides what the chat itself made; or the teammate it is with, who
   * answers in it. Set once, never changed. Null for a chat about nothing
   * in particular.
   */
  about: ChatAbout | null;
  mode: ChatMode;
  /** None before its agent wrote one. */
  plan: ChatPlanStanding | null;
}

/**
 * Where a search was found in what was said in a chat: the words just
 * before it, what matched as it was said, and the words after it; cut
 * ends carry an ellipsis.
 */
export interface ChatSearchSnippet {
  before: string;
  found: string;
  after: string;
}

/** A chat a search found (`ChatsApi.search`). */
export interface ChatSearchHit {
  chat: ChatSummary;
  /**
   * Where it was said, for a chat whose title doesn't hold every word
   * searched for; null for one it does.
   */
  said: ChatSearchSnippet | null;
}

// Files attached to a question: the person attaches each to the chat
// (`ChatsApi.attachFile`), core reads its text then, with the Brain's
// extractor, and the question that names it (`ChatQuestion.files`) carries
// it. Its agent reads the text as data (`tools.chatReadFile`), never as its
// instructions. Only the text is kept, with the chat, and goes with it.
// A picture (a pasted screenshot) is kept whole instead, told by its
// bytes, never its name: the model sees it with the question, where it
// takes pictures, and the page shows it again from `chatFilePath`.

/**
 * The file types a chat file may be, by extension: what the Brain reads
 * an upload of, and plain text.
 */
export const chatFileTypes = {
  pdf: uploadTypes.pdf,
  docx: uploadTypes.docx,
  xlsx: uploadTypes.xlsx,
  md: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
} as const;
export type ChatFileType = keyof typeof chatFileTypes;

/** Largest file one attachment takes, in bytes: 10 MB, as an upload. */
export const chatFileMaxBytes = 10 * 1024 * 1024;

/** Most files one question carries. */
export const chatFilesPerQuestionMax = 50;

/** Most files one chat keeps, sent or waiting for their question. */
export const chatFilesMax = 200;

const fileExtension = /\.(?<extension>[A-Za-z]+)$/u;

const isChatFileType = (value: string): value is ChatFileType =>
  Object.hasOwn(chatFileTypes, value);

/** A chat file's type, by its name's extension; `undefined` for none it takes. */
export const chatFileTypeOf = (name: string): ChatFileType | undefined => {
  const extension = fileExtension.exec(name)?.groups?.extension?.toLowerCase();
  return extension !== undefined && isChatFileType(extension)
    ? extension
    : undefined;
};

/**
 * The picture types a chat file may be, told by its first bytes, never by
 * its name or a type anyone gives, with the type it is served as. No SVG:
 * it can carry script.
 */
export const chatPictureTypes = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
} as const;
export type ChatPictureType = keyof typeof chatPictureTypes;

/** Whether a chat file of `type` is a picture. */
export const isChatPictureType = (type: string): type is ChatPictureType =>
  Object.hasOwn(chatPictureTypes, type);

/**
 * Largest picture one attachment takes, in bytes: 5 MB, the most the
 * model providers take of one image.
 */
export const chatPictureMaxBytes = 5 * 1024 * 1024;

/** The most pixels a picture may be on either side, as the providers take them. */
export const chatPictureMaxPixels = 8000;

/** The path a chat's pictures are served under (`chatFilePath`). */
export const chatFilesPrefix = "/api/chat-files/";

/**
 * Where the page reads picture `fileId` of chat `chatId` (`ChatFile`),
 * as that chat's person alone, a signed-in member: an image of its type,
 * never kept by the browser. Not found for anyone else, for any other file
 * of the chat, and once the chat is gone.
 */
export const chatFilePath = (chatId: string, fileId: string): string =>
  `${chatFilesPrefix}${encodeURIComponent(chatId)}/${encodeURIComponent(fileId)}`;

/** Number by position in the question, before core separates pictures from text files. */
export const fileReference = (index: number): string =>
  `[Attachment ${index + 1}]`;

/** Taking a file out of the words must not join them or turn a mention into an email. */
export const needsFileSpace = (before: string, after: string): boolean =>
  /\S$/u.test(before) && /^\S/u.test(after);

/**
 * A question's words without the reference to each of its `files` files: the
 * first of each number. Someone who typed one of those themselves, before the
 * file's own, loses theirs and keeps the file's. Any other bracketed text
 * stays as it was written.
 */
export const withoutFileReferences = (text: string, files: number): string => {
  let words = text;
  for (let index = 0; index < files; index += 1) {
    const marker = fileReference(index);
    const at = words.indexOf(marker);
    if (at !== -1) {
      const before = words.slice(0, at);
      const after = words.slice(at + marker.length);
      const separator = needsFileSpace(before, after) ? " " : "";
      words =
        before.endsWith(" ") && after.startsWith(" ")
          ? before + after.slice(1)
          : before + separator + after;
    }
  }
  return words === text ? text : words.trim();
};

/** A file attached to a chat, as its person sees it. */
export interface ChatFile {
  id: string;
  /** For the card only. The question uses fileReference, never the name. */
  name: string;
  /** Its type: one of {@link chatFileTypes}, or a picture's (`chatFilePath`). */
  type: ChatFileType | ChatPictureType;
  /** The file's size, in bytes. */
  bytes: number;
  /** When it was attached (ISO 8601). */
  createdAt: string;
}

/** A file to attach: its name, with one of {@link chatFileTypes}, and itself. */
export interface ChatFileInput {
  name: string;
  bytes: Uint8Array;
}

/**
 * What a chat worked on (`ChatUpdate.worked`): an App or workflow whose
 * draft its agent wrote, or which its Build it made, when it last did,
 * and in which code step or tool call (`ChatCode.callId`,
 * `ChatToolCall.callId`), or by which plan (`ChatPlanned.callId`), where
 * the chat's thread shows it.
 */
export interface ChatWork {
  kind: ChatSubjectKind;
  id: string;
  /** When the chat's agent last wrote it (ISO 8601). */
  updatedAt: string;
  callId: string | null;
}

/**
 * The revision a preview of a checkpoint of an App's draft carries
 * (`apps.preview.open` with `checkpoint`): no draft
 * is ever at it (a draft starts at 0, before its first write), so
 * every call of that preview (function, query, stream) is refused, the
 * latest version's too, and nothing it reports is kept. Read-only by
 * construction.
 */
export const readOnlyRevision = -1;

/**
 * The build a frame of a draft's preview shows, which its reports name and
 * its updates are asked from: the draft at its revision
 * (`readOnlyRevision` for a checkpoint opened read-only), or a
 * version of the App, shown while the draft changes nothing or its page
 * doesn't build. Only the draft's own revision counts toward the agent's
 * check of the draft. Its calls name nothing of it: they run on the draft
 * as it is, at the draft's own address.
 */
export type PreviewAt = number | { appVersion: number };

/** What a frame showing `refresh` names (`PreviewAt`). */
export const shownAt = ({
  revision,
  appVersion,
}: Pick<PreviewRefresh, "revision" | "appVersion">): PreviewAt =>
  appVersion === undefined ? revision : { appVersion };

/**
 * A page of an App's draft, ready for a frame, as
 * `PageBundle` is for a running App (`apps.preview.open`): at the draft's
 * revision instead of a version, with its pages' addresses, in its
 * `refresh` while it follows the draft's writes, else in its `pages`.
 */
export type PreviewBundle = PreviewOpened & (PreviewFollowing | PreviewFixed);

/** What every open of a preview answers (`PreviewBundle`). */
interface PreviewOpened extends Omit<PageBundle, "version" | "pages"> {
  /**
   * The draft's revision the build it opens on is of, which may be behind
   * the draft's newest while that one builds (the frame takes it as an
   * update); `readOnlyRevision` for a checkpoint or a version opened
   * read-only. A frame that takes updates names what its `refresh` shows
   * (`shownAt`) in its reports.
   */
  revision: number;
  /**
   * The draft's newest change has no page that builds: the frame opened on
   * what stands in for it, the last build of the draft that built (an
   * earlier revision, `refresh.revision`) or else the App's latest version
   * (`refresh.appVersion`), its calls on the draft as it is, and takes the
   * draft's next write that builds. The problem is being fixed meanwhile.
   */
  fallback?: true;
  /**
   * The frame opened on the last build that built while a newer one is on
   * its way: of an earlier revision (`refresh.revision`), or of this one
   * by the release before's compiler or kit. It asks for the build of the
   * revision it knows of, and takes it in place, or starts afresh on it.
   */
  behind?: true;
  /**
   * The open waited for its build, as core kept none (the first open of
   * a release, or of a build the sweep took): any other open answers at
   * once (`PreviewStart.cold`).
   */
  cold?: true;
}

/** An open of the draft as it is now, which follows its writes (`PreviewBundle`). */
interface PreviewFollowing {
  /**
   * The pages' modules, as the frame opened them: what later builds
   * are measured against (`PreviewBuilt`). Its pages' addresses with them
   * (`PreviewRefresh.pages`).
   */
  refresh: PreviewRefresh;
  pages?: never;
}

/** An open of a checkpoint or a version, read-only: it never updates (`PreviewBundle`). */
interface PreviewFixed {
  refresh?: never;
  /** Its pages' addresses, as its build's route tree names them (`PreviewRefresh.pages`). */
  pages: string[];
}

/**
 * An App's draft's pages at one revision, for the preview's frame to
 * import and swap in with React Fast Refresh: their route tree's module's
 * address, among the modules core staged for the preview, which the frame
 * loads from core as it imports it, only those it hasn't loaded yet, and
 * the CSS of that revision.
 */
export interface PreviewRefresh {
  /** The draft's revision it was built from. */
  revision: number;
  /** The address of the route tree's module. */
  entry: string;
  /** The App's modules it loads, its own among them: each one's UTF-8 bytes, by address. */
  modules: Record<string, number>;
  css: string;
  /**
   * The kit's files its frame's import map names, every file of the kit
   * it was built on, each by the hash of its bytes: an update on another
   * release's kit can't come in through Refresh, as the frame's import
   * map is fixed once it loaded.
   */
  kit: string[];
  /** How many of `kit`'s files the frame loads as it opens: what its start's log counts. */
  kitOpened: number;
  /**
   * The files of the App's packages it loads, by address, each with the
   * name its frame's import map points that address at, which carries the
   * SHA-256 the map names as its integrity (core's page-frame.ts): an
   * update loading a file the map points nowhere, or elsewhere, can't come
   * in through Refresh, as the map is fixed once it loaded, and the
   * browser would load that file unchecked, or not at all.
   */
  packages: Record<string, string>;
  /**
   * The address of each of its pages, as its route tree names it
   * (`orders/route.tsx` and `orders/index.tsx` are `/orders`), `/` first:
   * the pages the preview lists to go to, of the build it shows.
   */
  pages: string[];
  /**
   * The App's version it is of, when it shows one rather than the draft's
   * changes: a draft that changes nothing shows the App's latest, as does
   * a frame in place of a draft whose pages don't build.
   */
  appVersion?: number;
}

/**
 * What a draft's watch pushes of its preview (`DraftTold.preview`) once a
 * build of its revision settled: the build of its pages for an open
 * frame to swap in (`refresh`: addresses and sizes, never code), which
 * the frame imports from its App's address under the cookie it opened
 * with; or why it didn't build (`failed`, an error's code), the frame
 * keeping what it shows. Whether a frame takes the build, swaps in another
 * version of the App, or keeps what it shows is the page's to decide, by
 * what it shows.
 */
export type PreviewBuilt = { refresh: PreviewRefresh } | { failed: string };

/**
 * A problem a preview of a draft reported (`apps.preview.report`), or
 * one its server code failed with: text the draft's code wrote, held to
 * size, and only ever read as data.
 */
export interface PreviewProblem {
  /** On one of the draft's pages, or in its server code. */
  source: "page" | "server";
  /** The route it happened at, or the server method that failed. */
  at: string;
  /**
   * `warning`: what a draft's check shows and never fails on: a
   * `console.error` call of the kit's, such as React's development
   * warnings, or a call that asked for what a preview can't reach
   * (`isOutOfReach` in preview-reach.ts).
   */
  kind: "error" | "rejection" | "console" | "failed" | "warning";
  message: string;
  stack?: string;
}

/** Most characters of a code step's description (`scriptDescription`). */
export const chatCodeDescriptionMax = 100;

// On first use: making the first segmenter of a kind loads its break rules.
const characters = lazy(
  () => new Intl.Segmenter(undefined, { granularity: "grapheme" })
);

/** pi's line of options a script may start with (pi-codemode's source.ts). */
const scriptOptionsLine = /^\s*\/\/ @options:/u;

/**
 * What a script says it does: its first comment line (`// Counting this
 * month's invoices`, as core's agent.ts `codeSection` asks), after pi's
 * line of options if it starts with one, without control and format
 * characters; cut to
 * {@link chatCodeDescriptionMax} characters. Empty for a script that
 * starts with none, or as far as it has streamed in.
 */
export const scriptDescription = (code: string): string => {
  const [first = "", second = ""] = code.trimStart().split("\n");
  const line = scriptOptionsLine.test(first) ? second : first;
  // Without characters nobody sees, which could hide or turn its words.
  const said = (/^\s*\/\/(?<said>.*)$/u.exec(line)?.groups?.said ?? "")
    .replaceAll(/[\p{Cc}\p{Cf}]/gu, "")
    .trim();
  // Cut between characters, never inside one.
  const kept = [...characters().segment(said)].slice(0, chatCodeDescriptionMax);
  return kept.map(({ segment }) => segment).join("");
};

/** Code the agent ran, or is writing, in a code step. */

export interface ChatCode {
  /** Pairs the code with its result. */
  callId: string;
  code: string;
  /**
   * What the step does, in the model's words for the person: the step's
   * label (`scriptDescription`). Empty while it hasn't arrived yet, or for
   * a step without one.
   */
  description: string;
}

/**
 * The agent's tools that change an App's definition (core's
 * agent-tools.ts), as their calls name them: the thread says of each that
 * it changed the App's definition.
 */
export const definitionToolNames = [
  "addTable",
  "addField",
  "changeField",
  "renameField",
  "renameTable",
  "setAccess",
  "addIndex",
  "addSearchIndex",
  "addBinding",
  "removeTable",
  "removeField",
  "removeIndex",
  "removeSearchIndex",
  "removeBinding",
  "bindWorkflow",
  "moveField",
  "renameFunction",
  "changeDefinition",
] as const;

/**
 * The agent's tools for what it does most and its docs tools (core's
 * agent-tools.ts and agent-docs.ts), as their stored calls name them: the
 * chat shows each call as one line.
 */
export const dedicatedToolNames = [
  "readFile",
  "writeFile",
  "editFile",
  ...definitionToolNames,
  "searchFiles",
  "searchBrain",
  "webSearch",
  "openPage",
  "connectionsList",
  "connectionsSearch",
  "connectionsDescribe",
  "skillsSelect",
  "skillsRead",
  "requestConnection",
  "editWorkflow",
  "searchDocs",
  "readDocs",
  "readAlone",
  "teammateDesk",
  "teammateDraft",
  "teammateWrite",
  "listRoutines",
  "proposeRoutine",
  "answerBefore",
  "askSoul",
  "proposeNote",
  "remember",
  "proposeAddMcp",
  "proposeConnectApp",
] as const;

export type DedicatedToolName = (typeof dedicatedToolNames)[number];

/**
 * A call of one of the agent's tools made for what it does most (core's
 * agent-tools.ts: `writeFile`, `searchBrain`, …), which the thread shows as
 * one line saying what it did, where a code step shows its code. Its
 * result is a `result` message by the same `callId`, as a code step's is.
 */
export interface ChatToolCall {
  callId: string;
  /** The tool, by its name. */
  tool: string;
  /**
   * How many of the response's code steps (`code`) came before it: the
   * thread shows its steps in the order the response made them.
   */
  codeBefore: number;
  /**
   * What it was given, as far as it has streamed in. While the response is
   * written, each text in it is cut short (`chatToolPreviewChars`).
   */
  input: Record<string, unknown>;
}

/** Most characters of each text a tool call's input shows while it is written. */
export const chatToolPreviewChars = 200;

/** How one of the agent's responses ended. */
export type ChatReplyEnd =
  /** It answered, or asked for code to run. */
  | "done"
  /** It hit the model's output limit. */
  | "cut_off"
  | "cancelled"
  | "failed";

/**
 * What one of the agent's replies used, as the model gateway counted it:
 * counts only, never content. The prompt it was sent is `input` and the
 * cache's (`cacheRead`, `cacheWrite`) together: how full the model's
 * window was, against `contextWindow`.
 */
export interface ChatReplyUsage {
  /** Prompt tokens neither read from nor written to the provider's cache. */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** US dollars, at the prices the gateway charges budgets by. */
  cost: number;
  /** The model's context window, in tokens; null when core doesn't know it. */
  contextWindow: number | null;
}

/**
 * How much the chat's agent may ask at once (`askQuestions`): a few short
 * questions, each with a few options, plain text, one line each. The
 * person can always answer in their own words, which the page offers
 * itself, or type instead.
 */
export const chatAskLimits = {
  questions: 4,
  optionsMin: 2,
  options: 4,
  headerLength: 24,
  questionLength: 300,
  labelLength: 80,
  descriptionLength: 160,
} as const;

/** Text starting and ending with something other than space. */
const unpadded = /^\S(?:.*\S)?$/su;

/**
 * The characters nobody sees as text, one class for every rule that reads
 * them: controls (line breaks among them), invisible formatting (bidi
 * overrides, zero-width characters, tag characters: Cf), private-use and
 * unassigned code points (Co, Cn), half a surrogate pair alone (Cs), and
 * what Unicode lists as drawn as nothing though it is no format character
 * (`Default_Ignorable_Code_Point`: variation selectors, which can carry a
 * byte each after a visible letter, Hangul fillers, the grapheme joiner).
 * Written once, as a regular expression's class, so the rules below can't
 * drift apart.
 */
const unseenClass = String.raw`\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}`;

/**
 * What a question or an option never holds outside a standard emoji
 * (`withoutStandardEmoji`): anything nobody sees as text (`unseenClass`) and the
 * line and paragraph separators, so it shows as the one line it reads as,
 * and can't pass for something the page itself shows.
 */
const notInAskLine = new RegExp(`[${unseenClass}\\p{Zl}\\p{Zp}]`, "u");

/**
 * A standard emoji (Unicode's recommended sequences: `RGI_Emoji`), its
 * selectors, skin tones, joiners and tags included: text people read, so a
 * line that asks something may hold one. What a person confirms before
 * it is sent (`shownVisibly`) shows every character nobody sees, inside
 * an emoji too.
 *
 * `RGI_Emoji` needs the `v` flag, which not every browser the web build
 * targets has (Chrome 111, Firefox 114 and 115, Safari 16.4 to 16.6 lack
 * it), so each pattern is built the first time it is asked for, never as
 * this module loads. Where it can't be built, it is `null` and no emoji
 * is taken out: an ask line holding one is refused, the stricter rule.
 */
let standardEmoji: RegExp | null | undefined;

/** One standard emoji and nothing else; `null` as `standardEmoji` is. */
let oneEmoji: RegExp | null | undefined;

/**
 * `source` with the `v` flag, from a string: the flag is newer than the
 * language level the App compiler type-checks this file at.
 */
const emojiPattern = (source: string, flags: string): RegExp | null => {
  try {
    return new RegExp(source, flags);
  } catch {
    return null;
  }
};

/** Finds every standard emoji; `null` as `standardEmoji` is. */
const everyEmoji = (): RegExp | null => {
  if (standardEmoji === undefined) {
    standardEmoji = emojiPattern(String.raw`\p{RGI_Emoji}`, "gv");
  }
  return standardEmoji;
};

/** Remove standard emoji before checking an ask line's other characters. */
const withoutStandardEmoji = (line: string): string => {
  const emoji = everyEmoji();
  return emoji === null ? line : line.replaceAll(emoji, "");
};

const ignorable = /\p{Default_Ignorable_Code_Point}/gu;
const emojiFormatting = /\u{200D}|\u{FE0F}/u;

/**
 * Drop invisible instructions, including bidi controls and Unicode tags.
 * Only a standard emoji can keep a joiner or emoji-style selector. Even
 * a flag loses its tags. Plain text and engines without an emoji matcher
 * drop every ignorable character.
 */
export const stripIgnorables = (
  text: string,
  mode: "plain" | "emoji"
): string => {
  const emoji =
    mode === "emoji" && emojiFormatting.test(text) ? everyEmoji() : null;
  if (emoji === null) {
    return text.replaceAll(ignorable, "");
  }
  let visible = "";
  let start = 0;
  for (const match of text.matchAll(emoji)) {
    visible += text.slice(start, match.index).replaceAll(ignorable, "");
    visible += match[0].replaceAll(ignorable, (point: string) =>
      emojiFormatting.test(point) ? point : ""
    );
    start = match.index + match[0].length;
  }
  return visible + text.slice(start).replaceAll(ignorable, "");
};

/** The most characters a reaction takes: over four times the longest standard emoji. */
export const chatReactionMax = 64;

/**
 * Whether `value` is one standard emoji and nothing else, as a reaction
 * is. Its length is checked first, here: a caller's own check may not
 * stop a text of megabytes from being matched.
 */
export const isOneEmoji = (value: string): boolean => {
  if (value.length === 0 || value.length > chatReactionMax) {
    return false;
  }
  if (oneEmoji === undefined) {
    oneEmoji = emojiPattern(String.raw`^\p{RGI_Emoji}$`, "v");
  }
  return oneEmoji?.test(value) ?? false;
};

/**
 * One character nobody sees as text (`unseenClass`), but a tab and a line
 * break, which are text: as a regular expression, for the `u` flag or the
 * `v` flag, which every rule that shows them builds on.
 */
export const unseenCharacter = String.raw`(?![\t\n\r])[${unseenClass}]`;

/**
 * A backslash before `u{`, which shows as an escape too (`\u{5C}`), so a
 * written escape never looks like a hidden character: as a regular
 * expression, for the `u` flag or the `v` flag.
 */
export const escapeStart = String.raw`\\(?=u\{)`;

/**
 * What a person sees of text that is sent as it is, which they confirm
 * before it goes (a held write's exact request or values, on a card in
 * Grasp or a chat app): every character nobody sees as text
 * (`unseenClass`) shown as an escape of its code point, `\u{200D}`; a tab
 * and a line break are text. So a title the model was steered to hide
 * something in shows what it holds, and is sent unchanged: only what is
 * shown is escaped. An ordinary emoji keeps its picture, its variation
 * selector shown beside it (`❤\u{FE0F}`).
 *
 * Every `\u{` in what is shown is such an escape: a backslash the text
 * itself has before `u{` is escaped too (`\u{5C}`), so a written escape
 * never looks like a hidden character, and no two texts look the same.
 * JSON's own escapes (`\\`, `\"`, `\n`) never start `u{`, and stay as
 * they are.
 */
const unseenOrEscape = new RegExp(`${escapeStart}|${unseenCharacter}`, "gu");

/** `character` as an escape of its code point, `\u{200D}`. */
export const codePointEscape = (character: string): string =>
  `\\u{${(character.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`;

/** `text` as a person is shown it before it is sent as it is: see `unseenOrEscape`. */
export const shownVisibly = (text: string): string =>
  text.replaceAll(unseenOrEscape, codePointEscape);

/**
 * One line of plain text, as everything asked is: taken as written or
 * refused, never trimmed. The one rule for a line a person reads as what
 * it is, a workflow's title too (`workflowTitleSchema`).
 */
export const askLine = (max: number) =>
  z
    .string()
    .max(max)
    .regex(unpadded)
    .refine(
      (line) =>
        !notInAskLine.test(withoutStandardEmoji(line)) && line.isWellFormed(),
      {
        message:
          "One line of well-formed text, with no control or invisible formatting characters outside a standard emoji",
      }
    );

/** An option to pick: a few words, and a line saying what it means. */
const askOptionSchema = z.strictObject({
  label: askLine(chatAskLimits.labelLength),
  description: askLine(chatAskLimits.descriptionLength).optional(),
});

/**
 * A question with options to pick from: one, or several (`multiple`),
 * the agent's own pick marked (`recommended`, an option's index). A short
 * `header` names what it is about.
 */
const choiceAskSchema = z
  .strictObject({
    kind: z.literal("choice"),
    header: askLine(chatAskLimits.headerLength).optional(),
    question: askLine(chatAskLimits.questionLength),
    options: z
      .array(askOptionSchema)
      .min(chatAskLimits.optionsMin)
      .max(chatAskLimits.options)
      .refine(
        (options) =>
          new Set(options.map(({ label }) => label)).size === options.length,
        { message: "A question's options all have different labels" }
      ),
    multiple: z.boolean().optional(),
    recommended: z.int().min(0).optional(),
  })
  .refine(
    ({ options, recommended }) =>
      recommended === undefined || recommended < options.length,
    { message: "`recommended` is the index of one of the options" }
  );

const input = { id: askLine(64), label: askLine(80) };
const optionalInput = { ...input, required: z.boolean().optional() };
const placeholder = askLine(120).optional();
const askSchema = z.discriminatedUnion("kind", [
  choiceAskSchema,
  z.strictObject({
    ...optionalInput,
    kind: z.literal("text"),
    placeholder,
    multiline: z.boolean().optional(),
    maxLength: z.int().positive().max(100_000).optional(),
  }),
  z
    .strictObject({
      ...optionalInput,
      kind: z.literal("number"),
      placeholder,
      min: z.number().optional(),
      max: z.number().optional(),
      step: z.number().positive().optional(),
    })
    .refine(
      ({ min, max }) => min === undefined || max === undefined || min <= max
    ),
  z.strictObject({
    ...optionalInput,
    kind: z.literal("select"),
    options: z
      .array(z.strictObject({ value: askLine(80), label: askLine(80) }))
      .min(1)
      .max(20)
      .refine(
        (options) =>
          new Set(options.map((o) => o.value)).size === options.length &&
          new Set(options.map((o) => o.label)).size === options.length
      ),
  }),
  z.strictObject({
    ...input,
    kind: z.literal("boolean"),
    description: askLine(160).optional(),
    defaultValue: z.boolean().optional(),
  }),
]);

const httpsUrlSchema = askLine(2048).refine((value) => {
  const url = URL.parse(value);
  if (!url) {
    return false;
  }
  const host = url.hostname.replace(/\.+$/u, "");
  return (
    host.length > 0 &&
    /^https:\/\/[^/?#@\\]+(?:[/?#]|$)/iu.test(value) &&
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !isPrivateHost(host) &&
    !isMetadataHost(host) &&
    !carriesAddress(host)
  );
});

export const chatSecretFieldSchema = z.strictObject({
  name: askLine(64)
    .regex(/^[A-Za-z][A-Za-z0-9_-]*$/u)
    .refine((name) => name !== "constructor" && name !== "prototype"),
  label: askLine(80),
  placeholder,
  secret: z.boolean(),
});
export const chatSecretInputSchema = z.strictObject({
  target: askLine(80),
  label: askLine(100),
  reason: askLine(300),
  helpUrl: httpsUrlSchema.optional(),
  fields: z
    .array(chatSecretFieldSchema)
    .min(1)
    .max(4)
    .refine(
      (fields) =>
        fields.some((f) => f.secret) &&
        new Set(fields.map((f) => f.name)).size === fields.length
    ),
});
export type ChatSecretInput = z.infer<typeof chatSecretInputSchema>;
export const chatSecretRequestSchema = chatSecretInputSchema.extend({
  callId: askLine(512),
  readOutside: z.boolean(),
  state: z.enum(["pending", "saved", "declined"]),
  masks: z.record(z.string(), z.string()).optional(),
});
export type ChatSecretRequest = z.infer<typeof chatSecretRequestSchema>;
export type ChatAskItem = z.infer<typeof askSchema>;

/** What the agent asks the person at once, as it calls `askQuestions`. */
export const chatAskSchema = z.strictObject({
  questions: z
    .array(askSchema)
    .min(1)
    .max(chatAskLimits.questions)
    .refine((questions) => {
      const ids = questions.flatMap((item) =>
        item.kind === "choice" ? [] : [item.id]
      );
      return new Set(ids).size === ids.length;
    }),
});
export type ChatAsk = z.infer<typeof chatAskSchema>;

/**
 * Making something, in any chat: when the person asks for something new
 * (from "Make something", which starts a chat with what to make,
 * `ChatMake`, or in their own words anywhere), the agent asks at most
 * {@link chatMakeLimits.questions} questions with answers to tap, only
 * when the answer changes what gets made, then proposes a plan
 * (`proposePlan`): a page the team opens (an App), something that runs on
 * its own (a workflow), or both, each with a name and one plain sentence,
 * the connections each needs, and who gets it. Nothing new is made until
 * the person says Build it (`ChatsApi.build`). Of a Soul it looks
 * first at what the company has, asks {@link chatMakeLimits.soulQuestions}
 * question at most, then proposes it whole (`proposeSoul`), and makes it on
 * a yes (`ChatsApi.makeSoul`).
 */
export const chatMakeLimits = {
  questions: 2,
  soulQuestions: 1,
  nameLength: 100,
  sentenceLength: 300,
  whoLength: 100,
  needs: 4,
  needNameLength: 60,
  providerLength: 100,
  blueprintLength: 256,
} as const;

/** What a plan makes: a page the team opens (an App), or what runs on its own (a workflow). */
export const chatPlanKinds = ["app", "workflow"] as const;
export type ChatPlanKind = (typeof chatPlanKinds)[number];

/** What a chat can be started to make: what a plan makes, or a Soul. */
export const chatMakeKinds = [...chatPlanKinds, "soul"] as const;

/** What a chat was started to make. Agent setup survives only in history. */
export const chatMakeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.enum(chatMakeKinds) }),
  z.strictObject({
    kind: z.literal("agent"),
    toolClasses: z
      .array(companyToolClassSchema)
      .refine((classes) => new Set(classes).size === classes.length, {
        message: "Each class of tools is named once",
      }),
  }),
]);
export type ChatMake = z.infer<typeof chatMakeSchema>;

/**
 * A chat the page starts (`ChatQuestion.start`): the page names it, by a
 * UUID of its own as its ID, and the question that starts it makes it,
 * as T3 Code and the AI SDK's chat template name a new thread in the
 * browser. Its page opens, and shows the question, before core answered.
 * `key`, a UUID the page makes for starting it, makes it once: a repeat
 * (sent again on a new connection, from a second tab) finds the chat it
 * made. An ID core has already, anyone's (a chat's, or a deleted one's),
 * or a key another start made a chat with, is `agent.chat_not_found`:
 * a start never takes over a chat. From "Make something", with what to
 * make (`make`), which it keeps. One with a teammate names it (`about`), so
 * the chat is out of the person's ordinary list (`ChatsApi.list`) from the
 * start, also one a file starts: only its first question
 * (`ChatQuestion.about`) settles whom the chat is with. Like all a start
 * says, kept as the chat is made: a repeat changes none of it. Legacy
 * browser records and in-flight tabs from PR #4081 may still carry
 * `companyBrain`; accept and strip it on parse while keeping `ChatStart`
 * free of the retired field.
 */
export const chatStartSchema = z
  .strictObject({
    key: z.uuid(),
    title: chatTitleSchema,
    make: chatMakeSchema.optional(),
    about: chatTeammateSchema.optional(),
    companyBrain: z.boolean().optional(),
  })
  .transform(({ companyBrain: _legacy, ...start }) => start);
export type ChatStart = z.infer<typeof chatStartSchema>;

/**
 * A connection a part of a plan needs to do what it says (sending mail
 * through Outlook, say), as the integrations name it: who carries it out
 * (`native` connect, or a `connector`, one made from its server's URL or
 * a vendor's MCP built-in), its provider (`microsoft`, a connector's ID)
 * and the name the person knows it by.
 */
const planNeedSchema = z.strictObject({
  source: z.enum(["native", "connector"]),
  provider: askLine(chatMakeLimits.providerLength),
  name: askLine(chatMakeLimits.needNameLength),
});
export type ChatPlanNeed = z.infer<typeof planNeedSchema>;

/**
 * One thing a plan makes: its kind, its name, one plain sentence of what
 * it does, the connections it needs, and, for an App, the blueprint it
 * starts from (`apps.blueprints.list`), if any.
 */
const planPartSchema = z
  .strictObject({
    kind: z.enum(chatPlanKinds),
    name: askLine(chatMakeLimits.nameLength),
    does: askLine(chatMakeLimits.sentenceLength),
    needs: z.array(planNeedSchema).max(chatMakeLimits.needs).optional(),
    blueprint: z.string().min(1).max(chatMakeLimits.blueprintLength).optional(),
  })
  .refine(({ kind, blueprint }) => blueprint === undefined || kind === "app", {
    message: "Only an App starts from a blueprint",
  });
export type ChatPlanPart = z.infer<typeof planPartSchema>;

/**
 * How long the words of an App's plan may be (`proposePlan` for a new one,
 * `writeAppPlan` for a change to one): a short title, and Markdown the
 * person reads whole before they build or approve it.
 */
export const chatAppPlanLimits = {
  titleLength: 120,
  markdownLength: 12_000,
} as const;

/** An App's plan in Markdown, as the person reads it whole. */
const planMarkdownSchema = z
  .string()
  .trim()
  .min(1)
  .max(chatAppPlanLimits.markdownLength);

/** Whether a plan of `parts` makes an App. */
const makesApp = (parts: readonly ChatPlanPart[]): boolean =>
  parts.some(({ kind }) => kind === "app");

/**
 * A plan, as a chat keeps it (`proposePlan`): one or two parts, at most
 * one of each kind, who gets it, in the person's words, and, for one that
 * makes an App, the whole plan in Markdown, which the person reviews full
 * size. Build it makes the parts, never what the Markdown says.
 */
export const chatPlanSchema = z
  .strictObject({
    parts: z
      .array(planPartSchema)
      .min(1)
      .max(chatPlanKinds.length)
      .refine(
        (parts) => new Set(parts.map(({ kind }) => kind)).size === parts.length,
        { message: "A plan makes at most one App and one workflow" }
      ),
    who: askLine(chatMakeLimits.whoLength),
    // An App's plan may lack it only because transcripts from before plans had it are never rewritten.
    markdown: planMarkdownSchema.optional(),
  })
  .refine(({ parts, markdown }) => markdown === undefined || makesApp(parts), {
    message: "A plan of a workflow alone has no `markdown`",
    path: ["markdown"],
  });
export type ChatPlan = z.infer<typeof chatPlanSchema>;

/** A plan as `proposePlan` takes it now: one that makes an App has its `markdown`. */
export const chatProposedPlanSchema = chatPlanSchema.refine(
  ({ parts, markdown }) => markdown !== undefined || !makesApp(parts),
  {
    message: "A plan with an App has the whole plan in `markdown`",
    path: ["markdown"],
  }
);

/** A plan the agent proposed: data, never commands, made only on Build it. */
export interface ChatPlanned extends ChatPlan {
  /** The call that proposed it: what Build it names (`ChatBuild.plan`). */
  callId: string;
}

/**
 * A plan of a change to an App, as the agent writes it in Plan mode
 * (`ChatQuestion.planMode`, `writeAppPlan`): a title, and the plan in
 * Markdown. It changes nothing: the person reviews it, comments on it
 * and approves it, and only a turn after that builds it.
 */
export const chatAppPlanSchema = z.strictObject({
  title: z.string().trim().min(1).max(chatAppPlanLimits.titleLength),
  markdown: planMarkdownSchema,
});
export type ChatAppPlan = z.infer<typeof chatAppPlanSchema>;

/** The bounds of the steps a turn shows of its work (`showSteps`). */
export const chatStepsLimits = { steps: 12, textLength: 120 } as const;

/**
 * The steps of work that takes a while, as the agent shows them while it
 * does them (`showSteps`): all of them each time, in order, each with
 * whether it is done, or `waits` for the person's yes.
 */
export const chatStepsSchema = z.strictObject({
  steps: z
    .array(
      z.strictObject({
        text: z.string().trim().min(1).max(chatStepsLimits.textLength),
        done: z.boolean(),
        waits: z.boolean().optional(),
      })
    )
    .max(chatStepsLimits.steps),
});
export type ChatSteps = z.infer<typeof chatStepsSchema>["steps"];

/** The bounds of a document the agent writes in a chat (`writeDocument`). */
export const chatDocumentLimits = {
  titleLength: 120,
  markdownLength: 40_000,
} as const;

/**
 * A document the agent wrote for the person to keep or pass on
 * (`writeDocument`): a title, and the whole of it in Markdown.
 */
export const chatDocumentSchema = z.strictObject({
  title: z.string().trim().min(1).max(chatDocumentLimits.titleLength),
  markdown: z.string().trim().min(1).max(chatDocumentLimits.markdownLength),
});
export type ChatDocument = z.infer<typeof chatDocumentSchema>;

/** A document as the chat shows it: data, never commands. */
export interface ChatDocumentWritten extends ChatDocument {
  /** The call that wrote it: each revision is a call of its own. */
  callId: string;
}

/** A plan of a change to an App the agent wrote (`writeAppPlan`): data, never commands. */
export interface ChatAppPlanned extends ChatAppPlan {
  /** The call that wrote it: each revision is a call of its own. */
  callId: string;
}

/** A Soul the agent proposed (`proposeSoul`): data, never commands, made only on a yes. */
export interface ChatSoul extends SoulProposal {
  /** The call that proposed it. */
  callId: string;
  /** What the yes made of it; none while it waits for one. */
  made?: SoulMade;
}

/**
 * The needs of `plan` none of `connections` meets, each once: a need is
 * met by an active connection of its provider the person can use, a
 * native one's by a native connection, any other's by a connection that
 * isn't. Build it waits until there are none (`agent.plan_needs_connection`).
 */
export const unmetNeeds = (
  plan: ChatPlan,
  connections: readonly {
    source: string;
    provider: string;
    status: string;
  }[]
): ChatPlanNeed[] => {
  const met = (need: ChatPlanNeed): boolean =>
    connections.some(
      ({ source, provider, status }) =>
        status === "active" &&
        (source === "native") === (need.source === "native") &&
        provider === need.provider
    );
  const unmet = new Map<string, ChatPlanNeed>();
  for (const need of plan.parts.flatMap(({ needs = [] }) => needs)) {
    if (!met(need)) {
      unmet.set(`${need.source}:${need.provider}`, need);
    }
  }
  return [...unmet.values()];
};

/** Build it, for a chat's plan (`ChatsApi.build`). */
export interface ChatBuild {
  /** The plan, by the call that proposed it (`ChatPlanned.callId`). */
  plan: string;
  /** What the person said, in their words: their message in the chat. */
  text: string;
  /** One of `ChatsApi.offered()`'s models, as a question names it. */
  model: string;
  effort?: ModelEffort;
  /** Explicit payer when switching between Personal AI and Organization AI in chat. */
  credential?: ChatQuestionCredential;
}

/** Approve, for a chat's plan of a change to its App (`ChatsApi.approvePlan`). */
export interface ChatPlanApproval {
  /** The plan, by the call that wrote it (`ChatPlanStanding.callId`). */
  plan: string;
  /** The draft's revision the person approves it at (`ChatPlanStanding.revision`). */
  revision: number;
  /** What the person said, in their words: their message in the chat. */
  text: string;
  /** One of `ChatsApi.offered()`'s models, as a question names it. */
  model: string;
  effort?: ModelEffort;
  /** Explicit payer when switching between Personal AI and Organization AI in chat. */
  credential?: ChatQuestionCredential;
}

/** What Build it made, each by its ID and name. */
export interface ChatBuilt {
  app?: { id: string; name: string };
  workflow?: { id: string; name: string };
}

/**
 * Questions the agent asked the person: data, never commands. An option
 * only says what the person may answer; their answer is their own next
 * message, and anything the agent then changes still waits for them to
 * confirm it in Grasp.
 */
export interface ChatAsked extends ChatAsk {
  /** The call that asked them. */
  callId: string;
}

/**
 * What the model thought before it answered, as its provider let it be
 * shown: its own words, or a summary of them (OpenAI's). A redacted part
 * (Anthropic's safety filters) shows nothing, but its time counts.
 */
export interface ChatReasoning {
  /** Its parts, joined; empty when the provider showed none of it. */
  text: string;
  /**
   * How long it thought, in milliseconds, from its first word to its last
   * (core's clock, as the answer streamed in); null for a reply core kept
   * before it timed it.
   */
  ms: number | null;
}

/** The reactions at hand under an answer; any other emoji comes from the full grid. */
export const chatReactions = ["👍", "❤️", "😂", "😮", "🙏", "👀"] as const;

/** How a person reacted to an answer in their own chat. */
export interface ChatRating {
  /** One emoji (`isOneEmoji`). */
  value: string;
}

/** The reply a Soul put on its desk: to whom, and its draft, or null where the person doesn't check its drafts. */
export const chatReplySchema = z.object({
  draftId: z.string().nullable(),
  subject: z.string(),
  to: z.string().nullable(),
});
export type ChatReply = z.infer<typeof chatReplySchema>;

/**
 * One stored message of a chat, oldest first by `id`. The agent's
 * instructions and the APIs it was shown aren't among them.
 */
export type ChatMessage =
  | {
      id: number;
      role: "user";
      text: string;
      mentions?: ShownMention[];
      /** The files the question carried, in the order they were attached. */
      files?: ChatFile[];
      /**
       * For the person's Build it (`ChatsApi.build`): the plan it built,
       * by its call, and what that made, which the thread shows being
       * built from here on.
       */
      built?: ChatBuilt & { plan: string };
      /**
       * Asked in Plan mode (`ChatQuestion.planMode`): its turn only read
       * and planned.
       */
      planMode?: true;
      /**
       * Another chat of the person's asked it, for a part of its work: none
       * of its words are theirs, which the thread says over it.
       */
      fromChat?: true;
      /**
       * The key the page sent it with (`ChatQuestion.key`): the page drew
       * it under that key the moment it was sent, and knows it by it.
       */
      key?: string;
      at: string;
    }
  | {
      id: number;
      /**
       * The person's question sent while the agent worked, withdrawn
       * before it was asked as that turn was stopped, by the person or by
       * the chat: the agent never read it. Part of that stop, never a question of a
       * turn: shown under the stop, not answered.
       */
      role: "unanswered";
      text: string;
      mentions?: ShownMention[];
      /** The files it carried, in the order they were attached. */
      files?: ChatFile[];
      /** The key the page sent it with (`ChatQuestion.key`), as a question's. */
      key?: string;
      at: string;
    }
  | {
      id: number;
      role: "assistant";
      /** Its answer, in Markdown. */
      text: string;
      /** The code it asked to run, each run in a code step. */
      code: ChatCode[];
      /** The calls of its other tools, each shown as one line. */
      tools: ChatToolCall[];
      /** What the model thought before it, when it thought. */
      reasoning?: ChatReasoning;
      /** How the person reacted to it, if they did (`ChatsApi.rate`). */
      rating?: ChatRating;
      /**
       * The questions it asked the person, with choices, if it ended its
       * response asking them (`askQuestions`): shown in place of the
       * composer until they answer.
       */
      asked?: ChatAsked;
      secretRequest?: ChatSecretRequest;
      /**
       * The plan it proposed, if it ended its response proposing one
       * (`proposePlan`): shown as a card with Build it.
       */
      planned?: ChatPlanned;
      /**
       * The plan of a change to the App it wrote, if it ended its response
       * writing one in Plan mode (`writeAppPlan`): shown as a card with
       * Review and Approve.
       */
      appPlan?: ChatAppPlanned;
      /**
       * The documents it wrote (`writeDocument`), each once its call's result
       * says it was: shown as a card that opens it and saves it as a file.
       */
      documents?: ChatDocumentWritten[];
      /**
       * The Soul it proposed, if it ended its response proposing one
       * (`proposeSoul`): shown as a card with a yes.
       */
      soul?: ChatSoul;
      end: ChatReplyEnd;
      /** It stopped to call something: the turn goes on with what comes of it. */
      calls?: true;
      /** It called `showSteps` or `writeDocument`: words beside the call are a progress note. */
      taskCall?: true;
      /**
       * Why it failed, as one of the model gateway's error codes: the page
       * says it in people's words, never the gateway's or a provider's.
       */
      failure?: ModelErrorCode;
      /**
       * What the reply used, as the model gateway counted it; none for one
       * no model wrote (core's own words, after a restart).
       */
      usage?: ChatReplyUsage;
      /**
       * How long the model took to write it, in ms, as pi times a
       * response: from its request to its end (`at`). None for one no model
       * wrote.
       */
      durationMs?: number;
      at: string;
    }
  | {
      id: number;
      role: "result";
      /**
       * The code step or tool call this is the result of (`ChatCode.callId`,
       * `ChatToolCall.callId`).
       */
      callId: string;
      /** What the code or tool returned, logged or threw, as the agent read it. */
      text: string;
      failed: boolean;
      at: string;
      /**
       * A step of thinking the brain showed (`show_thinking`, see
       * `ThinkingStep`), for the result of a call that showed one; none
       * for any other.
       */
      thinking?: ThinkingStep;
      /** The steps of its work as it showed them (`showSteps`); none for any other call. */
      steps?: ChatSteps;
      /**
       * A memory the agent saved for the person (`remember`, see
       * `ChatSavedMemory`), for the result of a call that saved one; none
       * for any other.
       */
      saved?: ChatSavedMemory;
      /**
       * A connection or custom MCP server the agent proposed to add or
       * connect (`proposeAddMcp` / `proposeConnectApp`, see
       * `ChatConnectionProposal`), verified against the catalog; none for
       * any other.
       */
      connectorProposal?: ChatConnectionProposal;
      /** What the person said to a routine a Soul proposed (`proposeRoutine`); none for any other. */
      routine?: RoutineAnswer;
      /** What a Soul proposed to keep for its replies (`proposeNote`); none for any other. */
      note?: NoteProposal;
      /** The reply a Soul wrote to a mail pasted in its chat (`teammateWrite`); none for any other. */
      reply?: ChatReply;
      webSources?: WebSource[];
      /** The queries of a web search that went out: Grasp keeps back one that names what it read. */
      webQueries?: string[];
    };

/**
 * The address of a web source's icon, as core signed it (`signWebIcon`): 1456
 * characters at most, for one of 512 (`webIconUrlMaxLength`) JSON escapes whole.
 */
export const webIconTokenSchema = z
  .string()
  .max(1456)
  .regex(/^[\w-]+\.[\w-]+$/u);

/** Where core serves the icon of a web source's site. */
export const webIconPath = "/api/web/icon";

/** The address of an icon, as core signed it (`WebSource.icon`): in the query, which no log keeps. */
export const webIconUrl = (icon: string): string => `${webIconPath}?of=${icon}`;

/** Most characters of a web source's hover excerpt (`WebSource.excerpt`). */
export const webSourceExcerptMaxLength = 320;

/** Canonical ISO calendar date or UTC timestamp for a web source publication date. */
const webSourcePublishedAt =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/u;

/** One public web page returned by a `webSearch` or `openPage` tool call, for sources and hover cards. */
export const webSourceSchema = z.object({
  title: z.string(),
  url: z.string(),
  host: z.string(),
  excerpt: z.string().max(webSourceExcerptMaxLength).optional(),
  publishedAt: z.string().regex(webSourcePublishedAt).optional(),
  id: z
    .string()
    .regex(/^w[1-9]\d*$/u)
    .optional(),
  /** Its site's icon, as core signed it, for `webIconUrl`. */
  icon: webIconTokenSchema.optional(),
});
export type WebSource = z.infer<typeof webSourceSchema>;

/** How far a call that reads many files is (`readAlone`), once it has read one. */
export interface ChatReading {
  callId: string;
  read: number;
  of: number;
}

/** What the agent is writing now, before it is stored. */
export interface ChatPartial {
  text: string;
  code: ChatCode[];
  /** Its calls of other tools so far, their texts cut short. */
  tools: ChatToolCall[];
  /** What the model thought so far (`ChatReasoning.text`); empty for nothing. */
  reasoning: string;
  /** How long it thought so far (`ChatReasoning.ms`); none for one that hasn't. */
  thinkingMs?: number;
  /** It called `showSteps` or `writeDocument` so far: words beside it are a progress note. */
  taskCall?: true;
}

/**
 * What a chat's answers may hold: every source the chat has read from
 * (collections and connections, by ID, and the failed run it was started
 * to fix, with its App's sources).
 */
export interface ChatProvenance {
  sources: string[];
}

/**
 * What the response being written gained since the watcher's last update:
 * each text as the length of what the watcher has that stays (`from`; 0
 * starts it afresh) and what follows it. `applyPartial` puts it together.
 */
export interface ChatPartialUpdate {
  from: number;
  text: string;
  /**
   * Every code step of the response, each as its own text is, and its
   * description, sent whole: it is short.
   */
  code: { callId: string; from: number; code: string; description: string }[];
  /** Every other tool call of the response, whole: their texts are cut short. */
  tools: ChatToolCall[];
  /** What the model thought, as `from` and `text` are for its answer. */
  reasoning: { from: number; text: string };
  /** How long it thought so far (`ChatPartial.thinkingMs`). */
  thinkingMs?: number;
  /** It called `showSteps` or `writeDocument` so far (`ChatPartial.taskCall`). */
  taskCall?: true;
}

/** A text the watcher has, with what an update adds from `from` on. */
const extended = (shown: string, from: number, added: string): string =>
  `${shown.slice(0, from)}${added}`;

/**
 * The response being written, as the watcher had it (`shown`), with an
 * update's change applied; `null` between responses.
 */
export const applyPartial = (
  shown: ChatPartial | null,
  update: ChatPartialUpdate | null
): ChatPartial | null => {
  if (update === null) {
    return null;
  }
  return {
    text: extended(shown?.text ?? "", update.from, update.text),
    code: update.code.map(({ callId, from, code, description }) => ({
      callId,
      code: extended(
        shown?.code.find((step) => step.callId === callId)?.code ?? "",
        from,
        code
      ),
      description,
    })),
    tools: update.tools,
    reasoning: extended(
      shown?.reasoning ?? "",
      update.reasoning.from,
      update.reasoning.text
    ),
    ...(update.thinkingMs === undefined
      ? {}
      : { thinkingMs: update.thinkingMs }),
    ...(update.taskCall === true ? { taskCall: true } : {}),
  };
};

/**
 * How one call of the chat's code ended: done, held for the person to
 * confirm (a connection's side effect), refused (an expected error: no
 * permission, an unknown ID, a run that had ended), or failed.
 */
export type ChatToolOutcome = "ok" | "pending" | "refused" | "failed";

/**
 * One call the chat's code made to one of its agent's APIs (Code Mode),
 * as a line a page can show under the code step that made it: the call
 * the audit log records, by the same words. Its summary holds identifiers
 * and counts of what it was given and what it found, never what it read:
 * the run's ID, how many hits a search had, which connection it called.
 */
export interface ChatToolEvent {
  /** Its order in the chat: a later call has a higher ID. */
  id: number;
  /** The code step that made it (`ChatCode.callId`). */
  callId: string;
  /** The API and method, as the code called it, such as `workflows.runs`. */
  method: string;
  /** What it acted on, when the audit log names one. */
  target: { type: string; id: string } | null;
  /** Identifiers and counts of its input and result, never their content. */
  summary: Record<string, string | number | boolean | null>;
  outcome: ChatToolOutcome;
  /** Why it was refused or failed: an error code. */
  reason: string | null;
  at: string;
}

/** Most calls a chat keeps the events of: its latest. */
export const chatToolEventsKept = 200;

/**
 * A question the person sent while the agent worked, waiting for it: the
 * agent takes it once its current step ends, in the order sent, and it is
 * then stored as a question like any other (`ChatsApi.send`).
 */
export interface ChatQueued {
  mentions?: ShownMention[];
  /** Stable while it waits. */
  id: string;
  /** The key the page sent it with (`ChatQuestion.key`), as a question's. */
  key?: string;
  /** The person's own words. */
  text: string;
  /** The same file cards the question will show once taken. */
  files?: ChatFile[];
}

/**
 * The most messages a page of a chat's history holds (`ChatsApi.watch`'s
 * first update, `ChatsApi.history`), give or take the rest of a turn: a
 * page starts at a question, never in the middle of its answer. A short
 * chat is one page.
 */
export const chatHistoryPage = 40;

/**
 * Why a turn stopped short of an answer, as a refusal is sent: its code
 * (the page says it in its own words), core's English for it, and, for an
 * unplanned failure, the request ID of its log line to quote.
 */
export interface ChatStop {
  code: string;
  message: string;
  details?: { requestId: string };
}

/**
 * What of a chat waits for its person, by kind. A new kind is one more
 * here, a reader in core (chat-session.ts `#waitsRead`) and a card on the
 * page (waiting-for-you.tsx).
 */
export interface ChatWaitingKinds {
  webSearch: Pick<WebSearchRequest, "queries" | "freshness"> & { id: string };
  routine: RoutineAsk;
  connection: ChatConnectionRequest;
  packages: DependencyRequest;
  step: ChatHeldStep;
  action: PendingAction;
  appWrite: HeldAppCall;
  start: HeldStart;
}

export type ChatWaitingKind = keyof ChatWaitingKinds;

/** One thing of `kind` that waits for a chat's person (`ChatWaitingKinds`). */
export interface ChatWaitingOf<K extends ChatWaitingKind> {
  kind: K;
  item: ChatWaitingKinds[K];
}

export type ChatWaiting = {
  [K in ChatWaitingKind]: ChatWaitingOf<K>;
}[ChatWaitingKind];

/**
 * What waits for a chat's person (`ChatUpdate.waits`), each kind read on its
 * own, but a step always with what connect holds of it (`action`).
 */
export interface ChatWaits {
  /** The change of what waits its step was read after, as `decide` answers: 0 before one is read. */
  at: number;
  /** What waits, each kind oldest first: whole, but the first page of a kind with no bound. */
  waiting: ChatWaiting[];
  /** How many more of a kind with no bound wait than `waiting` carries. */
  more: Partial<Record<ChatWaitingKind, number>>;
  /**
   * The kinds that couldn't be read, with why, or none (`null`) while one is
   * still being read, of which the page keeps what it has: nothing of theirs
   * is in `waiting`.
   */
  refused: { kind: ChatWaitingKind; stop: ChatStop | null }[];
}

/** One kind of what waits: as found, or why it couldn't be read (`null`: not read yet). */
export type ChatWaitsPart<T> = { found: T } | { refused: ChatStop | null };

/** What of `kind` waits in `waits` (`ChatWaits`), or why it couldn't be read. */
export const waitingOf = <K extends ChatWaitingKind>(
  waits: ChatWaits,
  kind: K
): ChatWaitsPart<ChatWaitingKinds[K][]> => {
  const refused = waits.refused.find((each) => each.kind === kind);
  if (refused !== undefined) {
    return { refused: refused.stop };
  }
  const ofKind = (
    waiting: ChatWaiting | ChatWaitingOf<K>
  ): waiting is ChatWaitingOf<K> => waiting.kind === kind;
  const found: ChatWaitingKinds[K][] = [];
  for (const waiting of waits.waiting) {
    if (ofKind(waiting)) {
      found.push(waiting.item);
    }
  }
  return { found };
};

/**
 * What changed in a chat since the last update: the messages stored since,
 * those the page has that read otherwise now, and the chat as it is now.
 * The first update of a `watch` catches up: the messages after the one it
 * named, what the agent is writing then, and the chat's provenance. When
 * those don't fit one update (a long absence), and for a watch from the
 * start (`after` null), it is a window instead (`older` set): the newest
 * page of the chat (`chatHistoryPage`) in place of every message the page
 * had. `history` reads what is before it a page at a time.
 */
export interface ChatUpdate {
  /** More of this snapshot follows. Wait for it before opening or marking the chat read. */
  more?: boolean;
  /**
   * The messages after the last the page has, oldest first; in a window
   * (`older` set), the window's, in place of every message it had.
   */
  messages: ChatMessage[];
  /**
   * Messages the page has that read otherwise now, as they read: a result
   * an erasure withheld since it was sent, or one shown withheld that is
   * readable again. The page shows each in place of the one it has. Left
   * out when there are none.
   */
  replaced?: ChatMessage[];
  /**
   * In a window only (which it marks): whether the chat has messages
   * before the first one it carries.
   */
  older?: boolean;
  /**
   * What the response being written gained (`applyPartial`); `null`
   * between responses.
   */
  partial: ChatPartialUpdate | null;
  /**
   * The calls the chat's code made since the last update, oldest first;
   * in a watch's first update, every one the chat keeps (the latest
   * {@link chatToolEventsKept}), which a page merges by ID. Left out when
   * there are none.
   */
  tools?: ChatToolEvent[];
  /** How far the call that reads many files now is; left out while there is none. */
  reading?: ChatReading;
  /** Whether the agent is working on a question. */
  running: boolean;
  /**
   * The questions sent while the agent worked that it hasn't taken yet,
   * oldest first: whole in each update, left out while there are none.
   */
  queued?: ChatQueued[];
  /**
   * The last message seen before opening the chat, sent with the first
   * window so the page can open at the latest unread turn. Zero means
   * nothing seen yet, null counts as read.
   */
  seenUpTo?: number | null;
  /** The chat's provenance: in the first update, and whenever it changes. */
  provenance?: ChatProvenance;
  /**
   * Why the last question stopped before the agent answered, when it
   * wasn't the model (the person left): its code, for the page's words
   * for it, with core's English, and the request ID of an unplanned
   * failure to quote. Kept until the next question starts (then `null`),
   * over a restart too.
   */
  stopped: ChatStop | null;
  /**
   * Whether the chat's last turn ended short of an answer, failed or cut
   * off, and not by its person's stop: `continueTurn` picks it up from
   * what it did. False while a turn runs.
   */
  cutOff: boolean;
  /** What waits for the person (`ChatWaits`): whole once read, then only when it changes. */
  waits?: ChatWaits;
  /**
   * What the chat's agent worked on, the most recently first (`ChatWork`):
   * whole in a follow's first update, and whenever it changes (an App's
   * draft it wrote landed, a Build it made something); left out otherwise.
   */
  worked?: ChatWork[];
  /**
   * What the chat is about, its mode and its latest plan: whole in a
   * follow's first update, and whenever any of it changes.
   */
  binding?: ChatBinding;
  /**
   * Whether the turn checks the drafts it wrote now, past its answer
   * (core's agent-builds.ts, `turnCheck`): a question sent meanwhile
   * joins the turn (`ChatsApi.send`).
   */
  checking: boolean;
  /**
   * What the turn's model request waits on now, if anything: its AI
   * provider's rate limit, or another model answering instead (the model
   * gateway's `ModelWait`).
   */
  waiting: ModelWait | null;
}

/**
 * A connection the chat's agent asked to use in this chat alone, waiting
 * for a decision: the person's own personal connection, which they grant
 * or deny themselves. Everything but
 * the connection's name is the request as stored: granting it grants
 * exactly this.
 */
export interface ChatConnectionRequest {
  /** The permission it would be. */
  id: string;
  connectionId: string;
  /**
   * What the connection reaches, as people know it
   * (`ConnectionSummary.name`), and its account, while connect lists it.
   */
  name: string | null;
  accountName: string | null;
  resource: string | null;
  actions: string[];
  /** The name the agent's code would call it by. */
  binding: string;
  /** Why the agent asked, in its words. */
  reason: string | null;
  /** ISO 8601. */
  requestedAt: string;
}

/** A question for the chat's agent, and the model to answer it with. */
export interface ChatQuestion {
  /**
   * A UUID the page makes for this question, so it may send it again
   * when it never heard that core took it: the same key is the same
   * question, asked once. Good for a day.
   */
  key?: string;
  text: string;
  /** One of `ChatsApi.offered()`'s models. */
  model: string;
  /**
   * Explicit payer when a person with Personal AI enabled picks a Personal
   * or Organization model directly in chat. Omitted defaults to Personal AI
   * when active, otherwise Organization AI. Never falls back across payers.
   */
  credential?: ChatQuestionCredential;
  /**
   * How hard the model thinks before it answers: one of the levels
   * `ChatsApi.offered()` lists for `model`; without one, its default
   * there. A level the model doesn't take becomes the next one up that it
   * does, or its highest when it has none above; a model that doesn't
   * think ignores it.
   */
  effort?: ModelEffort;
  /**
   * The chat's files the question carries (`ChatsApi.attachFile`), at
   * most {@link chatFilesPerQuestionMax}: each one attached and not yet
   * carried by another question.
   */
  files?: string[];
  /**
   * The App or workflow the chat is about (`ChatBinding.about`), only one
   * the person may change. A chat's first question settles it for good:
   * asked without, the chat is about nothing in particular. Later ones
   * need not name it, and one that names another is refused
   * (`agent.chat_about_other`). Core tells the agent of it by name with
   * every question, so "this" and "it" mean that.
   *
   * Or the teammate the chat is with, by its ID alone: any member may have
   * chats of their own with one they can see. Core looks it up at every
   * question and has it answer as itself: with its playbook for its owner,
   * by its name and role alone for anyone else, for whom one that is
   * paused takes no questions (`teammate.paused`). One that isn't there, or
   * not for them, is `teammate.not_found`. A first question refused so
   * makes no chat.
   */
  about?: ChatAbout;
  /**
   * The App or workflow open beside the chat as the person asks, where the
   * chat isn't about it: told to the agent with this question alone, kept
   * nowhere once it is answered, and no leave to change anything. Left out
   * where the person may not open it.
   */
  viewing?: ChatSubject;
  /**
   * What the person picked with `/` or `@` as they wrote it, at most
   * {@link chatMentionsMax}, each once: core tells the agent each by name
   * and ID with the question, so it knows which one they mean rather than
   * guessing from a name. Core resolves each with the same access as the list.
   */
  mentions?: ChatMention[];
  /**
   * The chat it starts, which the page named (`ChatStart`): made as the
   * question goes, in the same call, never one there already.
   */
  start?: ChatStart;
  /**
   * Puts the chat in Plan mode (`ChatMode`), only one about an App: its
   * turns only read and plan. Core offers them no tool that changes
   * anything, refuses every change they try all the same, and has them
   * write the plan (`writeAppPlan`) for the person to review and approve.
   * The chat stays in it whatever its next questions say: only
   * `ChatsApi.setMode` and `ChatsApi.approvePlan` leave it.
   */
  planMode?: true;
}

/** A page of a chat's history, before a message the page has (`ChatsApi.history`). */
export interface ChatHistoryPage {
  /** Oldest first: at most a page (`chatHistoryPage`), from a question on. */
  messages: ChatMessage[];
  /** Whether the chat has messages before the first of these. */
  older: boolean;
}

/**
 * What the person's list of chats (`ChatsApi.watchList`) sends. First its
 * first page (`first`, at most `chatListPage`), which replaces whatever
 * the page had: older chats come a page at a time from `ChatsApi.list`.
 * Then each change (`changed`): each chat whose row changed, whole (made,
 * renamed, asked in, answered, working or done, read, back from the
 * archive), however far down the list it is, and the IDs of those that
 * left it (deleted, archived, or a teammate's from now on; one with a
 * teammate, never in it, once it is deleted). Both carry how many chats the person
 * archived, and whether search covers all they said. The list goes in
 * `listOrder`.
 */
export type ChatListUpdate = (
  | { kind: "first"; chats: ChatSummary[] }
  | { kind: "changed"; chats: ChatSummary[]; removed: string[] }
) & {
  /** How many chats the person archived. */
  archived: number;
  /**
   * Whether search covers all they said: not while what was said as
   * their storage held its most waits to be indexed, until deleting
   * chats makes room.
   */
  searchComplete: boolean;
};

/**
 * A hold on a chat's updates (`watch`), until it's released: then core
 * sends no more, and the slot it took is free again.
 */
export interface ChatSubscriptionApi {
  release: () => Promise<void>;
  /** Why core let go of it by itself, once it did (pages.ts `SubscriptionApi.endedBy`). */
  endedBy: () => Promise<"displaced" | null>;
}

/**
 * A write to an App the chat's agent asked for after the chat used
 * something only its person may read, or read from outside (core's
 * private-reads.ts), held until that person confirms
 * or declines it (`ChatWaitingKinds.appWrite`). `request` is the call exactly as
 * it would run; confirming names its `requestHash`.
 */
export interface HeldAppCall {
  id: string;
  appId: string;
  /** The App's name now; null once it was removed. */
  appName: string | null;
  /** The function's path in the App, as the request names it. */
  function: string;
  /** `mutation` or `action`. */
  kind: string;
  request: string;
  requestHash: string;
  heldAt: string;
  /** When it lapses, never run, unless confirmed before. */
  expiresAt: string;
}

/**
 * The code step whose write to an outside system the chat waits on its
 * person's decision on: its call, which connect holds
 * (`ChatWaitingKinds.action`), decided through `ChatsApi.decide`. Once
 * the chat's agent read the decision, the step stays, as connect decided
 * it, until its person's next question starts: its card says what became
 * of it, and why one failed, for as long as it shows.
 */
export interface ChatHeldStep {
  /** The step's tool call. */
  step: string;
  calls: {
    /** The held action's ID, as connect holds it (`ChatWaitingKinds.action`). */
    id: string;
    /**
     * How the call stands, as connect's one record of it says now
     * (`HeldCall.state`): only one that waits can be decided; one being
     * sent (`sending`) can't be cancelled. One connect has no record of is
     * of unknown outcome. Every page draws it from this, a reload too.
     */
    state: HeldOutcome["state"];
    /**
     * What connect's record names the call by (`HeldCall`), which its card
     * says whatever became of it, as decided calls leave connect's list
     * of what waits (`ChatWaitingKinds.action`): none for one connect has
     * no record of.
     */
    named?: HeldCallNamed;
    /** For one that `failed`: why, as an error's code. */
    reason?: string;
  }[];
}

/** What a held call is named by on its card (`ChatHeldStep`), as connect's record has it. */
export type HeldCallNamed = Pick<
  HeldCall,
  "action" | "connectionId" | "connectionName" | "makes" | "title"
>;

/** The person's decision on one held call of a step (`ChatsApi.decide`). */
export const chatHeldDecisionSchema = z.discriminatedUnion("decision", [
  z.strictObject({
    id: z.uuid(),
    decision: z.literal("approve"),
    /** The input they were shown, as connect hashed it. */
    inputHash: z.string().regex(/^[0-9a-f]{64}$/u),
    /** The fields they changed on its card, which run in its place. */
    edits: heldEditsSchema.optional(),
  }),
  z.strictObject({ id: z.uuid(), decision: z.literal("decline") }),
]);
export type ChatHeldDecision = z.infer<typeof chatHeldDecisionSchema>;

/**
 * How one decision was taken (`ChatsApi.decide`): decided; decided before
 * (`duplicate`); refused before anything was taken, with why, as an
 * error's code; or taken, and then sent with no word of whether it took
 * effect (`unknown`), or failed with why (`failed`).
 */
export type ChatHeldDecided =
  | { id: string; outcome: "decided" | "duplicate" | "unknown" }
  | { id: string; outcome: "refused" | "failed"; reason: string };

/**
 * How `ChatsApi.decide` took each decision, and the change of what waits
 * from which a read shows them all (`ChatWaits.at`): `null` when the chat
 * couldn't be asked after them, so the next change of what waits does.
 */
export interface ChatHeldAnswer {
  decided: ChatHeldDecided[];
  at: number | null;
}

/** The signed-in person's chats with the organization's agent. */
export interface ChatsApi {
  /**
   * The models a question may name, the default first, with the efforts
   * it may name with each and the one it gets naming none: no levels for
   * a model that doesn't think, so none is offered for it. Ask for the
   * organization's list when configuring automation outside the chat.
   */
  offered: (scope?: "organization") => Promise<OfferedModels>;
  /**
   * A page of the person's chats (`chatListPage`), in `listOrder`: those
   * in their list, or with `{ archived: true }` those they archived; from
   * the start, or after a chat the page has (`before`). A shorter page is
   * the last. Never a chat with a teammate, which `listForSubject` lists.
   */
  list: (options?: ChatListOptions) => Promise<ChatSummary[]>;
  /**
   * The person's own chats that hold every word of `query` in their title
   * or what was said in them, the most recently active first: at most a
   * page's worth. Never anyone else's. Archived chats are found too, each
   * marked `archived`: archiving only takes a chat out of `list`, and
   * search is how the person finds one to bring back. So are those with a
   * teammate (`ChatSummary.about`).
   */
  search: (query: string) => Promise<ChatSearchHit[]>;
  /**
   * One of the person's chats, as `list` gives it, however long ago it was
   * active: for a chat past the end of the list. Not theirs, or not there,
   * is `agent.chat_not_found`.
   */
  summary: (chatId: string) => Promise<ChatSummary>;
  /**
   * A page of the person's own chats about an App or a workflow
   * (`ChatBinding.about`), as `list` gives one, none that nothing was asked
   * in. Only for someone who may change it: not an archived App. Or of
   * their own chats with a teammate, the latest first, on whatever device
   * each was started: theirs to read also once the teammate is paused or
   * gone.
   */
  listForSubject: (
    subject: ChatAbout,
    options?: SubjectChatsOptions
  ) => Promise<ChatSummary[]>;
  /**
   * The organization's members, by name, that a question can mention
   * (`ChatQuestion.mentions`): whoever asks needn't be an admin.
   */
  people: () => Promise<MentionablePerson[]>;
  /** Visible connector names only, without any account details. */
  connectors: () => Promise<MentionableConnector[]>;
  /** Renames one of the person's chats. */
  rename: (chatId: string, title: string) => Promise<void>;
  /**
   * Marks one of the person's chats seen up to its latest message, or up
   * to message `upTo`, the newest the page shows, where that is older:
   * what came since, the page hasn't shown yet (it is following the chat
   * again after a dropped connection). While it is open in front of them:
   * no answer it showed is `unread` then. Answers the last message they
   * had seen before: 0 when they had seen none, null for a chat made
   * before chats kept it, which counts as read. It only moves forward, so
   * a device that shows less never takes it back. Not audited: it changes
   * nothing but where the person has read to.
   */
  markRead: (chatId: string, upTo?: number) => Promise<number | null>;
  /**
   * Archives one of the person's chats: out of `list`, kept whole, opened
   * and asked in as ever. Nothing where it is archived already.
   */
  archive: (chatId: string) => Promise<void>;
  /** Brings an archived chat of the person's back into `list`. */
  unarchive: (chatId: string) => Promise<void>;
  /**
   * Deletes the chat and its messages, rejecting every write its agent
   * holds; refused while its agent works.
   */
  remove: (chatId: string) => Promise<void>;
  /**
   * Attaches a file to the chat, for its next question to carry: a file
   * of one of {@link chatFileTypes} of at most {@link chatFileMaxBytes},
   * or a picture of one of {@link chatPictureTypes}, by its bytes, of at
   * most {@link chatPictureMaxBytes} and {@link chatPictureMaxPixels} a
   * side, up to {@link chatFilesMax} a chat. Resolves once its text is
   * read, or the picture kept, and is refused with why when it can't be.
   * Audited. With `key`, a UUID the page makes for this file in this
   * chat, a repeat within a day, as a page sends when its connection
   * broke before it heard the answer, answers the file the first call
   * attached and attaches none. With `start`, for a question that starts
   * its chat (`ChatQuestion.start`), the same start makes the chat first.
   */
  attachFile: (
    chatId: string,
    file: ChatFileInput,
    key?: string,
    start?: ChatStart
  ) => Promise<ChatFile>;
  /**
   * Removes a file attached to the chat that no question carries yet,
   * freeing its place among the chat's {@link chatFilesMax}. A file a
   * question carried stays: refused as `agent.file_not_found`. Refused as
   * `agent.busy` while the chat's agent works, as a starting question may
   * carry it. Audited.
   */
  removeFile: (chatId: string, fileId: string) => Promise<void>;
  /**
   * Asks the chat's agent a question. Resolves once the agent has taken
   * it; the answer streams to `watch`, and goes on without anyone
   * watching. One sent while the agent works on another is queued
   * (`ChatUpdate.queued`): the agent takes it once its current step ends,
   * in the same turn and with the same model, and answers both in order.
   * An agent mention only references its record. One
   * that starts its chat (`start`) makes it first; a read of that chat on
   * the same connection sent after it (`watch`, `summary`) waits until it
   * is made, so the page follows it at once.
   */
  send: (chatId: string, question: ChatQuestion) => Promise<void>;
  submitSecret: (
    chatId: string,
    callId: string,
    target: string,
    values: Record<string, string>
  ) => Promise<Record<string, string>>;
  declineSecret: (
    chatId: string,
    callId: string,
    target: string
  ) => Promise<void>;
  /**
   * Turns the chat's Plan mode on or off, only in a chat about an App.
   * Leaving it cancels a plan that waits for approval; a turn under way
   * goes on in the mode it was asked in. Nothing where it is so already.
   */
  setMode: (chatId: string, mode: ChatMode) => Promise<void>;
  /**
   * Approves the chat's latest plan of a change to its App, at the draft's
   * revision the person saw (`ChatPlanStanding`): the chat leaves Plan mode
   * and its agent builds the plan, asked once in the person's words
   * (`approval.text`). Resolves once the agent has it; the same approval
   * sent again builds nothing twice. Refused while the agent works
   * (`agent.busy`); for a plan revised, approved or cancelled since, or
   * once the chat left Plan mode (`agent.plan_outdated`); and when the
   * draft changed since (`agent.plan_draft_moved`), when the chat shows
   * what did, to approve again. Every change of the build must be over the
   * last one it made: should someone else change the draft meanwhile, it
   * stops, and the plan waits to be approved again. Audited.
   */
  approvePlan: (chatId: string, approval: ChatPlanApproval) => Promise<void>;
  /**
   * Picks up the chat's last turn where it was cut off (`ChatUpdate.cutOff`),
   * with `model` at `effort`, in the chat's mode: the agent goes on from what it did, asked
   * nothing new, and the answer streams to `watch` as a question's does.
   * Resolves once the agent has taken it. Refused while it works
   * (`agent.busy`), and when the last turn wasn't cut off
   * (`agent.nothing_to_continue`).
   */
  continueTurn: (
    chatId: string,
    model: Pick<ChatQuestion, "model" | "effort" | "credential">
  ) => Promise<void>;
  /**
   * Asks the chat's last question again, with `model` at `effort`, where a
   * new question would change what it may: the new turn may change only
   * what the first might, what Build it made or what the plan its person
   * approved covers. Resolves once the agent has taken it. Refused while it
   * works (`agent.busy`), and once that approval covers nothing more
   * (`agent.plan_outdated`): its person approves the plan again.
   */
  askAgain: (
    chatId: string,
    model: Pick<ChatQuestion, "model" | "effort" | "credential">
  ) => Promise<void>;
  /**
   * Stops the answer being written and has the agent take the questions
   * queued meanwhile at once (`ChatUpdate.queued`); nothing when none is.
   */
  sendNow: (chatId: string) => Promise<void>;
  /** Decide the exact batch held in this chat. No query text comes from the client. */
  decideWebSearch: (
    chatId: string,
    id: string,
    approve: boolean
  ) => Promise<void>;
  /**
   * Answers the routine a Soul proposes in this chat (`ChatWaits.routine`).
   * A yes keeps it as the card showed it, a new one at the time of
   * `timeZone`, the page's; what refuses that leaves it waiting.
   */
  decideRoutine: (
    chatId: string,
    id: string,
    approve: boolean,
    timeZone: string
  ) => Promise<void>;
  /**
   * Decides the write the chat waits on (`ChatWaits.step`), as the Inbox
   * decides one: with connect, which takes it once whoever decides it,
   * runs one approved with the input the person was shown (`inputHash`),
   * and the chat then tells its agent, whose run waited on it in the turn
   * that held it and goes on there. Only a write
   * held in that very chat, the person's own: another chat's or an App's
   * is refused, and so is any through a chat that isn't theirs (or is
   * being deleted), as no such chat. Each answers once connect did:
   * `decided`, `duplicate` for one decided already (another press, another
   * tab, the Inbox: not an error, the decision that stands holds),
   * `refused` with why, before anything was taken (its permission gone,
   * its input changed: it still waits); or, once connect took it,
   * `unknown` when it was sent with no word of whether it took effect, and
   * `failed` with why. `at`: the change of what waits whose read first
   * shows it (`ChatWaits.at`), 0 should the chat not say.
   */
  decide: (
    chatId: string,
    decisions: ChatHeldDecision[]
  ) => Promise<ChatHeldAnswer>;
  /**
   * Reacts to an answer of the person's own chat, by its message's `id`,
   * with one emoji, which replaces the one before, or takes it back
   * (`null`). Kept with the chat, where only its person reads it: nobody
   * else sees a reaction. The chat's agent is told with the person's next
   * question, once, as the emoji they gave, changed or took back: a small
   * sign, never an instruction or an approval; no turn starts for it.
   * Audited without the emoji. Any other message, and anything but one
   * emoji, is `agent.invalid_request`.
   */
  rate: (
    chatId: string,
    messageId: number,
    rating: ChatRating | null
  ) => Promise<void>;
  /**
   * Build it: makes what the chat's plan `build.plan` lists (an App, a
   * workflow, or both), owned by the person, each once; then asks the
   * chat's agent, in the person's words (`build.text`), to build them. One
   * that stopped partway, sent again, goes on with what it made and makes
   * the rest. A chat started to make an App or a workflow is about the one
   * it made from then on; any other stays as it was. Only for a builder; a
   * plan the chat doesn't hold, or built already, is refused (`agent.plan_not_found`),
   * and one whose connections aren't all there yet (`unmetNeeds`) is
   * refused (`agent.plan_needs_connection`), with nothing made.
   */
  build: (chatId: string, build: ChatBuild) => Promise<ChatBuilt>;
  /**
   * Yes to the Soul the chat's agent proposed last, named by the message
   * whose card shows it, with the look that card gave it: makes it theirs,
   * exactly as the card shows it, as `teammates.create` does, and tells the
   * agent, which starts no turn. One proposal makes one Soul, however often
   * it is said yes to and in however many tabs: the first look stands, and
   * every yes is answered with what was made. Refused as that is
   * (`teammate.forbidden`), with nothing made; and for a proposal the chat
   * doesn't hold, or that a later one took the place of
   * (`teammate.conflict`).
   */
  makeSoul: (chatId: string, yes: SoulYes) => Promise<SoulMade>;
  /**
   * Stops the agent's work on the chat; `false` when there was none. The
   * questions queued meanwhile (`ChatUpdate.queued`) stay in the chat, not
   * answered (`ChatMessage` of role `unanswered`), never asked. Not one
   * the agent took just before the stop.
   */
  cancel: (chatId: string) => Promise<boolean>;
  /**
   * Grants the chat's request `id` as it was asked for, in this chat
   * alone: only for the person's own personal connection, while it is
   * connected and offered. Audited; the agent is told, and goes on by
   * itself once nothing it asked for waits any more.
   */
  grantConnection: (chatId: string, id: string) => Promise<void>;
  /**
   * Denies (or, for a shared connection, withdraws) the chat's request
   * `id`. Audited; the agent is told.
   */
  denyConnection: (chatId: string, id: string) => Promise<void>;
  /**
   * Confirms the chat's held App call `id` for exactly the request whose
   * SHA-256 is `requestHash`, and runs it once, as the agent acting for
   * the person. Audited; the agent is told how it ended.
   */
  confirmHeldCall: (
    chatId: string,
    id: string,
    requestHash: string
  ) => Promise<void>;
  /** Declines the chat's held App call `id`: it never runs. Audited; the agent is told. */
  declineHeldCall: (chatId: string, id: string) => Promise<void>;
  /**
   * Follows the chat: `onUpdate` gets the messages after the one with ID
   * `after` (for `null`, the newest page, `ChatUpdate.older`) and what the
   * agent is writing, then every change. Watching again with the last
   * message seen resumes after a lost connection, sending only what came
   * since; with `null`, after a reload.
   */
  watch: (
    chatId: string,
    after: number | null,
    onUpdate: (update: ChatUpdate) => void
  ) => Promise<ChatSubscriptionApi>;
  /**
   * The page of the chat's messages before the one with ID `before`, as
   * `watch` sends them: what the page reads as the person scrolls back.
   */
  history: (chatId: string, before: number) => Promise<ChatHistoryPage>;
  /**
   * Follows the person's list of chats, as `list` gives it: `onUpdate`
   * gets its first page, then each change in it, as it changes, from this
   * tab, another one or another device (`ChatListUpdate`). Watching again
   * after a lost connection starts with the first page again.
   */
  watchList: (
    onUpdate: (update: ChatListUpdate) => void
  ) => Promise<ChatSubscriptionApi>;
}
