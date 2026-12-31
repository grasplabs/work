import type { ChatMake } from "@grasp-os/shared/chat-plans";
import { useSyncExternalStore } from "react";

import { storeOverStills } from "../../souls/kept-stills.ts";
import { forgetStoredUnder, keyGoes, writesTyped } from "../../stored.ts";
import type { Whose } from "../../stored.ts";
import type { BoxMention } from "./mentions.tsx";
import type { PendingFile } from "./pending-question.ts";

// What the person typed in a chat's box and hasn't sent, kept per chat in
// this browser for them alone (local storage, `grasp.chat.draft.<userId>.`
// and the chat's ID), as T3 Code keeps a draft per thread: back in the
// chat, or after a reload, the box holds it again, until it is sent. Before
// there is a chat, the draft of the slot's next one (`new.<slot>`): Chat's
// start and the dock share the person's own. The words and what they
// mention; the files picked for a box stay with its draft too, but only
// for as long as the page lives, as nothing is stored of them until a
// question carries them (`useDraftFiles`). Every box showing a
// chat reads the same draft (the chat's page and its dock alike).
// Signing out forgets them all; a session that ran out keeps them for its
// person alone, whose next sign-in finds them (core/core-connection.ts).

/** A chat's unsent words, and what they mention (`@`). */
export interface Draft {
  text: string;
  mentions: readonly BoxMention[];
}

export const emptyDraft: Draft = { text: "", mentions: [] };

const prefix = "grasp.chat.draft.";

/** Where `userId`'s draft for `chatId` is kept; none: the next chat in `slot`. */
export const draftKeyOf = (
  userId: string,
  chatId: string | undefined,
  slot: string
) => `${prefix}${userId}.${chatId ?? `new.${slot}`}`;

/** Whether `value`, read from storage, is something a question names. */
export const isMention = (value: unknown): value is BoxMention =>
  typeof value === "object" &&
  value !== null &&
  ["kind", "id", "label", "trigger"].every(
    (field) => typeof Reflect.get(value, field) === "string"
  );

/** A draft as kept, or none when it isn't one (or can't be read). */
const parsed = (kept: string | null): Draft => {
  let stored: unknown;
  try {
    stored = JSON.parse(kept ?? "null");
  } catch {
    return emptyDraft;
  }
  if (typeof stored !== "object" || stored === null) {
    return emptyDraft;
  }
  const text: unknown = Reflect.get(stored, "text");
  const mentions: unknown = Reflect.get(stored, "mentions");
  return typeof text === "string"
    ? {
        text,
        mentions: Array.isArray(mentions) ? mentions.filter(isMention) : [],
      }
    : emptyDraft;
};

/**
 * Each draft as last read, by key, with the text it was read from: one
 * object for as long as what is kept doesn't change, as React wants it.
 * Where storage refuses (a private window), the draft lives here alone,
 * until the page reloads.
 */
const read = new Map<string, { kept: string | null; draft: Draft }>();

const listeners = new Set<() => void>();

/** What is kept at `key`; undefined where storage refuses. */
const keptAt = (key: string): string | null | undefined => {
  try {
    return localStorage.getItem(key);
  } catch {
    return undefined;
  }
};

/** The draft at `key` (`draftKeyOf`), as it is now. */
export const draftAt = (key: string): Draft => {
  const kept = keptAt(key);
  const last = read.get(key);
  if (last !== undefined && (kept === undefined || kept === last.kept)) {
    return last.draft;
  }
  const draft = kept === undefined ? emptyDraft : parsed(kept);
  read.set(key, { kept: kept ?? null, draft });
  return draft;
};

const told = (): void => {
  for (const listener of listeners) {
    listener();
  }
};

/** Whether storage now holds `kept` under `key`, or nothing given null. */
const stores = (key: string, kept: string | null): boolean => {
  if (kept !== null) {
    return storeOverStills(key, kept);
  }
  try {
    localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
};

const keep = (key: string, draft: Draft): void => {
  // The session ended: the page only loads again, and keeps nothing more.
  if (!writesTyped()) {
    return;
  }
  const kept = draft.text.trim() === "" ? null : JSON.stringify(draft);
  read.set(key, { kept, draft });
  if (!stores(key, kept)) {
    // Refused, or full: the draft lasts until the page reloads, read from
    // here while storage holds what it held.
    read.set(key, { kept: keptAt(key) ?? null, draft });
  }
  told();
};

const noDraftFiles: readonly PendingFile[] = [];

/** The files picked for each draft and not sent yet, by its key. */
const draftFiles = new Map<string, readonly PendingFile[]>();

/** The files picked for the draft at `key` (`draftKeyOf`), as they are now. */
export const draftFilesAt = (key: string): readonly PendingFile[] =>
  draftFiles.get(key) ?? noDraftFiles;

/** Keeps `files` as those picked for the draft at `key`, and for no other. */
export const keepDraftFiles = (
  key: string,
  files: readonly PendingFile[]
): void => {
  if (!writesTyped()) {
    return;
  }
  if (files.length === 0) {
    draftFiles.delete(key);
  } else {
    draftFiles.set(key, files);
  }
  told();
};

/** A question that failed to send, and the key it went with. */
export interface Unsent {
  make?: ChatMake;
  key: string;
  /** When it was first sent, in ISO 8601: how long its key is known counts from then. */
  at: string;
  /** Its words. */
  question: string;
  /** All it was asked with (use-ask.ts `askedWith`), in the chat it is asked again in. */
  asked: string;
  /** The chat it went to, which it may have started: asked again, there. */
  chatId: string;
}

/**
 * The question that failed to send from each draft, by its key: asked
 * again, it goes with the same key, so a chat made for it, or the question
 * itself, is never made twice (use-ask.ts `questionKeyFor`). Kept by the
 * draft it went back to, for whichever box shows that draft, and asked
 * again from that one alone: the same words in another draft (another
 * App's, or a new chat's) are another question, for another chat.
 */
const unsent = new Map<string, Unsent>();

/** The question that failed to send from the draft at `key`, if one did. */
export const unsentAt = (key: string): Unsent | undefined => unsent.get(key);

/** Keeps `question` as the one that failed to send from the draft at `key`. */
export const keepUnsent = (key: string, question: Unsent): void => {
  unsent.set(key, question);
};

/** Forgets the one of the draft at `key`: it went, or its words changed. */
export const forgetUnsent = (key: string): void => {
  unsent.delete(key);
};

/** Another tab changed a draft: every box here reads it again. */
const changedElsewhere = (event: StorageEvent): void => {
  if (event.key === null || event.key.startsWith(prefix)) {
    told();
  }
};

const subscribe = (listener: () => void): (() => void) => {
  if (listeners.size === 0) {
    window.addEventListener("storage", changedElsewhere);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.removeEventListener("storage", changedElsewhere);
    }
  };
};

