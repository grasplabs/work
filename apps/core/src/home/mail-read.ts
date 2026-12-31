import { homePreferencesErrors } from "@grasp-os/shared/home-preferences";
import type {
  OriginalEmail,
  ReplyBriefEntry,
  originalEmailSchema,
} from "@grasp-os/shared/home-preferences";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import type { z } from "zod";

import { ownSyncedReaderAs } from "../brain/index.ts";
import { workspace } from "../platform/durable-objects.ts";
import { personalWorkspaceId } from "../platform/personal-workspace.ts";
import type { HomeCard } from "./brief-cache.ts";
import { messageAsWeighed, writtenMailOf } from "./brief.ts";
import type { WrittenMail } from "./brief.ts";
import { homeConnectionsOf } from "./choices.ts";
import { mailBodyMax } from "./mail-text.ts";

// What a person opens on a mail card of their Home: the mail it answers,
// and the signature its mailbox adds. Read only when they ask, so neither
// is in the feed or near a model. Both start from a card of their own
// brief, never from a key the page names, and only while Home may use the
// mailbox it came to. The mail is read from their own store, as the
// version the card weighed, with sign-in codes left out as on the card.

/** The card `itemId` of `person`'s own brief, while its mailbox is on for Home. */
export const ownCard = async (
  env: Env,
  person: Identity,
  itemId: string
): Promise<HomeCard> => {
  const [[card], { enabled }] = await Promise.all([
    workspace(env, personalWorkspaceId(person.userId)).homeCards(
      person.userId,
      [itemId]
    ),
    homeConnectionsOf(env, person),
  ]);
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
    // A card cites only what a sync kept (brief.ts `citeKeyOf`).
    source: {
      producer: "sync",
      id: (entry.cites[0]?.key ?? "").slice("sync:".length),
    },
    version: entry.version,
  });
  const weighed = read === null ? null : messageAsWeighed(entry, read);
  if (read === null || weighed === null) {
    throw homePreferencesErrors.create("home.mail_gone");
  }
  return { text: weighed.text, truncated: read.body.length > mailBodyMax };
};

/**
 * Reads the primary, earlier and related synced mails of `entry` at the exact
 * versions the card weighed, only while every connection they came from is
 * still on for Home. Returns null if any mail or connection is unavailable.
 */
export const cardMailsOf = async (
  env: Env,
  person: Identity,
  entry: ReplyBriefEntry
): Promise<{
  primaryPeople: (string | null)[];
  weighed: { text: string; address: string | null };
  mails: WrittenMail[];
} | null> => {
  const [primary] = entry.cites;
  if (primary === undefined) {
    return null;
  }
  const named = [
    ...entry.earlier,
    ...entry.related.map(({ cite, version }) => ({ ...cite, version })),
  ];
  const [{ enabled }, reader] = await Promise.all([
    homeConnectionsOf(env, person),
    ownSyncedReaderAs(env, person.userId),
  ]);
  if (
    !enabled.has(primary.connectionId) ||
    !named.every(({ connectionId }) => enabled.has(connectionId))
  ) {
    return null;
  }
  const [read, ...mails] = await Promise.all([
    reader.version({
      source: { producer: "sync", id: primary.key.slice("sync:".length) },
      version: entry.version,
    }),
    ...named.map(async (mail) => await writtenMailOf(reader, mail)),
  ]);
  const weighed = read === null ? null : messageAsWeighed(entry, read);
  if (read === null || weighed === null) {
    return null;
  }
  const loaded: WrittenMail[] = [];
  for (const mail of mails) {
    if (mail === null) {
      return null;
    }
    loaded.push(mail);
  }
  const primaryPeople =
    "thread" in read.about
      ? [read.about.from, read.about.fromName, ...read.about.to]
      : [];
  return { primaryPeople, weighed, mails: loaded };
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
