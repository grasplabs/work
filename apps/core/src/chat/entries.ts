import { defineDoc, defineEntry } from "@earendil-works/pi-durable";
import type { EntryId } from "@earendil-works/pi-durable";

// What a chat keeps in pi's log of its own beside pi's entries: its
// questions, private profile reads and display cursor, and where pi's tables
// sit in the chat's object. Nothing else is imported here, so what writes
// a chat's log outside the object (scripts/seed/chats.ts) writes it as
// the chat reads it.

/** Where pi's tables sit in a chat's object: under this prefix. */
export const piTablePrefix = "pi_";

/** A person's question: it starts a turn. */
export const questionKind = "grasp.question";

/** Only for web search: no model messages and nothing the transcript shows. */
export const ProfileEntry = defineEntry<string[]>("grasp.profile");

// Browser request keys are UUIDs. Only core can mark a continuation as
// the result of a secret card. Its JSON belongs to pi, outside the UI
// and the query sent to Brain for an ordinary question.
export const secretAnswerPrefix = "secret-answer:";
export const isSecretAnswer = (key: string | undefined) =>
  key?.startsWith(secretAnswerPrefix) === true;

/** What the key of the question core asks once a connection was allowed or connected starts with (`Workspace.goOn`), before the ID of its request or sign-in. */
export const allowedKeyPrefix = "allowed:";
export const isAllowedKey = (key: string | undefined) =>
  key?.startsWith(allowedKeyPrefix) === true;

/** A sign-in by which its person connected an app from a card of the chat's: core's own ID of it, and the app. */
export interface ChatSignIn {
  id: string;
  provider: string;
}

/** What the note is sent as that they did, by the sign-in core names `id`. */
export const connectedNoteOf = (id: string): string => `connected:${id}`;

/** Whether core asked it as its person answered a card, not in words of theirs: the agent reads it, and the chat doesn't show it. */
export const isCardAnswer = (key: string | undefined) =>
  isSecretAnswer(key) || isAllowedKey(key);

/** What the key of a routine's question starts with (routines.ts), before the ID of its chat. */
export const routineKeyPrefix = "routine:";
export const isRoutineKey = (key: string | undefined) =>
  key?.startsWith(routineKeyPrefix) === true;

/**
 * What the key of a part of the work another chat of the person's asks for
 * starts with (ask-soul.ts), before the ID of its turn.
 */
export const askedKeyPrefix = "asked:";
export const isAskedKey = (key: string | undefined) =>
  key?.startsWith(askedKeyPrefix) === true;

/** The turn a question core asks by itself has, by its key: always the same one, so it is asked once. None for a question the person sent. */
export const ownTurnOf = (key: string | undefined): string | undefined =>
  isRoutineKey(key) || isAskedKey(key) || isAllowedKey(key)
    ? key?.slice(key.indexOf(":") + 1)
    : undefined;

/**
 * The last entry the chat shows (harness.ts `#sync`): its transcript
 * is pi's entries up to it (`shown`), each judged once it is known whether
 * pi went on after it (`cutAttempt`).
 */
export const ShownDoc = defineDoc<{ after: EntryId | null }>({
  kind: "grasp.shown",
  version: 1,
  scope: "session",
  initial: () => ({ after: null }),
  checkpointWhen: () => true,
});