/** `userId`'s draft for `chatId`; none: for the next chat in `slot`. */
export const draftFor = (
  userId: string,
  chatId: string | undefined,
  slot: string
): Draft => draftAt(draftKeyOf(userId, chatId, slot));

/** Keeps `draft` as `userId`'s for `chatId` (none: the next chat in `slot`). */
export const keepDraft = (
  userId: string,
  chatId: string | undefined,
  slot: string,
  draft: Draft
): void => {
  keep(draftKeyOf(userId, chatId, slot), draft);
};

/** Changes the draft at `key`, from what it is now. */
export const changeDraftAt = (
  key: string,
  change: (now: Draft) => Draft
): void => {
  keep(key, change(draftAt(key)));
};

/** The draft at `key`; every box on the page showing it follows. */
export const useDraft = (key: string): Draft =>
  useSyncExternalStore(subscribe, () => draftAt(key));

/** The files picked for the draft at `key`; every box on the page showing it follows. */
export const useDraftFiles = (key: string): readonly PendingFile[] =>
  useSyncExternalStore(subscribe, () => draftFilesAt(key));

/** Whether nothing is typed or picked for the draft at `key`. */
export const isEmptyAt = (key: string): boolean =>
  draftAt(key).text.trim() === "" && draftFilesAt(key).length === 0;

/**
 * Whether the draft at `key` holds nothing, followed as that changes; false
 * unless `asked`, so what doesn't need to know isn't drawn again for it.
 */
export const useIsEmptied = (key: string, asked: boolean): boolean =>
  useSyncExternalStore(subscribe, () => asked && isEmptyAt(key));

/**
 * Whether `userId` has something typed or picked for the next chat in
 * `slot`, followed as it changes.
 */
export const useHasNewDraft = (userId: string, slot: string): boolean =>
  useSyncExternalStore(
    subscribe,
    () => !isEmptyAt(draftKeyOf(userId, undefined, slot))
  );

/**
 * Moves what is left of `userId`'s draft for the next chat in `slot` to
 * the chat a question just made there (`chatId`): words typed and files
 * picked while it was on its way stay the person's, in that chat.
 */
export const moveNewDraft = (
  userId: string,
  slot: string,
  chatId: string
): void => {
  const from = draftKeyOf(userId, undefined, slot);
  const to = draftKeyOf(userId, chatId, slot);
  const left = draftAt(from);
  const files = draftFilesAt(from);
  keep(from, emptyDraft);
  if (left.text.trim() !== "") {
    keep(to, left);
  }
  if (files.length > 0) {
    keepDraftFiles(from, noDraftFiles);
    keepDraftFiles(to, files);
  }
};

/**
 * Gives chat `chatId`, found for `slot`, what `userId` typed there before
 * it was found. A chat with a draft of its own keeps that one.
 */
export const giveNewDraft = (
  userId: string,
  slot: string,
  chatId: string
): void => {
  if (isEmptyAt(draftKeyOf(userId, chatId, slot))) {
    moveNewDraft(userId, slot, chatId);
  }
};

/** Forgets the draft of chat `chatId`, its words, its files and what failed to send: it was deleted. */
export const forgetChatDraft = (chatId: string): void => {
  const isIts = (key: string): boolean => key.endsWith(`.${chatId}`);
  for (const kept of [read, draftFiles, unsent]) {
    for (const key of kept.keys()) {
      if (isIts(key)) {
        kept.delete(key);
      }
    }
  }
  forgetStoredUnder(
    () => localStorage,
    prefix,
    (key) => !isIts(key)
  );
  told();
};

/**
 * Forgets the drafts, with their files and what failed to send, kept in this browser `whose`
 * names: a person's whose session ended, everyone's but the person who signed in, or everyone's.
 */
export const forgetDrafts = (whose?: Whose): void => {
  const forgets = keyGoes(whose, (key, userId) =>
    key.startsWith(`${prefix}${userId}.`)
  );
  for (const kept of [read, draftFiles, unsent]) {
    for (const key of kept.keys()) {
      if (forgets(key)) {
        kept.delete(key);
      }
    }
  }
  forgetStoredUnder(
    () => localStorage,
    prefix,
    (key) => !forgets(key)
  );
  told();
};
