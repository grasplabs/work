import type { OwnEventType } from "@grasp-os/shared/connector-events";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// What happened, for each event the release's own connections report, in
// the web's words: connect and a connector's manifest word their events
// in English (`ConnectionEvent.description`), which on any other page
// would be the one English phrase. Keyed by the event's type, which the
// release fixes: connect's own (`m365.mail.received`) or `<connector>/<event>`
// for one a release connector declares. A connector made from a URL is
// named by an ID no release takes, so its events are never here and read
// as its server words them. A trigger keeps its event's English as it was
// when it was made; that stays as stored, and is only read here, by its
// type, as the page is drawn. Each name is a whole clause that stands on
// its own (an item, a fact, a parenthesis), so no sentence bends it.

/** Each of the release's own events, in words (as connect's English says it). */
const ownEventNames = {
  "m365.mail.received": msg`New mail arrives in a mailbox`,
  "m365.file.created": msg`A new file is created in a drive`,
  "google.mail.received": msg`New mail arrives in a mailbox`,
  "google.file.created": msg`A new file is created in a shared drive`,
} as const satisfies Readonly<Record<OwnEventType, MessageDescriptor>>;

const names: Readonly<Partial<Record<string, MessageDescriptor>>> =
  ownEventNames;

/**
 * What the event of type `type` says happened: one of the release's own in
 * the page's language, any other as `words` has it (connect's, or what a
 * trigger kept). Read when rendering, so it follows the page's language.
 */
export const eventNameOf = <Words extends string | null>(
  type: string | null,
  words: Words
): string | Words => {
  const own =
    type !== null && Object.hasOwn(names, type) ? names[type] : undefined;
  return own === undefined ? words : i18n._(own);
};
