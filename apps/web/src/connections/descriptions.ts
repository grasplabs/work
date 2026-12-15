import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// What each app in the catalog is for. Grasp's own connectors (`native` and
// `connector`) carry no catalog description, so `descriptionOf` returns their
// localized sentence while leaving every other connector's full catalog
// description intact for detail pages, panels, and tooltips. For compact list
// rows (`taglineOf`), curated well-known apps use short action-oriented
// taglines (typically 3-6 words, never repeating the app's name or ending in a
// period) in all five page languages, and every remaining long-tail toolkit is
// shortened deterministically (up to 6 words / 44 chars) from its catalog
// description.

/** A curated connector tagline: shown in the page's language, matched in English too. */
export interface OwnDescription {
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

const linearTagline = tagline(
  msg`Track issues, cycles, and team projects`,
  "Track issues, cycles, and team projects"
);
const notionTagline = tagline(
  msg`Search and update pages, wikis, and databases`,
  "Search and update pages, wikis, and databases"
);
const sentryTagline = tagline(
  msg`Inspect errors, stack traces, and releases`,
  "Inspect errors, stack traces, and releases"
);
const canvaTagline = tagline(
  msg`Create, review, and update team designs`,
  "Create, review, and update team designs"
);

/** Grasp's own connectors (`native` and `connector`), which have no catalog description. */
const ownBuiltInDescriptions: Readonly<
  Partial<Record<string, Readonly<Partial<Record<string, OwnDescription>>>>>
> = {
  native: {
    microsoft: tagline(
      msg`Outlook email, calendar, and OneDrive files`,
      "Outlook email, calendar, and OneDrive files"
    ),
    google: tagline(
      msg`Gmail, Google Calendar, and Drive files`,
      "Gmail, Google Calendar, and Drive files"
    ),
  },
  connector: {
    linear: linearTagline,
    notion: notionTagline,
    sentry: sentryTagline,
    canva: canvaTagline,
  },
};

/** Curated short taglines for Grasp's own connectors and the best-known Composio toolkits. */
const curatedDescriptions: Readonly<
  Partial<Record<string, Readonly<Partial<Record<string, OwnDescription>>>>>
> = {
  ...ownBuiltInDescriptions,
  composio: {
    linear: linearTagline,
    notion: notionTagline,
    sentry: sentryTagline,
    canva: canvaTagline,
    github: tagline(
      msg`Manage code, PRs, and issues`,
      "Manage code, PRs, and issues"
    ),
    googledocs: tagline(
      msg`Write and edit documents`,
      "Write and edit documents"
    ),
    outlook: tagline(
      msg`Manage email and calendar`,
      "Manage email and calendar"
    ),
    figma: tagline(
      msg`Create, review, and edit designs`,
      "Create, review, and edit designs"
    ),
    shopify: tagline(
      msg`Manage stores, products, and orders`,
      "Manage stores, products, and orders"
    ),
    calendly: tagline(
      msg`Schedule meetings and bookings`,
      "Schedule meetings and bookings"
    ),
    typeform: tagline(
      msg`Build forms and collect responses`,
      "Build forms and collect responses"
    ),
    pipedrive: tagline(
      msg`Track deals and sales pipelines`,
      "Track deals and sales pipelines"
    ),
    clickup: tagline(
      msg`Manage tasks, docs, and goals`,
      "Manage tasks, docs, and goals"
    ),
    discord: tagline(
      msg`Chat in servers and channels`,
      "Chat in servers and channels"
    ),
    linkedin: tagline(
      msg`Manage posts and company updates`,
      "Manage posts and company updates"
    ),
    youtube: tagline(
      msg`Manage videos, channels, and playlists`,
      "Manage videos, channels, and playlists"
    ),
    instagram: tagline(
      msg`Publish posts and track engagement`,
      "Publish posts and track engagement"
    ),
    facebook: tagline(
      msg`Manage pages, posts, and messages`,
      "Manage pages, posts, and messages"
    ),
    twitter: tagline(
      msg`Post updates and follow conversations`,
      "Post updates and follow conversations"
    ),
    zoho: tagline(
      msg`Manage CRM, finance, and operations`,
      "Manage CRM, finance, and operations"
    ),
    box: tagline(
      msg`Search and organize cloud files`,
      "Search and organize cloud files"
    ),
    miro: tagline(
      msg`View and organize visual boards`,
      "View and organize visual boards"
    ),
    gitlab: tagline(
      msg`Manage repositories, issues, and pipelines`,
      "Manage repositories, issues, and pipelines"
    ),
    bitbucket: tagline(
      msg`Manage repositories and pull requests`,
      "Manage repositories and pull requests"
    ),
    supabase: tagline(
      msg`Manage Postgres databases and tables`,
      "Manage Postgres databases and tables"
    ),
    snowflake: tagline(
      msg`Query cloud data warehouses`,
      "Query cloud data warehouses"
    ),
    posthog: tagline(
      msg`Track product analytics and flags`,
      "Track product analytics and flags"
    ),
    mixpanel: tagline(
      msg`Analyze user events and funnels`,
      "Analyze user events and funnels"
    ),
    amplitude: tagline(
      msg`Analyze product usage and retention`,
      "Analyze product usage and retention"
    ),
    segment: tagline(
      msg`Collect and analyze customer data`,
      "Collect and analyze customer data"
    ),
    sendgrid: tagline(
      msg`Send transactional emails`,
      "Send transactional emails"
    ),
    klaviyo: tagline(
      msg`Run email and SMS campaigns`,
      "Run email and SMS campaigns"
    ),
    webflow: tagline(
      msg`Build and publish CMS websites`,
      "Build and publish CMS websites"
    ),
    freshdesk: tagline(
      msg`Manage customer support tickets`,
      "Manage customer support tickets"
    ),
    servicenow: tagline(
      msg`Manage IT tickets and workflows`,
      "Manage IT tickets and workflows"
    ),
    workday: tagline(
      msg`Manage HR, people, and finance`,
      "Manage HR, people, and finance"
    ),
    bamboohr: tagline(
      msg`Manage employee records and leave`,
      "Manage employee records and leave"
    ),
    personio: tagline(
      msg`Manage HR, recruiting, and attendance`,
      "Manage HR, recruiting, and attendance"
    ),
    gusto: tagline(
      msg`Manage employee records and benefits`,
      "Manage employee records and benefits"
    ),
    greenhouse: tagline(
      msg`Track candidates and hiring pipelines`,
      "Track candidates and hiring pipelines"
    ),
    lever: tagline(
      msg`Manage recruiting and candidate pipelines`,
      "Manage recruiting and candidate pipelines"
    ),
    ashby: tagline(
      msg`Track applicants and hiring analytics`,
      "Track applicants and hiring analytics"
    ),
    gong: tagline(
      msg`Analyze sales calls and deals`,
      "Analyze sales calls and deals"
    ),
    apollo: tagline(
      msg`Find leads and run outreach`,
      "Find leads and run outreach"
    ),
    attio: tagline(
      msg`Manage contacts, deals, and pipelines`,
      "Manage contacts, deals, and pipelines"
    ),
    close: tagline(
      msg`Manage leads, calls, and deals`,
      "Manage leads, calls, and deals"
    ),
    copper: tagline(
      msg`Track leads, contacts, and deals`,
      "Track leads, contacts, and deals"
    ),
    pandadoc: tagline(
      msg`Create, send, and sign documents`,
      "Create, send, and sign documents"
    ),
    dropbox_sign: tagline(
      msg`Send and track e-signatures`,
      "Send and track e-signatures"
    ),
    netsuite: tagline(
      msg`Manage ERP, financials, and inventory`,
      "Manage ERP, financials, and inventory"
    ),
    paypal: tagline(
      msg`Check transactions and account activity`,
      "Check transactions and account activity"
    ),
    square: tagline(
      msg`Track orders, catalog, and sales`,
      "Track orders, catalog, and sales"
    ),
    ramp: tagline(
      msg`Track corporate cards and spend`,
      "Track corporate cards and spend"
    ),
    brex: tagline(
      msg`Manage business cards and expenses`,
      "Manage business cards and expenses"
    ),
    wise: tagline(
      msg`Check balances and exchange rates`,
      "Check balances and exchange rates"
    ),
    tableau: tagline(
      msg`Explore dashboards and visual analytics`,
      "Explore dashboards and visual analytics"
    ),
    google_analytics: tagline(
      msg`Track website traffic and conversions`,
      "Track website traffic and conversions"
    ),
    googleads: tagline(
      msg`Manage search and display ads`,
      "Manage search and display ads"
    ),
    metaads: tagline(
      msg`Manage social ad campaigns`,
      "Manage social ad campaigns"
    ),
    tiktok: tagline(
      msg`Publish videos and track performance`,
      "Publish videos and track performance"
    ),
    reddit: tagline(
      msg`Browse communities, posts, and comments`,
      "Browse communities, posts, and comments"
    ),
    spotify: tagline(
      msg`Search tracks and manage playlists`,
      "Search tracks and manage playlists"
    ),
    todoist: tagline(
      msg`Organize personal and team tasks`,
      "Organize personal and team tasks"
    ),
    coda: tagline(
      msg`Combine docs, tables, and workflows`,
      "Combine docs, tables, and workflows"
    ),
    basecamp: tagline(
      msg`Organize projects and team discussions`,
      "Organize projects and team discussions"
    ),
    wrike: tagline(
      msg`Plan projects and track deliverables`,
      "Plan projects and track deliverables"
    ),
    harvest: tagline(
      msg`Track time and project hours`,
      "Track time and project hours"
    ),
    toggl: tagline(
      msg`Track work hours and projects`,
      "Track work hours and projects"
    ),
    datadog: tagline(
      msg`Monitor logs, metrics, and alerts`,
      "Monitor logs, metrics, and alerts"
    ),
    pagerduty: tagline(
      msg`Manage incidents and on-call schedules`,
      "Manage incidents and on-call schedules"
    ),
    vercel: tagline(
      msg`Deploy web apps and previews`,
      "Deploy web apps and previews"
    ),
    cloudflare: tagline(
      msg`Manage DNS, security, and Workers`,
      "Manage DNS, security, and Workers"
    ),
    digital_ocean: tagline(
      msg`Manage cloud servers and databases`,
      "Manage cloud servers and databases"
    ),
    openai: tagline(
      msg`Generate text, code, and images`,
      "Generate text, code, and images"
    ),
    perplexityai: tagline(
      msg`Search and synthesize web answers`,
      "Search and synthesize web answers"
    ),
    elevenlabs: tagline(
      msg`Generate natural speech and audio`,
      "Generate natural speech and audio"
    ),
    brevo: tagline(
      msg`Send email and SMS campaigns`,
      "Send email and SMS campaigns"
    ),
    lemlist: tagline(
      msg`Automate personalized cold outreach`,
      "Automate personalized cold outreach"
    ),
    instantly: tagline(
      msg`Scale cold email outreach campaigns`,
      "Scale cold email outreach campaigns"
    ),
    slack: tagline(
      msg`Search channels and send messages`,
      "Search channels and send messages"
    ),
    hubspot: tagline(
      msg`Manage contacts, deals, and tickets`,
      "Manage contacts, deals, and tickets"
    ),
    salesforce: tagline(
      msg`Manage CRM accounts and opportunities`,
      "Manage CRM accounts and opportunities"
    ),
    jira: tagline(
      msg`Track issues, sprints, and backlogs`,
      "Track issues, sprints, and backlogs"
    ),
    asana: tagline(
      msg`Plan projects and track tasks`,
      "Plan projects and track tasks"
    ),
    trello: tagline(
      msg`Organize boards, lists, and cards`,
      "Organize boards, lists, and cards"
    ),
    airtable: tagline(
      msg`Manage tables, records, and views`,
      "Manage tables, records, and views"
    ),
    intercom: tagline(
      msg`Support customers with live chat`,
      "Support customers with live chat"
    ),
    zendesk: tagline(
      msg`Resolve customer support tickets`,
      "Resolve customer support tickets"
    ),
    stripe: tagline(
      msg`Track customers, products, and balances`,
      "Track customers, products, and balances"
    ),
    docusign: tagline(
      msg`Send and manage electronic signatures`,
      "Send and manage electronic signatures"
    ),
    granola: tagline(
      msg`Review and search meeting notes`,
      "Review and search meeting notes"
    ),
    zoom: tagline(
      msg`Schedule and manage video meetings`,
      "Schedule and manage video meetings"
    ),
    dropbox: tagline(
      msg`Search and organize synced files`,
      "Search and organize synced files"
    ),
    confluence: tagline(
      msg`Search and edit team wikis`,
      "Search and edit team wikis"
    ),
    mailchimp: tagline(
      msg`Build email campaigns and audiences`,
      "Build email campaigns and audiences"
    ),
    twilio: tagline(
      msg`Send SMS, voice, and alerts`,
      "Send SMS, voice, and alerts"
    ),
  },
};

/** Every curated entry as `[source, id, entry]`, for catalog integrity checks. */
export const allCuratedDescriptions = (): readonly (readonly [
  source: string,
  id: string,
  entry: OwnDescription,
])[] =>
  Object.entries(curatedDescriptions).flatMap(([source, byId]) =>
    byId === undefined
      ? []
      : Object.entries(byId).flatMap(([id, entry]) =>
          entry === undefined ? [] : ([[source, id, entry]] as const)
        )
  );

/** Maximum words kept by {@link shortTagline} for long-tail catalog descriptions. */
const maxTaglineWords = 6;
/** Soft character budget kept by {@link shortTagline} so rows fit without truncating mid-word. */
const maxTaglineChars = 44;

const regexSpecial = /[.*+?^${}()|[\]\\]/gu;
const escapeRegex = (text: string): string =>
  text.replaceAll(regexSpecial, String.raw`\$&`);

/** Boilerplate marketing adjectives stripped from the start of a catalog tagline. */
const fluffAdjectives = new Set([
  "advanced",
  "ai-driven",
  "ai-powered",
  "all-in-one",
  "automated",
  "best",
  "best-in-class",
  "cloud-based",
  "collaborative",
  "complete",
  "comprehensive",
  "cross-platform",
  "customizable",
  "cutting-edge",
  "digital",
  "easiest",
  "easy-to-use",
  "end-to-end",
  "enterprise",
  "enterprise-grade",
  "fast",
  "fastest",
  "favorite",
  "favourite",
  "flexible",
  "free",
  "full-featured",
  "global",
  "hosted",
  "innovative",
  "integrated",
  "intelligent",
  "intuitive",
  "leading",
  "lightweight",
  "modern",
  "multi-channel",
  "next-gen",
  "next-generation",
  "number-one",
  "omnichannel",
  "online",
  "open-source",
  "popular",
  "powerful",
  "premier",
  "reliable",
  "robust",
  "scalable",
  "secure",
  "simple",
  "simplest",
  "smart",
  "smartest",
  "streamlined",
  "top",
  "trusted",
  "ultimate",
  "unified",
  "user-friendly",
  "versatile",
  "web-based",
  "world-class",
]);

/** Words never left dangling at the end of a shortened tagline. */
const trailingStopwords = new Set([
  "a",
  "about",
  "across",
  "after",
  "an",
  "and",
  "around",
  "as",
  "at",
  "before",
  "between",
  "by",
  "during",
  "for",
  "from",
  "in",
  "into",
  "of",
  "on",
  "or",
  "our",
  "over",
  "that",
  "the",
  "their",
  "through",
  "to",
  "under",
  "using",
  "via",
  "where",
  "which",
  "who",
  "with",
  "within",
  "without",
  "your",
  "&",
  "-",
  "–",
  "—",
  "/",
]);

/** Introducers where a truncated phrase backs up cleanly instead of stopping mid-phrase. */
const phraseIntroducers = new Set([
  "about",
  "across",
  "and",
  "as",
  "at",
  "by",
  "focusing",
  "for",
  "from",
  "in",
  "including",
  "into",
  "like",
  "of",
  "on",
  "onto",
  "or",
  "that",
  "through",
  "to",
  "using",
  "via",
  "when",
  "where",
  "which",
  "while",
  "who",
  "whose",
  "with",
  "without",
]);

/** Lowercase proper technical names whose leading letter stays lowercase. */
const lowercaseProperNames = new Set([
  "curl",
  "ffmpeg",
  "git",
  "jq",
  "kubectl",
  "npm",
  "pnpm",
  "ssh",
]);

const barePreposition = /^(?:with|to|for|in|on|into|from|by|at)\s+/iu;
const leadingArticle = /^(?:a|an|the)\s+/iu;
const genericSubject = String.raw`(?:[A-Z][\w.-]*(?:\s+[A-Z][\w.-]*){0,2}|This\s+(?:app|tool|platform|service|connector|integration))`;
const audience = String.raw`(?:teams|users|businesses|companies|organizations|developers|people|customers|you)`;
const leadingVerbs = String.raw`(?:offers|provides|enables|helps|lets|allows|delivers|automates|simplifies|streamlines|connects|integrates)`;
const genericVerbs = String.raw`(?:offers|provides|delivers|automates|simplifies|streamlines)`;
const genericWrapper =
  /^(?:(?:a|an|the)\s+)?(?:platform|tool|app|service|solution|software|workspace|system|suite)\s+(?:to\s+help\s+(?:(?:you|teams|users|businesses|companies|organizations|developers|people)\s+)?|that\s+(?:helps|lets|allows|enables)\s+(?:you|teams|users|businesses|companies|organizations|developers|people)\s+(?:to\s+)?|designed\s+to\s+|built\s+to\s+)/iu;

const genericBoilerplate: readonly RegExp[] = [
  new RegExp(String.raw`^Use\s+${genericSubject}\s+to\s+`, "u"),
  new RegExp(String.raw`^${genericSubject}\s+is\s+(?:a|an|the)\s+`, "u"),
  new RegExp(
    String.raw`^${genericSubject}\s+(?:helps|lets|allows|enables)\s+${audience}\s+(?:to\s+)?`,
    "u"
  ),
  new RegExp(
    String.raw`^${genericSubject}\s+${genericVerbs}\s+(?:(?:a|an|the|your)\s+)?`,
    "u"
  ),
];

const sentenceBoundary = /(?<!\b[A-Za-z])[.!?]\s+|;\s+|\s+[—–]\s+|\s+\(/u;

/** Clause boundaries cut once at least two words precede them. */
const twoWordClause =
  /,\s+|\s+(?:that|which|with|providing|offering|handling|enabling|helping|designed|built|used|featuring|allowing|integrating|powering|combining|supporting|where|focusing|focused|specializing|specialized|tailored|geared|aimed|dedicated|including|from|across|without|through)\s+|\s+to\s+(?:help|streamline|automate|simplify)\s+|\s+for\s+[a-z]+ing\b/giu;

/** Prepositional boundaries cut once at least three words precede them. */
const threeWordClause = /\s+(?:for|to)\s+/giu;

const commaListContinuation = /^,\s+(?:and|or)\b/iu;

interface NamedMatcher {
  stripPatterns: readonly RegExp[];
  subjectPrefix: RegExp;
  anyVerbPrefix: RegExp;
}

const maxCachedNames = 512;
const namedMatcherCache = new Map<string, NamedMatcher>();

const namedMatcherFor = (trimmedName: string): NamedMatcher => {
  const cached = namedMatcherCache.get(trimmedName);
  if (cached !== undefined) {
    return cached;
  }
  const subject = String.raw`${escapeRegex(trimmedName)}(?:\s+(?:API|app|platform|integration))?`;
  const built: NamedMatcher = {
    stripPatterns: [
      new RegExp(
        String.raw`^(?:Use|Connect|Integrate)\s+${subject}\s+to\s+`,
        "iu"
      ),
      new RegExp(String.raw`^${subject}\s+is\s+(?:(?:a|an|the)\s+)?`, "iu"),
      new RegExp(String.raw`^${subject},\s+(?:a|an|the)\s+`, "iu"),
      new RegExp(
        String.raw`^${subject}\s+(?:helps|lets|allows|enables)\s+${audience}\s+(?:to\s+)?`,
        "iu"
      ),
      new RegExp(
        String.raw`^${subject}\s+${leadingVerbs}\s+(?:(?:a|an|the|your)\s+)?`,
        "iu"
      ),
      new RegExp(String.raw`^${subject}\s*[-–—:]\s+`, "iu"),
    ],
    subjectPrefix: new RegExp(String.raw`^${subject}\s+`, "iu"),
    anyVerbPrefix: new RegExp(
      String.raw`^${subject}\s+(?=(?:[a-z]{3,}s|has|does|goes|can|will)\b)`,
      "iu"
    ),
  };
  if (namedMatcherCache.size >= maxCachedNames) {
    namedMatcherCache.clear();
  }
  namedMatcherCache.set(trimmedName, built);
  return built;
};

const wordCount = (text: string): number =>
  text.trim() === "" ? 0 : text.trim().split(/\s+/u).length;

/** Strips leading `"{Name} is a/an ..."`, `"{Name} <verb> ..."`, or `"Use {Name} to ..."` boilerplate. */
const stripBoilerplate = (text: string, name?: string): string => {
  let result = text;
  const trimmedName = name?.trim() ?? "";
  let strippedLead = false;

  if (trimmedName !== "") {
    const { stripPatterns, subjectPrefix, anyVerbPrefix } =
      namedMatcherFor(trimmedName);
    for (const pattern of stripPatterns) {
      const match = pattern.exec(result);
      if (match !== null) {
        const rest = result.slice(match[0].length);
        if (rest !== "" && !barePreposition.test(rest)) {
          result = rest;
          strippedLead = true;
          break;
        }
        // e.g. "Foo integrates with Slack": keep the verb, drop only the name.
        const subjectOnly = subjectPrefix.exec(result);
        if (subjectOnly !== null) {
          result = result.slice(subjectOnly[0].length);
          strippedLead = true;
          break;
        }
      }
    }
    if (!strippedLead) {
      // Any other third-person verb after the app name ("iCloud stores photos", "Mem0 assists with ...").
      const verbLead = anyVerbPrefix.exec(result);
      if (verbLead !== null) {
        result = result.slice(verbLead[0].length);
        strippedLead = true;
      }
    }
  }

  if (!strippedLead) {
    for (const pattern of genericBoilerplate) {
      const match = pattern.exec(result);
      if (match !== null) {
        const rest = result.slice(match[0].length);
        if (rest !== "" && !barePreposition.test(rest)) {
          result = rest;
          break;
        }
      }
    }
  }

  const wrapper = genericWrapper.exec(result);
  if (wrapper !== null && wordCount(result.slice(wrapper[0].length)) >= 2) {
    result = result.slice(wrapper[0].length);
  }

  const article = leadingArticle.exec(result);
  if (article !== null) {
    const rest = result.slice(article[0].length);
    if (wordCount(rest) >= 2) {
      result = rest;
    }
  }

  return result;
};

/** Strips leading marketing adjectives while at least two words remain. */
const stripLeadingFluff = (text: string): string => {
  let current = text;
  while (wordCount(current) > 2) {
    const firstSpace = current.indexOf(" ");
    if (firstSpace === -1) {
      break;
    }
    const token = current
      .slice(0, firstSpace)
      .replace(/,+$/u, "")
      .toLowerCase();
    if (!fluffAdjectives.has(token)) {
      break;
    }
    let next = current.slice(firstSpace + 1).trimStart();
    if (/^and\s+/iu.test(next)) {
      const afterAnd = next.replace(/^and\s+/iu, "");
      const nextWord = afterAnd
        .split(" ")[0]
        ?.replace(/,+$/u, "")
        .toLowerCase();
      if (nextWord !== undefined && fluffAdjectives.has(nextWord)) {
        next = afterAnd;
      }
    }
    if (wordCount(next) < 2) {
      break;
    }
    current = next;
  }
  return current;
};

/** Finds the earliest match of `pattern` with at least `minWords` before it (never leaving just `name` or breaking an "X, Y, and Z" list). */
const earliestBoundary = (
  text: string,
  pattern: RegExp,
  minWords: number,
  lowerName: string
): number | undefined => {
  pattern.lastIndex = 0;
  for (
    let match = pattern.exec(text);
    match !== null;
    match = pattern.exec(text)
  ) {
    const prefix = text.slice(0, match.index).trim();
    const isComma = match[0].startsWith(",");
    if (
      isComma &&
      (prefix.includes(",") ||
        commaListContinuation.test(text.slice(match.index)))
    ) {
      continue;
    }
    if (
      wordCount(prefix) >= minWords &&
      (lowerName === "" || prefix.toLowerCase() !== lowerName)
    ) {
      return match.index;
    }
  }
  return undefined;
};

/** Cuts a description at the first sentence or subordinate clause boundary. */
const cutAtClause = (text: string, name?: string): string => {
  const lowerName = name?.trim().toLowerCase() ?? "";
  let cut = text;
  const sentence = sentenceBoundary.exec(cut);
  if (sentence !== null && wordCount(cut.slice(0, sentence.index)) >= 2) {
    cut = cut.slice(0, sentence.index);
  }
  const atTwo = earliestBoundary(cut, twoWordClause, 2, lowerName);
  const atThree = earliestBoundary(cut, threeWordClause, 3, lowerName);
  const boundary =
    atTwo !== undefined && atThree !== undefined
      ? Math.min(atTwo, atThree)
      : (atTwo ?? atThree);
  return boundary === undefined ? cut : cut.slice(0, boundary);
};

/** When a phrase had to be truncated by the cap, backs up to the last safe phrase introducer rather than cutting mid-phrase or mid-list. */
const backUpFromMidPhrase = (kept: readonly string[]): string[] => {
  for (let i = kept.length - 1; i >= 2; i -= 1) {
    const word = (kept[i] ?? "").replace(/[.,;:!?…]+$/u, "").toLowerCase();
    if (
      (word === "and" || word === "or") &&
      (kept[i - 1] ?? "").endsWith(",")
    ) {
      continue;
    }
    if (phraseIntroducers.has(word)) {
      return kept.slice(0, i);
    }
  }
  return [...kept];
};

/** Caps `text` to the word and character budgets without mid-phrase cuts, dangling prepositions, or trailing punctuation. */
const capWords = (text: string): string => {
  const cleaned = text.replace(/[.,;:!?…]+$/u, "").trim();
  if (cleaned === "") {
    return "";
  }
  const words = cleaned.split(/\s+/u);
  const kept: string[] = [];
  let length = 0;
  for (const word of words) {
    if (kept.length >= maxTaglineWords) {
      break;
    }
    const nextLength =
      kept.length === 0 ? word.length : length + 1 + word.length;
    if (kept.length >= 2 && nextLength > maxTaglineChars) {
      break;
    }
    kept.push(word);
    length = nextLength;
  }
  const trimmed = kept.length < words.length ? backUpFromMidPhrase(kept) : kept;
  while (trimmed.length > 0) {
    const last = (trimmed.at(-1) ?? "").replace(/[.,;:!?…–—-]+$/u, "");
    if (last === "") {
      trimmed.pop();
      continue;
    }
    trimmed[trimmed.length - 1] = last;
    if (trimmed.length > 1 && trailingStopwords.has(last.toLowerCase())) {
      trimmed.pop();
      continue;
    }
    break;
  }
  return trimmed.join(" ");
};

const capitalize = (text: string): string => {
  if (text === "") {
    return "";
  }
  const firstWord = text.split(/\s+/u)[0] ?? "";
  if (/^[a-z]+[A-Z]/u.test(firstWord) || lowercaseProperNames.has(firstWord)) {
    return text;
  }
  return `${text.slice(0, 1).toLocaleUpperCase()}${text.slice(1)}`;
};

/**
 * Turns a verbose catalog description into a short, crisp tagline without
 * repeating the app's name, breaking lists, or ending mid-phrase.
 */
export const shortTagline = (description: string, name?: string): string => {
  const normalized = description.trim().replaceAll(/\s+/gu, " ");
  if (normalized === "") {
    return "";
  }
  const withoutLead = stripBoilerplate(normalized, name);
  const withoutFluff = stripLeadingFluff(withoutLead);
  const clause = cutAtClause(withoutFluff, name);
  return capitalize(capWords(clause));
};

/** A catalog entry, as far as what it is for goes. */
interface Described {
  source: string;
  id: string;
  name?: string;
  description?: string | null;
}

const lookupIn = (
  table: Readonly<
    Partial<Record<string, Readonly<Partial<Record<string, OwnDescription>>>>>
  >,
  { source, id }: Described
): OwnDescription | undefined => {
  const ofSource = Object.hasOwn(table, source) ? table[source] : undefined;
  return ofSource !== undefined && Object.hasOwn(ofSource, id)
    ? ofSource[id]
    : undefined;
};

/**
 * What a catalog entry is for, in full: Grasp's own connectors in the web's
 * words, and any other entry as the catalog describes it. Used on the
 * connector's own page, side panel, and hover tooltip.
 */
export const descriptionOf = (entry: Described): string | null => {
  const own = lookupIn(ownBuiltInDescriptions, entry);
  return own === undefined ? (entry.description ?? null) : i18n._(own.words);
};

/**
 * What a catalog entry is for, in a short tagline for compact list rows:
 * curated in the page's language where we have one, otherwise shortened
 * deterministically from the catalog's description.
 */
export const taglineOf = (entry: Described): string | null => {
  const curated = lookupIn(curatedDescriptions, entry);
  if (curated !== undefined) {
    return i18n._(curated.words);
  }
  if (entry.description === null || entry.description === undefined) {
    return null;
  }
  const shortened = shortTagline(entry.description, entry.name);
  return shortened === "" ? null : shortened;
};

/**
 * What a catalog entry is for, as text that typed words are matched
 * against: curated taglines in both the page's language and English, plus the
 * raw catalog description so keyword search finds every app cleanly.
 */
export const matchedDescriptionOf = (entry: Described): string => {
  const curated = lookupIn(curatedDescriptions, entry);
  if (curated === undefined) {
    return entry.description ?? "";
  }
  const words = `${i18n._(curated.words)} ${curated.english}`;
  const raw = entry.description?.trim() ?? "";
  return raw === "" ? words : `${words} ${raw}`;
};
