import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// What Grasp's own connectors are for, in the web's words: connect sends
// no description for the release's connectors, the suites (`native`) and
// the built-ins that serve their vendor's MCP server (`connector`), so
// each reads in the person's language. Keyed by the catalog's source, then
// the connector's id, as the catalog names it: a Composio toolkit with the
// same slug is another entry, whose description is its provider's and
// stays as connect sends it. A connector made from a URL has an id no
// release takes, and so none.

/** A description of Grasp's own: shown in the page's language, matched in English too. */
interface OwnDescription {
  words: MessageDescriptor;
  /**
   * The same sentence in English, which matching reads in every language:
   * people often write an agent's job in English whatever their page's
   * language. Written out because a production build keeps only a
   * message's id.
   */
  english: string;
}

/** What each of Grasp's own connectors is for, by its source and id. */
const ownDescriptions: Readonly<
  Partial<Record<string, Readonly<Partial<Record<string, OwnDescription>>>>>
> = {
  native: {
    microsoft: {
      words: msg`Outlook email, calendar, and OneDrive files`,
      english: "Outlook email, calendar, and OneDrive files",
    },
    google: {
      words: msg`Gmail, Google Calendar, and Drive files`,
      english: "Gmail, Google Calendar, and Drive files",
    },
  },
  connector: {
    linear: {
      words: msg`Track issues, cycles, and team projects`,
      english: "Track issues, cycles, and team projects",
    },
    notion: {
      words: msg`Search and update pages, wikis, and databases`,
      english: "Search and update pages, wikis, and databases",
    },
    sentry: {
      words: msg`Inspect errors, stack traces, and releases`,
      english: "Inspect errors, stack traces, and releases",
    },
    canva: {
      words: msg`Create, review, and update team designs`,
      english: "Create, review, and update team designs",
    },
  },
};

/** A catalog entry, as far as what it is for goes. */
interface Described {
  source: string;
  id: string;
  description: string | null;
}

/** The web's description of one of Grasp's own entries, if it has one. */
const ownOf = ({ source, id }: Described): OwnDescription | undefined => {
  const ofSource = Object.hasOwn(ownDescriptions, source)
    ? ownDescriptions[source]
    : undefined;
  return ofSource !== undefined && Object.hasOwn(ofSource, id)
    ? ofSource[id]
    : undefined;
};

/**
 * What a catalog entry is for, in a sentence: one of Grasp's own in the
 * web's words, any other's as the catalog sends it. Read when rendering,
 * so it follows the page's language.
 */
export const descriptionOf = (entry: Described): string | null => {
  const own = ownOf(entry);
  return own === undefined ? entry.description : i18n._(own.words);
};

/**
 * What a catalog entry is for, as text that typed words are matched
 * against: {@link descriptionOf}, and one of Grasp's own in English as well.
 */
export const matchedDescriptionOf = (entry: Described): string => {
  const own = ownOf(entry);
  return own === undefined
    ? (entry.description ?? "")
    : `${i18n._(own.words)} ${own.english}`;
};
