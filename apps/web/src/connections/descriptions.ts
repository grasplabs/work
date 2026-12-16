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
    "superhuman-mail": tagline(
      msg`Search, draft, and send email, and plan meetings`,
      "Search, draft, and send email, and plan meetings"
    ),
    calendly: tagline(
      msg`Book meetings and manage event types and availability`,
      "Book meetings and manage event types and availability"
    ),
    fastmail: tagline(
      msg`Search and organize email, contacts, and calendars`,
      "Search and organize email, contacts, and calendars"
    ),
    "cal-com": tagline(
      msg`Manage bookings, event types, and schedules`,
      "Manage bookings, event types, and schedules"
    ),
    morgen: tagline(
      msg`Plan the day across calendars and task lists`,
      "Plan the day across calendars and task lists"
    ),
    savvycal: tagline(
      msg`Find open times, book meetings, and manage scheduling links`,
      "Find open times, book meetings, and manage scheduling links"
    ),
    agentmail: tagline(
      msg`Give agents inboxes of their own to send and receive email`,
      "Give agents inboxes of their own to send and receive email"
    ),
    amie: tagline(
      msg`Manage calendar events, to-dos, and meeting notes`,
      "Manage calendar events, to-dos, and meeting notes"
    ),
    nylas: tagline(
      msg`Read and send email and manage calendars across providers`,
      "Read and send email and manage calendars across providers"
    ),
    vimcal: tagline(
      msg`Find free time and schedule across time zones`,
      "Find free time and schedule across time zones"
    ),
    miro: tagline(
      msg`Read team boards and create diagrams and docs on them`,
      "Read team boards and create diagrams and docs on them"
    ),
    lucid: tagline(
      msg`Search, summarize, and create diagrams`,
      "Search, summarize, and create diagrams"
    ),
    "superhuman-docs": tagline(
      msg`Read and update docs and tables, formerly Coda`,
      "Read and update docs and tables, formerly Coda"
    ),
    pandadoc: tagline(
      msg`Create documents, send them for signature, and track them`,
      "Create documents, send them for signature, and track them"
    ),
    docsend: tagline(
      msg`Read documents and spaces, and see who viewed them`,
      "Read documents and spaces, and see who viewed them"
    ),
    slite: tagline(
      msg`Search, write, and organize the team's knowledge base`,
      "Search, write, and organize the team's knowledge base"
    ),
    egnyte: tagline(
      msg`Search and summarize the company's files`,
      "Search and summarize the company's files"
    ),
    readwise: tagline(
      msg`Search highlights and saved articles`,
      "Search highlights and saved articles"
    ),
    tana: tagline(
      msg`Search notes, meetings, and tasks, and save new ones`,
      "Search notes, meetings, and tasks, and save new ones"
    ),
    nuclino: tagline(
      msg`Search, create, and update pages of the team's wiki`,
      "Search, create, and update pages of the team's wiki"
    ),
    trainual: tagline(
      msg`Look up training, processes, and who completed them`,
      "Look up training, processes, and who completed them"
    ),
    "process-street": tagline(
      msg`Run workflows, assign tasks, and see where each one stands`,
      "Run workflows, assign tasks, and see where each one stands"
    ),
    "better-proposals": tagline(
      msg`Create and manage business proposals`,
      "Create and manage business proposals"
    ),
    "craft-io": tagline(
      msg`Manage roadmaps, product plans, and customer feedback`,
      "Manage roadmaps, product plans, and customer feedback"
    ),
    getaccept: tagline(
      msg`Build deal rooms, track proposals, and chase signatures`,
      "Build deal rooms, track proposals, and chase signatures"
    ),
    qwilr: tagline(
      msg`Create sales proposals and see how buyers respond`,
      "Create sales proposals and see how buyers respond"
    ),
    supademo: tagline(
      msg`Edit, personalize, and analyze interactive product demos`,
      "Edit, personalize, and analyze interactive product demos"
    ),
    "ringcentral-chat": tagline(
      msg`Read and post team messages, notes, and tasks`,
      "Read and post team messages, notes, and tasks"
    ),
    "ringcentral-phone": tagline(
      msg`Look up calls, voicemail, and faxes, and send texts`,
      "Look up calls, voicemail, and faxes, and send texts"
    ),
    quo: tagline(
      msg`Read calls and texts, and reply to contacts`,
      "Read calls and texts, and reply to contacts"
    ),
    bird: tagline(
      msg`Message customers by email, SMS, and WhatsApp`,
      "Message customers by email, SMS, and WhatsApp"
    ),
    infobip: tagline(
      msg`Send SMS, RCS, and Viber messages and check their delivery`,
      "Send SMS, RCS, and Viber messages and check their delivery"
    ),
    plivo: tagline(
      msg`Send texts, place calls, and manage phone numbers`,
      "Send texts, place calls, and manage phone numbers"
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
