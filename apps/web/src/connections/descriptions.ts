import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// What Grasp's own connectors are for, in the web's words: connect sends
// no description for the release's connectors, the suites (`native`) and
// the built-ins that serve their vendor's MCP server (`connector`, each in
// connect's vendor-servers.ts), so
// each reads in the person's language, as a short tagline (a few words,
// never the app's name, no closing period). Keyed by the catalog's source,
// then the connector's id, as the catalog names it. A connector made from
// a URL has an id no release takes, and so none.

/** A tagline of Grasp's own: shown in the page's language, matched in English too. */
interface OwnDescription {
  words: MessageDescriptor;
  /**
   * The same tagline in English, which matching reads in every language:
   * people often search in English whatever their page's language. Written out
   * because a production build keeps only a message's id.
   */
  english: string;
}

const tagline = (
  words: MessageDescriptor,
  english: string
): OwnDescription => ({ words, english });

/** Grasp's own connectors' taglines, by source, then id. */
export const ownDescriptions: Readonly<
  Partial<Record<string, Readonly<Partial<Record<string, OwnDescription>>>>>
> = {
  native: {
    microsoft: tagline(
      msg`Outlook email and calendar, OneDrive and SharePoint files`,
      "Outlook email and calendar, OneDrive and SharePoint files"
    ),
    google: tagline(
      msg`Gmail, Google Calendar, and Drive files`,
      "Gmail, Google Calendar, and Drive files"
    ),
  },
  connector: {
    attio: tagline(
      msg`Manage contacts, deals, and pipelines`,
      "Manage contacts, deals, and pipelines"
    ),
    // Lookups spend records of the company's Blitz plan, its searches too,
    // which the tool rules class as plain reads: said where it is picked.
    blitz: tagline(
      msg`Look up companies and contacts, billed per record`,
      "Look up companies and contacts, billed per record"
    ),
    discord: tagline(
      msg`Catch up on servers, channels, and messages`,
      "Catch up on servers, channels, and messages"
    ),
    github: tagline(
      msg`Follow code, issues, and pull requests`,
      "Follow code, issues, and pull requests"
    ),
    granola: tagline(
      msg`Review and search meeting notes`,
      "Review and search meeting notes"
    ),
    lemlist: tagline(
      msg`Automate personalized cold outreach`,
      "Automate personalized cold outreach"
    ),
    linear: tagline(
      msg`Track issues, cycles, and team projects`,
      "Track issues, cycles, and team projects"
    ),
    notion: tagline(
      msg`Search and update pages, wikis, and databases`,
      "Search and update pages, wikis, and databases"
    ),
    sentry: tagline(
      msg`Inspect errors, stack traces, and releases`,
      "Inspect errors, stack traces, and releases"
    ),
    canva: tagline(
      msg`Create, review, and update team designs`,
      "Create, review, and update team designs"
    ),
  },
};

/** A catalog entry, as far as what it is for goes. */
interface Described {
  source: string;
  id: string;
}

/** The web's tagline of one of Grasp's own entries, if it has one. */
const ownOf = ({ source, id }: Described): OwnDescription | undefined => {
  const ofSource = Object.hasOwn(ownDescriptions, source)
    ? ownDescriptions[source]
    : undefined;
  return ofSource !== undefined && Object.hasOwn(ofSource, id)
    ? ofSource[id]
    : undefined;
};

/**
 * What a catalog entry is for, in a short tagline: one of Grasp's own in
 * the web's words; none for any other. Read when rendering, so it follows
 * the page's language.
 */
export const descriptionOf = (entry: Described): string | null => {
  const own = ownOf(entry);
  return own === undefined ? null : i18n._(own.words);
};

/**
 * What a catalog entry is for, as text that typed words are matched
 * against: {@link descriptionOf}, and one of Grasp's own in English as well.
 */
export const matchedDescriptionOf = (entry: Described): string => {
  const own = ownOf(entry);
  return own === undefined ? "" : `${i18n._(own.words)} ${own.english}`;
};
