import { defineDoc } from "@earendil-works/pi-durable";
import type { EntryId } from "@earendil-works/pi-durable";

// What a chat keeps in pi's log of its own beside pi's entries: its
// questions' kind and the cursor of what it shows, and where pi's tables
// sit in the chat's object. Nothing else is imported here, so what writes
// a chat's log outside the object (scripts/seed/chats.ts) writes it as
// the chat reads it.

/** Where pi's tables sit in a chat's object: under this prefix. */
export const piTablePrefix = "pi_";

/** A person's question: it starts a turn. */
export const questionKind = "grasp.question";

/**
 * The last entry the chat shows (chat-harness.ts `#sync`): its transcript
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
