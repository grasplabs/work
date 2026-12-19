import { homePreferencesErrors } from "@grasp-os/shared/home-preferences";
import type {
  OriginalEmail,
  originalEmailSchema,
} from "@grasp-os/shared/home-preferences";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import type { z } from "zod";

import { ownSyncedReaderAs } from "./brain.ts";
import { workspace } from "./durable-objects.ts";
import type { HomeCard } from "./home-brief-cache.ts";
import { messageAsWeighed } from "./home-brief.ts";
import { homeConnectionsOf } from "./home-choices.ts";
import { visibleCards } from "./home-drafts.ts";
import { mailBodyMax } from "./home-mail-text.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";

// What a mail card of a person's Home shows beside the feed: the whole of a
// mail longer than the card's snippet, as they open the card, and the
// signature its mailbox adds, as they copy the reply. So neither is in the
// feed or near a model. Both start from a card of their own brief, never
// from a key the page names, and only while Home may use the mailbox it
// came to. The mail is read from their own store, so nothing is asked of
// the mailbox and nothing there is marked read, as the version the card
// weighed, with sign-in codes left out as on the card.

/** The card `itemId` of `person`'s own brief, while its mailbox is on for Home. */
export const ownCard = async (
  env: Env,
  person: Identity,
  itemId: string
): Promise<HomeCard> => {
  const [stored, { enabled }] = await Promise.all([
    workspace(env, personalWorkspaceId(person.userId)).homeCards(
      person.userId,
      [itemId]
    ),
    homeConnectionsOf(env, person),
  ]);
  const [card] = await visibleCards(env, person, stored);
  if (card === undefined) {
    throw homePreferencesErrors.create("home.thread_moved");
  }
  const on: ReadonlySet<string> = enabled;
  if (!on.has(card.entry.cites[0]?.connectionId ?? "")) {
    throw homePreferencesErrors.create("home.app_off");
  }
  return card;
};

/** The mail the card `itemId` answers, as it stood in `state`. */
export const originalEmailOf = async (
  env: Env,
  person: Identity,
  { itemId, state }: z.output<typeof originalEmailSchema>
): Promise<OriginalEmail> => {
  const card = await ownCard(env, person, itemId);
  if (card.state !== state) {
    throw homePreferencesErrors.create("home.thread_moved");
  }
  const { entry } = card;
  const reader = await ownSyncedReaderAs(env, person.userId);
  const read = await reader.version({
    // A card cites only what a sync kept (home-brief.ts `citeKeyOf`).
    source: {
      producer: "sync",
      id: (entry.cites[0]?.key ?? "").slice("sync:".length),
    },
    version: entry.version,
  });
  const weighed = read === null ? null : await messageAsWeighed(entry, read);
  if (read === null || weighed === null) {
    throw homePreferencesErrors.create("home.filtered_unavailable");
  }
  return { text: weighed.text, truncated: read.body.length > mailBodyMax };
};

/** The signature the mailbox of the card `itemId` adds to a reply; null for none. */
export const signatureOf = async (
  env: Env,
  person: Identity,
  itemId: string
): Promise<string | null> => {
  const { entry } = await ownCard(env, person, itemId);
  const connectionId = entry.cites[0]?.connectionId;
  if (connectionId === undefined) {
    return null;
  }
  try {
    return await workspace(
      env,
      personalWorkspaceId(person.userId)
    ).homeSignature(person.userId, connectionId);
  } catch (error) {
    log.warn("home.signature_unread", errorFields(error));
    return null;
  }
};
