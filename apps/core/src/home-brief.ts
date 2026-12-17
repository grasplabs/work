import { selectSkills } from "@grasp-os/brain-next/skills";
import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  homeBriefFormat,
  homeBriefLimits,
  homePreferencesLimits,
} from "@grasp-os/shared/home-preferences";
import type {
  BriefAttendee,
  BriefResponse,
  HomeBrief,
  HomeBriefEntry,
  HomePreferences,
  RelatedThread,
  ReplyBriefEntry,
} from "@grasp-os/shared/home-preferences";
import {
  homeSkillLimits,
  homeTriageCardSchema,
  homeTriageSourceSchema,
} from "@grasp-os/shared/home-skills";
import type { HomeTriageCard } from "@grasp-os/shared/home-skills";
import type { ConnectionId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import type { Identity } from "@grasp-os/shared/rpc";
import type { SyncAbout } from "@grasp-os/shared/sync";
import { and, eq, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { defaultTreeAdapter, parse } from "parse5";
import type { DefaultTreeAdapterTypes, TreeAdapter } from "parse5";
import { z } from "zod";

import { signInConfig } from "./auth/config.ts";
import { activeMember } from "./auth/membership-sql.ts";
import { ownSyncedReaderAs } from "./brain-next.ts";
import type { AboutAfter, AboutSource, OwnSyncedReader } from "./brain-next.ts";
import type { HomeSkillCard } from "./brain-skills.ts";
import { companyMidnightsBetween } from "./company-day.ts";
import { connectionOwnersOf } from "./connections.ts";
import { homeItemState, personErasures, users } from "./db/core/schema.ts";
import { holds } from "./db/d1.ts";
import { workspace } from "./durable-objects.ts";
import { homeBriefMailWindowMs } from "./home-brief-cache.ts";
import type { HomeBriefThreadDecision } from "./home-brief-cache.ts";
import { homeReachOf, ownAddressesOf } from "./home-calls.ts";
import type { BriefUsableConnection } from "./home-choices.ts";
import { minimizeInboxEvidence } from "./home-decision.ts";
import {
  automaticReply,
  automaticSubject,
  consequential,
  machineSender,
  needsAttention,
  needsNobody,
  ownWordsOf,
  redactMail,
  triageTextMax,
} from "./home-mail-text.ts";
import type { ShadowCandidate, ShadowSample } from "./home-shadow.ts";
import { resolveHomeSkillsForPerson } from "./home-skills-resolve.ts";
import { buildHomeTriagePrompt, promptJsonOf } from "./home-skills.ts";
import type { HomePrompt, HomeSkill, HomeSkills } from "./home-skills.ts";
import { activeSmallModel, homeModelCall } from "./home-spend.ts";
import type { HomeCaller } from "./home-spend.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { ownedBy } from "./ungranted-reads.ts";

// A person's Home brief, refreshed when they ask ("Look again", preceded by a
// bounded live delta sync in home-rpc.ts) and proactively in the background on
// the dedicated `home.auto_refresh` clock task (home-auto-refresh.ts) when
// `brain.sync` ingests new
// personal mail or calendar items for people who already have a brief or saved
// Home preferences (debounced to `homeBriefAutoMinIntervalMs`): their meetings
// today and tomorrow, and the mail that waits for their answer, from the
// connections they chose for Home and can still use. Theirs alone, kept only
// in their own Workspace object alongside its per-thread triage cache
// (`home_brief_threads`).
//
// What it reads: the facts a person's own mail and calendar syncs keep
// with each item (`SyncAbout`: a message's thread, sender, recipients,
// whether they sent it and whether a machine did; an event's start, title
// and whether their answer is pending), by the time they are about, on
// the Brain's index of them (`ownSyncedReaderAs`). Meetings come from those
// facts alone, with no model: their title, start and whether the person
// still has to answer. Mail is grouped by thread; a thread whose latest
// human message the person sent is left out unless newer automation needs
// attention. Up to `candidatesMax` messages are read for `shortlistMax` places,
// without what it quotes (home-mail-text.ts). One that can need nobody (a
// newsletter, a calendar's word on an invitation, a bare "Thanks") costs no
// model; the rest the organization's model for small tasks turns into cards
// by `home-triage` (home-skills.ts), as the person's own listing has that
// skill, the policies and the skills a card may be routed to. Preparing a
// card is home-drafts.ts; what Home may spend is home-spend.ts. "Today" is
// the organization's day, in its time zone (company-day.ts): there is no
// zone of a person's own.
//
// What it can't list yet, and leaves out rather than list wrong:
//
// - A repeating Google Calendar event is one item, its rule in its text
//   (calendar-items.ts): only its first time and the times changed one by
//   one are kept as facts. Its other times are not listed. Outlook's sync
//   keeps each time as an item of its own, so all of Outlook's are.
// - An all-day event has no time to list, and its facts don't say it is
//   one; the event's text, as the calendar syncs write it, does
//   (`saysAllDay`), so each event's text is read for that and nothing
//   else, and an all-day one is left out. A meeting at midnight is a
//   meeting. Read so until the calendar syncs' facts say it themselves
//   (the next connector change), which ends the read.
//
// How it can fail, and what holds:
//
// - A synced item is written by anyone who can mail or invite them, so its
//   words may try to steer the brief. A mail's text goes to the model as
//   JSON data between tags, its `<` and `>` escaped so no item closes them,
//   with no tools, and the model answers in a schema: for each card, the
//   thread's number in core's own list, a title, a line and which skills
//   would help. Core keeps only numbers it listed and skills the person
//   has, maps them to its own keys and cites, and never takes a key from
//   the answer. A message can still lead the model to word another
//   thread's entry with its own words (thread A's line saying what B
//   asked): the line cites A, which the person opens to find it isn't so,
//   and nothing in core acts on a line. It can also have a thread joined to
//   a card it has nothing to do with, which the card names, and a reply
//   goes to the card's own thread alone; and an open card goes only when
//   someone on that very card wrote again (`settledBy`). What reaches the
//   model is the person's own mail, sent as their own work through core's
//   gateway to the organization's own provider, as their chat would.
// - A meeting's title is written by whoever sent the invitation and goes
//   into the brief with no model between: it gets the same cleaning as a
//   line a model wrote. Every line is folded to one plain line, with
//   nothing in it no one sees (`unseen`: format and bidi controls, tag
//   characters) and no quotation mark (`quoteMark`), and a line that names
//   an address as `namesAddress` reads one (a scheme, a host name or IPv4
//   address anywhere in a word, an email address, a phone number written
//   with "+", with the look-alike dots it lists read as dots) is dropped,
//   so a meeting titled with a link is not listed. The model is told never
//   to name a file, site, address or phone number, so the filter is a
//   backstop, not a guarantee: an address written another way ("evil dot
//   com", full-width letters, a phone number without "+", IPv6) can still
//   appear as words. A line may word an instruction ("Wire the money to
//   the new account"): it stays words, plain text with no link in it, and
//   nothing in core acts on it. At worst a hostile item words the brief
//   badly, for the person who received it, as their own calendar or
//   mailbox shows it to them.
// - A connection they chose and can no longer use (disconnected, hidden by
//   an admin, or a shared one kept before Home was theirs alone) is
//   checked at each run, not when they chose it: only one of their own
//   they can use now is read.
// - Another person's items, or the company's: Home is offered only the
//   connections the person connected themself (home-rpc.ts), and every
//   read is of their own store alone (`ownSyncedReaderAs`), never the
//   shared Brain; the facts are kept only there, of their own syncs, so
//   naming a connection grants nothing. Only an address connect keeps for
//   a connection of their own is given to the model as theirs.
// - An item deleted or erased between its listing and its read: left out,
//   before the model is told of it.
// - Staff or an admin reading someone's brief: it is kept only in that
//   person's Workspace object, which only their own session reaches.
// - Size: what a brief reads is bounded for each connection
//   (`perConnection`) and for the brief as a whole (`briefReads`, with
//   the worst case in calls, well under a Worker's 1,000 subrequests), and
//   the brief says where it stopped (`more`, `meetingsLeft`). Only the
//   person's own connections are read, with their reader resolved once.
//   Meetings and mail each have their own room (`meetingsMax`,
//   `shortlistMax`), so a flood of invitations pushes out no mail. What
//   the model is told of a thread is bounded before its text: the
//   subject cut to a line, the sender, whether the person is a recipient
//   and a few others; the topics and the person's addresses likewise.
//   What a small model takes is shared among the threads (`shareOf`),
//   counted in UTF-8 bytes, which no script makes more tokens of, and a
//   thread's text gets what its head leaves. Texts and connections are read
//   `fewAtATime`. Nothing caps what a person may keep.
// - Two presses at once, or a run that dies: the claim and its lapse
//   (workspace.ts, `claimHomeBrief`).
// - Their erasure while a run is under way: home-rpc.ts checks it after
//   the brief is kept; a read of their store after it began fails, and the
//   last brief stays as it was.

/** Version of the mail-triage prompt and output shape; bump to invalidate cached verdicts. */
const briefPromptVersion = 7;

/**
 * Most threads the model weighs in a run. Deferred mail remains
 * unsettled, including anything read past this cut.
 */
const shortlistMax = 12;

/** Most threads read to find them: what needs nobody (`needsNobody`) takes none of the model's room. */
const candidatesMax = 48;

/** Most cards already open the model is told of. */
const toldMax = 20;

/** Most meetings a brief lists: they never take the room of mail that waits, nor mail theirs. */
const meetingsMax = 12;

/** Most mail a brief lists, the most pressing first. */
const repliesMax = homeBriefLimits.maxEntries - meetingsMax;

/**
 * Most tokens a triage answers, what it thinks first among them: a little
 * for itself and some for each thread.
 */
const triageAnswer = { base: 1000, thread: 250 };

/**
 * What one connection may read: pages of its events for today and
 * tomorrow (earliest first), event texts read to tell an all-day event
 * from a meeting (`saysAllDay`).
 */
const perConnection = {
  eventPages: 2,
  eventTexts: 2 * meetingsMax,
};

/**
 * What one brief may read across all its connections (`Budget`), as a
 * Worker's invocation, and so the RPC socket a brief is made on, may make
 * at most 1,000 subrequests (D1, connect, each Durable Object call). Only
 * the person's own connections are read: a shared one keeps nothing in
 * their own store. Each read of the Brain is one call to their own store,
 * their reader resolved once (`ownSyncedReaderAs`). The worst case of a
 * brief, in calls:
 *
 * - their reader, once: a D1 batch, connect's account reads and one look
 *   per 100 shared audiences at whose they are, under 10;
 * - whose each connection is, including the recheck after triage: 2 per 100;
 * - the model's settings and the organization's days: under 5;
 * - `ownConnections` own connections, each at most one read of whether it
 *   holds anything: 8;
 * - `eventPages` pages of events, `eventTexts` event texts, `mailPages`
 *   pages of mail and `candidatesMax` mail texts: 200 + 48 + 40 + 48 = 336;
 * - colleagues among the listed senders: 1 D1 query;
 * - what their connections let Home do and their Home skills: under 25;
 * - which cards the person set aside: 2;
 * - the model call through core's gateway, and what Home spent: under 18.
 *
 * The eight-mailbox short-page test exhausts the mail page and both text
 * budgets with seven delta fetches unavailable. It measures 150 Brain calls
 * (48 pages, 96 synced texts, 6 other reads) and 7 Connect calls, with a
 * single triage. These counts exclude D1 and Workspace. Page attempts
 * consume budget before the call, including a failed read that aborts it.
 * Under 420 for the brief, and under 470 with what home-rpc.ts reads and
 * writes around it (the person, their connections, their object):
 * well under 1,000. Past a bound, the brief says so (`more`,
 * `meetingsLeft`).
 */
const briefReads = {
  ownConnections: 8,
  eventPages: homePreferencesLimits.maxConnections * perConnection.eventPages,
  eventTexts: 48,
  mailPages: 40,
} as const;

/** What a brief may still read (`briefReads`), taken as it reads. */
type Budget = { -readonly [Read in keyof typeof briefReads]: number };

/** Takes one read of `read` from `budget`: whether there was one left. */
const take = (budget: Budget, read: keyof Budget): boolean => {
  if (budget[read] <= 0) {
    return false;
  }
  budget[read] -= 1;
  return true;
};

/** How many reads of one kind (texts, connections) run at once. */
const fewAtATime = 4;

/** Most skills the model is told a card may be routed to. */
const spokesMax = 8;

/** Most characters of what each of them says it is for. */
const spokeLineMax = 100;

/** Most characters of a thread's subject the model reads. */
const subjectMax = 120;

/** Most recipients of a thread's latest message named to the model, besides whether the person is one. */
const recipientsMax = 2;

/** Most of the person's own addresses named to the model. */
const youMax = 8;

/** Most UTF-8 bytes of each list of topics the model reads ("show", "leaveOut"). */
const topicsBytesMax = 2000;

/** The longest the model may take: well inside a claim (`homeBriefClaimMs`). */
const briefTimeoutMs = 5 * 60 * 1000;

/**
 * What a small model takes, as no catalog says which model the gateway
 * routes a small call to before it is made: small enough for any model a
 * client could name, less the answer kept free in it.
 */
const smallWindow = { tokens: 32_000, answer: 4096 };

/** A connection the brief reads: its ID, what it reaches, and its account. */
export interface BriefConnection {
  id: ConnectionId;
  name: string;
  source: string | null;
  provider: string | null;
  account: string | null;
  /**
   * The addresses the person sends from at it, in lower case, as connect
   * keeps them (`connectionOwnersOf`).
   */
  own: ReadonlySet<string>;
}

/** Of `addresses`, those of people in the organization now. */
export const colleaguesAmong = async (
  env: Env,
  addresses: readonly string[]
): Promise<Set<string>> => {
  if (addresses.length === 0) {
    return new Set();
  }
  const emails = new Set(addresses.map((address) => address.toLowerCase()));
  const found = await drizzle(env.DB)
    .select({ email: users.email })
    .from(users)
    .where(
      and(
        sql`lower(${users.email}) IN (SELECT value FROM json_each(${JSON.stringify([...emails])}))`,
        activeMember(env, users.id)
      )
    );
  return new Set(found.map(({ email }) => email.toLowerCase()));
};

// Only provider facts from the person's selected syncs count. Never infer
// participation from a From header, a quote, or an invitation description.
interface Contacts {
  calendar: Set<string>;
  colleagues: Set<string>;
  sent: Map<string, number[]>;
}

/** A message the brief read, and where it came from. */
interface ListedMessage {
  connection: BriefConnection;
  source: AboutSource;
  about: Extract<SyncAbout, { thread: string }>;
}

/**
 * A thread that may wait for the person's answer: its latest message, how
 * many of its messages were read, and the cite keys of its latest few
 * (`maxCitations`), latest first. Keep automatic notices since the last
 * human turn separately, so a receipt cannot hide the request behind it.
 */
interface Thread {
  key: string;
  connection: BriefConnection;
  latest: ListedMessage;
  priorAnswered?: boolean;
  /** A machine response may leave an earlier human request outstanding. */
  priorHuman?: Thread;
  /** A vacation response may be recognizable only once we read the body. */
  preceding?: ListedMessage | "sent";
  notices?: Thread[];
  participatedInThread: boolean;
  messages: number;
  cites: string[];
}

/** Whether `about` is a mail's facts. */
const isMail = (
  about: SyncAbout
): about is Extract<SyncAbout, { thread: string }> => "thread" in about;

/** Whether `about` is an event's facts. */
const isEvent = (
  about: SyncAbout
): about is Extract<SyncAbout, { pending: boolean }> => "pending" in about;

/**
 * A source's key without its generation (brain-sync.ts `keyOf`: the
 * connection, the generation, the item's hash): the same item under a key
 * an erasure moved it to is the same item.
 */
const itemOf = (source: AboutSource["source"]): string => {
  const [connection = "", , item = ""] = source.id.split("/");
  return `${connection}/${item}`;
};

/** The Brain's key of a source, as an entry cites it. */
const citeKeyOf = ({ source }: AboutSource): string =>
  `${source.producer}:${source.id}`;

const mailAddressSchema = z.email().max(254);

/** An address as one, in lower case, or null for what doesn't parse as one. */
const addressOf = (text: string | null): string | null => {
  const parsed = mailAddressSchema.safeParse(text?.trim());
  return parsed.success ? parsed.data.toLowerCase() : null;
};

/** Each sent message counts once per recipient and once per domain. */
const rememberSent = (contacts: Contacts, about: ListedMessage["about"]) => {
  const keys = new Set<string>();
  for (const to of about.to) {
    const address = addressOf(to);
    if (address !== null) {
      keys.add(address);
      keys.add(address.slice(address.lastIndexOf("@")));
    }
  }
  for (const key of keys) {
    const times = contacts.sent.get(key) ?? [];
    times.push(Date.parse(about.at));
    contacts.sent.set(key, times);
  }
};

/** `each` of `items`, `fewAtATime` at once, in order. */
const inTurns = async <T, R>(
  items: readonly T[],
  each: (item: T) => Promise<R>
): Promise<R[]> => {
  const done: R[] = [];
  for (let at = 0; at < items.length; at += fewAtATime) {
    done.push(
      // oxlint-disable-next-line no-await-in-loop -- a few at a time, by design
      ...(await Promise.all(items.slice(at, at + fewAtATime).map(each)))
    );
  }
  return done;
};

/** Calendar pages stay in preference order, independent of the mail rotation. */
const listEvents = async (
  reader: OwnSyncedReader,
  connection: BriefConnection,
  { from, until }: { from: Date; until: Date },
  budget: Budget
) => {
  const listed: AboutSource[] = [];
  let after: AboutAfter | undefined;
  for (
    let read = 0;
    read < perConnection.eventPages && take(budget, "eventPages");
    read += 1
  ) {
    // oxlint-disable-next-line no-await-in-loop -- each page names where the next starts
    const { sources, next } = await reader.about(connection.id, {
      kind: "event",
      from,
      until,
      order: "earliest",
      ...(after === undefined ? {} : { after }),
    });
    listed.push(...sources);
    if (next === null) {
      return { listed, more: false };
    }
    after = next;
  }
  return { listed, more: true };
};

/** Unforgeable first header line written by v2 calendar syncs before any sender-controlled field. */
const calendarV2Format = "Format: calendar-v2";

/**
 * Extracts the connector-written body from a stored Brain item.
 * `brain-sync.ts` stores every synced item as `${item.title}\n\n${body}`
 * (well-formed). Stripping the exact `${aboutTitle}\n\n` prefix (never
 * splitting on the first `\n\n`) ensures a pre-v2 item whose title contains
 * `\n\nFormat: ...`, equals `Format: ...`, or differs from `aboutTitle` can
 * never spoof connector headers from line 0.
 */
const syncedPayloadOf = (
  storedText: string,
  aboutTitle: string
): { payload: string; matched: boolean } => {
  const prefix = `${aboutTitle}\n\n`.toWellFormed();
  if (storedText.startsWith(prefix)) {
    return { payload: storedText.slice(prefix.length), matched: true };
  }
  return { payload: storedText, matched: false };
};

/** Calendar item body after stripping `brain-sync.ts`'s `${aboutTitle}\n\n` prefix when present. */
const calendarPayloadOf = (storedText: string, aboutTitle: string): string =>
  syncedPayloadOf(storedText, aboutTitle).payload;

/** Whether a stored calendar event's payload was written in v2 format. */
const isCalendarV2 = (payload: string): boolean =>
  payload === calendarV2Format || payload.startsWith(`${calendarV2Format}\n`);

/** Header lines of a synced item's text: everything before the first blank line. */
const headerLinesOf = (text: string): string[] =>
  (text.split("\n\n", 1)[0] ?? "").split("\n");

/**
 * Whether an event's text says it lasts all day, by the lines the
 * calendar syncs write above its description, which ends them with an
 * empty line: Google's start as a date with no time (`Start: 2027-03-28`,
 * google-workspace calendar-items.ts `whenOf`), Outlook's `All day: yes`
 * (microsoft-365 calendar-items.ts `textOf`). An invitation's title is one
 * of those lines and could break into more: at worst its sender hides
 * their own invitation from the brief, as a meeting shown is shown at the
 * start its facts give, never one read here.
 */
const saysAllDay = (text: string): boolean =>
  headerLinesOf(text).some(
    (line) =>
      line === "All day: yes" ||
      /^Start: \d{4}-\d{2}-\d{2}(?: \(|$)/u.test(line)
  );

/**
 * The end time of a synced calendar event from its `End:` header line, as
 * ISO 8601 when it parses to a valid instant after `startIso`: Google's
 * `2027-03-28T09:30:00+01:00 (Zone)` or Outlook's
 * `2027-03-28T09:30:00.0000000 UTC`. Null when missing or unreadable.
 */
const endOf = (text: string, startIso: string): string | null => {
  const raw = headerLinesOf(text)
    .find((line) => line.startsWith("End: "))
    ?.slice("End: ".length, "End: ".length + 64)
    .trim();
  if (raw === undefined || raw === "") {
    return null;
  }
  const [first = "", second = ""] = raw.split(/\s+/u);
  let candidate: string | null = null;
  if (/(?:Z|[+-]\d{2}:\d{2})$/u.test(first)) {
    candidate = first;
  } else if (
    second === "UTC" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u.test(first)
  ) {
    candidate = `${first}Z`;
  }
  if (candidate === null) {
    return null;
  }
  const endMs = Date.parse(candidate);
  const startMs = Date.parse(startIso);
  if (
    !Number.isFinite(endMs) ||
    !Number.isFinite(startMs) ||
    endMs <= startMs
  ) {
    return null;
  }
  return new Date(endMs).toISOString();
};

/**
 * Characters a person can't see that change what they read, as
 * `oneLineText` refuses them in what people write and more: format and
 * bidi controls (zero-width spaces, U+202E, tag characters), every other
 * character Unicode says to draw as nothing (variation selectors, the
 * combining grapheme joiner), half a surrogate pair, and control
 * characters other than the white space `plainLine` folds. The zero-width
 * non-joiner Persian spelling uses goes too: a brief is plain text in the
 * five languages Grasp speaks, and one left in would hide a dot's
 * neighbour from `namesAddress`.
 */
const unseen = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cs}]|[^\P{Cc}\s]/gu;

/**
 * A quotation mark of any script (the straight ones, every opening and
 * closing one Unicode lists, and the low and corner ones it counts as
 * brackets): an entry stands in quotes in a question the person sends, and
 * no quotation mark of its own may close them. Only an apostrophe, ' or ’,
 * stays, and only between two letters ("Lena's", "l’équipe"); a Dutch
 * closing ’ between two letters can't be told from it and stays too.
 */
const quoteMark =
  /[\p{Pi}"„‚「」『』〝〞〟＂＇]|(?!’)\p{Pf}|(?<!\p{L})['’]|['’](?!\p{L})/gu;

/**
 * `text` as one plain line of at most `most` characters, nothing unseen in
 * it and no quotation mark (`quoteMark`).
 */
const plainLine = (text: string, most: number): string =>
  text
    .replaceAll(unseen, "")
    .replaceAll(quoteMark, "")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, most)
    .trim();

/** Punctuation around a word in a sentence, not part of an address. */
const aroundWord = /^[\p{Ps}\p{Pi}"'<]+|[\p{Pe}\p{Pf}"'>.,;:!?]+$/gu;

/** A non-empty hostname label (letters, digits, hyphens). */
const hostLabel = /^[\p{L}\p{N}-]+$/u;

/** A top-level hostname label (at least two letters). */
const hostTld = /^\p{L}{2,}$/u;

/**
 * Linear-time check for a host name anywhere in `word`: labels and dots,
 * ending in a name of two letters or more, with no letter, digit or dash on
 * either side, so what prose attaches to it ("evil.test's", "evil.test—today",
 * "evil.com./login") hides nothing. A date, an amount, a time or an
 * abbreviation of one-letter parts ("12.03.2027", "4.500", "e.g.", "B.V.") is
 * none. Written without backtracking so long inputs stay strictly O(n).
 */
const hasHostName = (word: string): boolean => {
  if (!word.includes(".")) {
    return false;
  }
  for (const run of word.split(/[^\p{L}\p{N}.-]+/u)) {
    if (!run.includes(".")) {
      continue;
    }
    let prevValid = false;
    for (const label of run.split(".")) {
      if (prevValid && hostTld.test(label)) {
        return true;
      }
      prevValid = hostLabel.test(label);
    }
  }
  return false;
};

/** A dotted IPv4 address anywhere in a word, with no digit or dot on either side. */
const ipAddress = /(?:^|[^\p{N}.])\d{1,3}(?:\.\d{1,3}){3}(?![\p{N}]|\.\p{N})/u;

/**
 * A phone number written to be called from anywhere: a `+`, then at least
 * eight digits with spaces, dots, dashes or brackets. Not a date or an
 * amount, which have no `+`; one written for a country alone is words.
 */
const phoneNumber = /\+\(?\d[\d\s().-]{6,}\d/u;

/** The forms a dot is written in to look like one: `[.]`, `(.)`, `。`, `．`, `｡`. */
const lookalikeDots = /\[\.\]|\(\.\)|[。．｡]/gu;

/** An email address: something, `@`, a host name. */
const emailAddress = /^[^\s@]+@(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}$/u;

/** A scheme that opens something by itself, with no `//`. */
const bareScheme = /^(?:mailto|tel|sms|data|javascript):/iu;

/** Most characters `namesAddress` scans before failing closed (so no caller can pass unbounded text). */
const maxAddressScanLength = homeBriefLimits.maxDescriptionLength * 2;

/**
 * Whether `text` names an address: a link (any scheme, a host name on its
 * own, an IP address), an email address or a phone number, its dots
 * written as dots. Read after `plainLine`, so nothing unseen is in it, and
 * capped in length here so a new caller cannot pass unbounded input. A
 * brief never carries one, as an item that wants the person to go
 * somewhere would put it there.
 */
const namesAddress = (text: string): boolean => {
  if (text.length > maxAddressScanLength) {
    return true;
  }
  const plain = text.replaceAll(lookalikeDots, ".");
  return (
    phoneNumber.test(plain) ||
    plain.split(/\s+/u).some((raw) => {
      const word = raw.replaceAll(aroundWord, "");
      return (
        word.includes("://") ||
        bareScheme.test(word) ||
        emailAddress.test(word) ||
        ipAddress.test(word) ||
        hasHostName(word)
      );
    })
  );
};

/** `text` as a line a brief may show, or null when none is left or it names an address. */
export const shownLine = (
  text: string,
  most: number = homeBriefLimits.maxEntryLength
): string | null => {
  const line = plainLine(text, most);
  return line.length > 0 && !namesAddress(line) ? line : null;
};

/** Cuts `text` to at most `maxUnits` UTF-16 code units without splitting a surrogate pair. */
const sliceCodePoints = (text: string, maxUnits: number): string => {
  let out = "";
  for (const cp of text) {
    if (out.length + cp.length > maxUnits) {
      break;
    }
    out += cp;
  }
  return out;
};

/** Trims `line` to at most `most` characters on a code-point boundary, preferring a whole-word boundary. */
const trimWholeWords = (line: string, most: number): string => {
  if (line.length <= most) {
    return line;
  }
  const cut = sliceCodePoints(line, most - 1);
  const space = cut.lastIndexOf(" ");
  const kept = space >= Math.floor(most / 2) ? cut.slice(0, space) : cut;
  return `${kept.trimEnd()}…`;
};

/**
 * Cleans and checks `text` against `namesAddress` over `scanMost` characters
 * before bounding to `most` at a whole-word boundary, so a hostile address
 * past `most` cannot slip through truncation.
 */
const shownBounded = (
  text: string,
  most: number,
  scanMost: number = Math.max(most, homeBriefLimits.maxEntryLength)
): string | null => {
  const line = plainLine(text, scanMost);
  if (line.length === 0 || namesAddress(line)) {
    return null;
  }
  return trimWholeWords(line, most);
};

/**
 * A person's plain display name from a synced header value (`Name <email>`,
 * bare email, or plain name), with no address, URL or control character:
 * falls back to the email's local part spaced cleanly when no display name
 * passes `shownLine`.
 */
const personNameOf = (raw: string, most: number): string | null => {
  // Bound before trimming/cleaning so hostile header lines stay cheap.
  const trimmed = raw.slice(0, most + 280).trim();
  if (trimmed === "") {
    return null;
  }
  const angle = trimmed.indexOf("<");
  if (angle !== -1) {
    const close = trimmed.indexOf(">", angle + 1);
    const display = shownLine(trimmed.slice(0, angle), most);
    if (display !== null) {
      return display;
    }
    const inside =
      close === -1 ? trimmed.slice(angle + 1) : trimmed.slice(angle + 1, close);
    const email = addressOf(inside);
    if (email !== null) {
      return shownLine(
        (email.split("@")[0] ?? "").replaceAll(/[._+-]+/gu, " "),
        most
      );
    }
    return null;
  }
  const email = addressOf(trimmed);
  if (email !== null) {
    return shownLine(
      (email.split("@")[0] ?? "").replaceAll(/[._+-]+/gu, " "),
      most
    );
  }
  return shownLine(trimmed, most);
};

/** Header value for `label` (`Label: value`) from a synced item's header lines. */
const headerOf = (text: string, label: string): string | undefined => {
  const prefix = `${label}: `;
  return headerLinesOf(text)
    .find((line) => line.startsWith(prefix))
    ?.slice(prefix.length);
};

/**
 * Last header value for `label`: defense-in-depth on v2 calendar texts
 * (gated by `isCalendarV2`, where `oneLine` already folds newlines in every
 * header field and pre-v2 items are never read for headers at all).
 */
const lastHeaderOf = (text: string, label: string): string | undefined => {
  const prefix = `${label}: `;
  return headerLinesOf(text)
    .findLast((line) => line.startsWith(prefix))
    ?.slice(prefix.length);
};

/** Known Google / Graph attendee response words (anything else, e.g. none/unknown, is null). */
const knownAttendeeStatus: Readonly<Record<string, BriefResponse>> = {
  organizer: "organizer",
  accepted: "accepted",
  tentative: "tentative",
  tentativelyaccepted: "tentative",
  declined: "declined",
  needsaction: "pending",
  notresponded: "pending",
};

/** Most raw characters read from one attendee line before parsing its trailing status. */
const maxRawAttendeeLength = homeBriefLimits.maxAttendeeLength + 32;

/** Most `Attendee:` lines examined per event so hostile invites cannot spin unbounded loops. */
const maxAttendeeLines = homeBriefLimits.maxAttendees * 4;

/**
 * Mandatory trailing `(<status>)` written by both v2 calendar syncs on every
 * `Attendee:` line (e.g. `(accepted)`, `(none)`, `(unknown)`), so a display
 * name ending in parentheses like `Eve (accepted)` can never fake an answer.
 */
const trailingStatus = /\s+\((?<status>[^()]{1,40})\)$/u;

/** Parses one bounded v2 attendee entry, stripping only the connector's trailing `(<status>)`. */
const parseAttendee = (
  raw: string,
  internal: readonly string[]
): { attendee: BriefAttendee; address: string | null } | null => {
  const bounded = raw.slice(0, maxRawAttendeeLength).trim();
  if (bounded === "") {
    return null;
  }
  const match = trailingStatus.exec(bounded);
  const statusKey = match?.groups?.status?.trim().toLowerCase();
  const mapped =
    statusKey === undefined ? undefined : knownAttendeeStatus[statusKey];
  const withoutStatus =
    match === null ? bounded : bounded.slice(0, match.index).trim();
  const name = personNameOf(withoutStatus, homeBriefLimits.maxAttendeeLength);
  if (name === null) {
    return null;
  }
  // Only a complete, connector-written address can seed a lookup. Don't
  // match a truncated name, a forged second address or a description line.
  const mailbox = /^[^<>]*<(?<address>[^<>]+)>$/u.exec(withoutStatus)?.groups
    ?.address;
  const address =
    match !== null && raw.length <= maxRawAttendeeLength
      ? addressOf(mailbox ?? withoutStatus)
      : null;
  const domain = address?.split("@")[1];
  const external =
    domain !== undefined &&
    z.hostname().safeParse(domain).success &&
    !internal.some((own) => domain === own || domain.endsWith(`.${own}`));
  return {
    address,
    attendee: {
      name,
      response: mapped ?? null,
      ...(external ? { externalDomain: domain } : {}),
    },
  };
};

/**
 * Cleaned attendees (display name + known invitation answer, or null when
 * unreported) from one-per-line `Attendee:` headers (immune to commas in names).
 * Hard cut: older stored items with comma-separated `Attendees:` show no
 * attendees until the event changes and re-syncs.
 */
const attendeesOf = (
  text: string,
  internal: readonly string[],
  calendar: Set<string> | undefined
): BriefAttendee[] => {
  const rawParts = headerLinesOf(text)
    .filter((line) => line.startsWith("Attendee: "))
    .slice(0, maxAttendeeLines)
    .map((line) => line.slice("Attendee: ".length));
  if (rawParts.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const list: BriefAttendee[] = [];
  for (const part of rawParts) {
    const parsed = parseAttendee(part, internal);
    if (parsed === null) {
      continue;
    }
    const { attendee, address } = parsed;
    if (address !== null && attendee.response !== "declined") {
      calendar?.add(address);
    }
    const lower = attendee.name.toLowerCase();
    if (list.length < homeBriefLimits.maxAttendees && !seen.has(lower)) {
      seen.add(lower);
      list.push(attendee);
    }
  }
  return list;
};

/** Cleaned organizer display name from a synced event's `Organizer:` header. */
const organizerOf = (text: string): string | null => {
  const raw = lastHeaderOf(text, "Organizer");
  return raw === undefined
    ? null
    : personNameOf(raw, homeBriefLimits.maxOrganizerLength);
};

/** The calendar owner's own standing from a v2 `Your response:` header, or null when unreported. */
const myResponseOf = (text: string, pending: boolean): BriefResponse | null => {
  const raw = lastHeaderOf(text, "Your response")?.trim().toLowerCase() ?? "";
  if (raw === "organizer") {
    return "organizer";
  }
  if (raw === "accepted") {
    return "accepted";
  }
  if (raw === "tentative" || raw === "tentativelyaccepted") {
    return "tentative";
  }
  if (raw === "declined") {
    return "declined";
  }
  if (raw === "needsaction" || raw === "notresponded") {
    return "pending";
  }
  return pending ? "pending" : null;
};

/** An invitation the person passed on cannot establish a relationship. */
const meetingPeople = (
  payload: string,
  pending: boolean,
  internal: readonly string[],
  calendar: Set<string>
) => {
  const myResponse = myResponseOf(payload, pending);
  const attending =
    !pending && myResponse !== "declined" && myResponse !== "pending";
  return {
    myResponse,
    attendees: attendeesOf(payload, internal, attending ? calendar : undefined),
  };
};

const videoHosts: ReadonlySet<string> = new Set([
  "meet.google.com",
  "teams.microsoft.com",
  "teams.live.com",
  "zoom.us",
  "webex.com",
  "whereby.com",
  "meet.jit.si",
]);

const isVideoUrl = (parsed: URL): boolean => {
  const host = parsed.hostname.toLowerCase();
  return (
    videoHosts.has(host) ||
    host.endsWith(".zoom.us") ||
    host.endsWith(".webex.com")
  );
};

const calendarHosts: ReadonlySet<string> = new Set([
  "calendar.google.com",
  "outlook.office.com",
  "outlook.office365.com",
  "outlook.live.com",
]);

/**
 * Calendar web URL allowlist: dedicated calendar hosts, plus Google's real
 * `htmlLink` host (`www.google.com`) restricted strictly to `/calendar/` so
 * redirectors such as `/url?q=` can never pass.
 */
const isCalendarUrl = (parsed: URL): boolean => {
  const host = parsed.hostname.toLowerCase();
  if (calendarHosts.has(host)) {
    return true;
  }
  return host === "www.google.com" && parsed.pathname.startsWith("/calendar/");
};

const outlookMailHosts: ReadonlySet<string> = new Set([
  "outlook.office.com",
  "outlook.office365.com",
  "outlook.live.com",
]);

/** Mail web URL allowlist for Outlook `webLink` headers. */
const isOutlookMailUrl = (parsed: URL): boolean =>
  outlookMailHosts.has(parsed.hostname.toLowerCase());

/** Mail web URL allowlist for Gmail thread URLs built from stored thread IDs. */
const isGmailMailUrl = (parsed: URL): boolean =>
  parsed.hostname.toLowerCase() === "mail.google.com" &&
  parsed.pathname.startsWith("/mail/");

/**
 * Validated HTTPS URL matching `allowed` with no embedded credentials or
 * non-default port, bounded to `maxUrlLength`, or null.
 */
const safeUrlOn = (
  raw: string | undefined,
  allowed: (parsed: URL) => boolean
): string | null => {
  if (raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.length > homeBriefLimits.maxUrlLength) {
    return null;
  }
  const parsed = URL.parse(trimmed);
  if (
    parsed === null ||
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    !allowed(parsed) ||
    parsed.href.length > homeBriefLimits.maxUrlLength
  ) {
    return null;
  }
  return parsed.href;
};

const gmailThreadIdPattern = /^[A-Za-z0-9_-]{1,128}$/u;

/**
 * Validated HTTPS link to open a mail thread in Gmail or Outlook:
 * - Gmail: constructed strictly from stored `threadId` (`SyncAbout.thread`) and
 *   the connection's own account email (never from mail text or headers).
 * - Outlook: validated `Link:` header written by `mail-items.ts` from Graph's
 *   `webLink`, restricted to Outlook web hosts.
 */
const mailUrlOf = (
  connection: BriefConnection,
  threadId: string,
  linkHeader: string | undefined
): string | null => {
  if (connection.source === "native" && connection.provider === "google") {
    if (!gmailThreadIdPattern.test(threadId)) {
      return null;
    }
    const account = addressOf(connection.account);
    const query =
      account === null ? "" : `?authuser=${encodeURIComponent(account)}`;
    return safeUrlOn(
      `https://mail.google.com/mail/${query}#all/${encodeURIComponent(threadId)}`,
      isGmailMailUrl
    );
  }
  if (connection.source === "native" && connection.provider === "microsoft") {
    return safeUrlOn(linkHeader, isOutlookMailUrl);
  }
  return null;
};

/** Video call join link from `Video call:` or a bare video URL in `Location:`. */
const joinUrlOf = (text: string): string | null =>
  safeUrlOn(lastHeaderOf(text, "Video call"), isVideoUrl) ??
  safeUrlOn(headerOf(text, "Location"), isVideoUrl);

/** Link to open the event in Google Calendar or Outlook, from `Link:`. */
const eventUrlOf = (text: string): string | null =>
  safeUrlOn(lastHeaderOf(text, "Link"), isCalendarUrl);

/** Physical room/location from `Location:`, omitting http(s) URLs and `joinUrl`. */
const locationOf = (text: string, joinUrl: string | null): string | null => {
  const raw = headerOf(text, "Location")
    ?.slice(0, homeBriefLimits.maxLocationLength * 4)
    .trim();
  if (raw === undefined || raw === "") {
    return null;
  }
  if (joinUrl !== null && raw === joinUrl) {
    return null;
  }
  // Only drop http/https URLs so rooms like "HQ:Floor 3" are not misread as URI schemes.
  const parsed = URL.parse(raw);
  if (
    parsed !== null &&
    (parsed.protocol === "http:" || parsed.protocol === "https:")
  ) {
    return null;
  }
  const clean = plainLine(raw, homeBriefLimits.maxLocationLength);
  return clean.length > 0 && !namesAddress(clean) ? clean : null;
};

/** Lines that mark the start of vendor conferencing footers in calendar descriptions. */
const vendorFooterStart =
  /^(?:-::~:~|[_─—=-]{6,}|join with google meet|microsoft teams|join zoom meeting|get outlook for)/iu;

/** Raw body of a synced calendar event (after its headers and the blank line). */
const eventBodyOf = (text: string): string => {
  const blank = text.indexOf("\n\n");
  return blank === -1 ? "" : text.slice(blank + 2);
};

/** Most characters of a raw event description read before HTML/text cleaning. */
const descriptionInputMax = homeBriefLimits.maxDescriptionLength * 8;

/** Deepest HTML nesting accepted when reading a Google Calendar description. */
const htmlMaxDepth = 128;

/** Thrown when hostile HTML exceeds the linear element or depth bound. */
class MarkupTooComplexError extends Error {
  constructor() {
    super("HTML markup exceeded safe bounds");
    this.name = "MarkupTooComplexError";
  }
}

type HtmlParent = DefaultTreeAdapterTypes.ParentNode;
type HtmlChild = DefaultTreeAdapterTypes.ChildNode;
type HtmlElement = DefaultTreeAdapterTypes.Element;

/**
 * Linear-bounded parse5 tree adapter (same principle as runtime/connector/html.ts)
 * so hostile invites cannot trigger quadratic tree construction or deep stacks.
 */
const boundedHtmlTree = (
  html: string
): TreeAdapter<DefaultTreeAdapterTypes.DefaultTreeAdapterMap> => {
  const limit = html.length + 16;
  const templates = new WeakMap<object, HtmlElement>();
  let elements = 0;
  const count = (delta: number): void => {
    elements += delta;
    if (elements > limit) {
      throw new MarkupTooComplexError();
    }
  };
  const checkDepth = (parent: HtmlParent, node: HtmlChild): void => {
    if (!("tagName" in node)) {
      return;
    }
    let depth = 1;
    for (
      let at: HtmlParent | null = templates.get(parent) ?? parent;
      at !== null && "tagName" in at;
      at = templates.get(at.parentNode ?? {}) ?? at.parentNode
    ) {
      depth += 1;
      if (depth > htmlMaxDepth) {
        throw new MarkupTooComplexError();
      }
    }
  };
  return {
    ...defaultTreeAdapter,
    createElement: (tagName, namespaceURI, attrs) => {
      count(1 + attrs.length);
      return defaultTreeAdapter.createElement(tagName, namespaceURI, attrs);
    },
    appendChild: (parent, node) => {
      checkDepth(parent, node);
      defaultTreeAdapter.appendChild(parent, node);
    },
    insertBefore: (parent, node, before) => {
      count(parent.childNodes.length);
      checkDepth(parent, node);
      defaultTreeAdapter.insertBefore(parent, node, before);
    },
    insertTextBefore: (parent, text, before) => {
      count(parent.childNodes.length);
      defaultTreeAdapter.insertTextBefore(parent, text, before);
    },
    adoptAttributes: (recipient, attrs) => {
      count(recipient.attrs.length + attrs.length);
      defaultTreeAdapter.adoptAttributes(recipient, attrs);
    },
    setTemplateContent: (template, content) => {
      templates.set(content, template);
      defaultTreeAdapter.setTemplateContent(template, content);
    },
  };
};

const htmlSkippedTags = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "head",
  "title",
]);
const htmlBlockTags = new Set([
  "p",
  "div",
  "li",
  "tr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "pre",
  "section",
  "article",
]);

/** Walks a bounded parse5 node list into plain text with block/line breaks. */
const collectHtmlText = (nodes: readonly HtmlChild[], out: string[]): void => {
  for (const node of nodes) {
    if ("value" in node) {
      out.push(node.value);
    } else if ("tagName" in node) {
      const tag = node.tagName.toLowerCase();
      if (htmlSkippedTags.has(tag)) {
        continue;
      }
      if (tag === "br") {
        out.push("\n");
        continue;
      }
      const isBlock = htmlBlockTags.has(tag);
      if (isBlock) {
        out.push("\n");
      }
      collectHtmlText(node.childNodes, out);
      if (isBlock) {
        out.push("\n");
      }
    }
  }
};

/** Parses bounded HTML from a Google Calendar description or Gmail signature with parse5 into plain text. */
export const htmlToPlainText = (bounded: string): string => {
  try {
    const doc = parse(bounded, { treeAdapter: boundedHtmlTree(bounded) });
    const out: string[] = [];
    collectHtmlText(doc.childNodes, out);
    return out.join("");
  } catch (error) {
    if (error instanceof MarkupTooComplexError) {
      return "";
    }
    throw error;
  }
};

/**
 * Cleaned plain-text description from a synced v2 calendar event's body:
 * cut to a safe bound first, parsed with parse5 only for Google events
 * (`Title:` on line 2 after `Format: calendar-v2`; Outlook's `Subject:` body
 * arrives as plain text), vendor conferencing footers and link/phone clutter
 * removed, paragraph breaks preserved, bounded to `maxDescriptionLength` on a
 * code-point boundary.
 */
const eventDescriptionOf = (text: string): string | null => {
  const rawBody = eventBodyOf(text);
  if (rawBody.trim() === "") {
    return null;
  }
  const bounded = rawBody.slice(0, descriptionInputMax);
  const isGoogle = headerLinesOf(text)[1]?.startsWith("Title: ") === true;
  const plain = isGoogle ? htmlToPlainText(bounded) : bounded;
  const kept: string[] = [];
  for (const rawLine of plain.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (vendorFooterStart.test(trimmed)) {
      break;
    }
    if (trimmed === "") {
      if (kept.length > 0 && kept.at(-1) !== "") {
        kept.push("");
      }
      continue;
    }
    const cleaned = plainLine(trimmed, homeBriefLimits.maxDescriptionLength);
    if (cleaned.length === 0 || namesAddress(cleaned)) {
      continue;
    }
    kept.push(cleaned);
  }
  while (kept.at(-1) === "") {
    kept.pop();
  }
  const joined = kept.join("\n").trim();
  if (joined === "") {
    return null;
  }
  return joined.length <= homeBriefLimits.maxDescriptionLength
    ? joined
    : `${sliceCodePoints(joined, homeBriefLimits.maxDescriptionLength - 1).trimEnd()}…`;
};

/** Display names that identify no person or organization, so the email address is clearer. */
const meaninglessSenderNames: ReadonlySet<string> = new Set([
  "no reply",
  "noreply",
  "do not reply",
  "donotreply",
  "mailer daemon",
  "postmaster",
  "bounce",
  "bounces",
  "notification",
  "notifications",
  "automated",
  "auto reply",
  "autoreply",
  "system",
]);

const isMeaninglessSenderName = (name: string): boolean => {
  const normalized = name
    .toLowerCase()
    .replaceAll(/[\s._-]+/gu, " ")
    .trim();
  return normalized === "" || meaninglessSenderNames.has(normalized);
};

const senderAddressOf = (raw: string | null | undefined): string | null => {
  if (raw === null || raw === undefined) {
    return null;
  }
  const email = addressOf(raw);
  return email !== null && email.length <= homeBriefLimits.maxSenderLength
    ? email
    : null;
};

/**
 * Mail sender shown on a reply card: meaningful display name from `From:`,
 * or the email address itself when there is no display name or the display
 * name is meaningless (`no-reply`, `do-not-reply`, etc.).
 */
const mailSenderOf = (
  fromHeader: string | undefined,
  fallbackFrom: string | null
): string | null => {
  if (fromHeader !== undefined) {
    const bounded = fromHeader
      .slice(0, homeBriefLimits.maxSenderLength + 280)
      .trim();
    if (bounded !== "") {
      const angle = bounded.indexOf("<");
      if (angle === -1) {
        const addr = senderAddressOf(bounded);
        if (addr !== null) {
          return addr;
        }
        const display = shownLine(bounded, homeBriefLimits.maxSenderLength);
        if (display !== null && !isMeaninglessSenderName(display)) {
          return display;
        }
      } else {
        const close = bounded.indexOf(">", angle + 1);
        const display = shownLine(
          bounded.slice(0, angle),
          homeBriefLimits.maxSenderLength
        );
        if (display !== null && !isMeaninglessSenderName(display)) {
          return display;
        }
        const inside =
          close === -1
            ? bounded.slice(angle + 1)
            : bounded.slice(angle + 1, close);
        const addr = senderAddressOf(inside);
        if (addr !== null) {
          return addr;
        }
      }
    }
  }
  const fallbackAddr = senderAddressOf(fallbackFrom);
  if (fallbackAddr !== null) {
    return fallbackAddr;
  }
  return fallbackFrom === null
    ? null
    : personNameOf(fallbackFrom, homeBriefLimits.maxSenderLength);
};

/** The header lines the mail syncs start a message's text with. */
const syncedHeader = /^(?:Format|From|To|Cc|Date|Subject|Link): /u;

/** Unforgeable first header line written by Outlook's v2 mail sync. */
const mailV2Format = "Format: mail-v2";

/** Most header lines walked at the start of a synced mail payload. */
const maxMailHeaderLines = 64;

/** Most raw characters sliced from a synced `From:` header (`mailSenderOf` uses the same bound). */
const maxFromHeaderRead = homeBriefLimits.maxSenderLength + 280;

/** Most raw characters sliced from a synced `Link:` header before `safeUrlOn` rejects it. */
const maxLinkHeaderRead = homeBriefLimits.maxUrlLength * 2;

/** Most characters of a mail's body read: a mailing says how to leave it at its end. */
const parsedMailBodyMax = 64_000;

/** Parsed mail text: synced `From` and v2-verified `Link` headers plus bounded body without header lines. */
interface ParsedMailText {
  from: string | undefined;
  /** Populated only from Outlook texts carrying `Format: mail-v2` first, so pre-v2 multiline subjects cannot spoof a Link line. */
  link: string | undefined;
  body: string;
}

/** End offset of the line starting at `start` (excluding a trailing `\r`). */
const lineEndOf = (text: string, start: number, nl: number): number => {
  const end = nl === -1 ? text.length : nl;
  return end > start && text[end - 1] === "\r" ? end - 1 : end;
};

/** Advances past consecutive blank lines (empty or `\r`-only) starting at `start`. */
const skipBlankLines = (text: string, start: number): number => {
  let at = start;
  while (at < text.length) {
    const nl = text.indexOf("\n", at);
    if (lineEndOf(text, at, nl) !== at) {
      break;
    }
    at = nl === -1 ? text.length : nl + 1;
  }
  return at;
};

/** Bounded mail body prefix with CRLF normalized to LF, avoiding full-body line splitting. */
const sliceMailBody = (text: string, start: number): string =>
  text
    .slice(start, start + parsedMailBodyMax)
    .replaceAll("\r\n", "\n")
    .replace(/\r$/u, "");

/** Parses a leading plain-text mail header block without splitting the full body. */
const parsePlainMailHeaders = (payload: string): ParsedMailText | null => {
  let at = 0;
  let count = 0;
  let isV2 = false;
  let from: string | undefined;
  let link: string | undefined;
  while (
    at < payload.length &&
    count < maxMailHeaderLines &&
    syncedHeader.test(payload.slice(at, at + 16))
  ) {
    const nl = payload.indexOf("\n", at);
    const lineEnd = lineEndOf(payload, at, nl);
    if (count === 0 && lineEnd - at === mailV2Format.length) {
      isV2 = payload.slice(at, lineEnd) === mailV2Format;
    }
    if (from === undefined && payload.startsWith("From: ", at)) {
      const valueStart = at + "From: ".length;
      from = payload.slice(
        valueStart,
        Math.min(lineEnd, valueStart + maxFromHeaderRead)
      );
    } else if (isV2 && payload.startsWith("Link: ", at)) {
      const valueStart = at + "Link: ".length;
      link =
        lineEnd - valueStart <= maxLinkHeaderRead
          ? payload.slice(valueStart, lineEnd)
          : undefined;
    }
    count += 1;
    at = nl === -1 ? payload.length : nl + 1;
  }
  if (count === 0) {
    return null;
  }
  // Skip a single blank line separating headers from body.
  if (at < payload.length) {
    const nl = payload.indexOf("\n", at);
    if (lineEndOf(payload, at, nl) === at) {
      at = nl === -1 ? payload.length : nl + 1;
    }
  }
  return { from, link, body: sliceMailBody(payload, at) };
};

/** Reads an optional `# <title>` heading plus opening backtick fence at the start of `payload`. */
const openFenceOf = (
  payload: string
): { fence: string; contentStart: number } | null => {
  let at = 0;
  if (payload.startsWith("# ", at)) {
    const nl = payload.indexOf("\n", at);
    if (nl === -1) {
      return null;
    }
    at = skipBlankLines(payload, nl + 1);
  }
  const fenceNl = payload.indexOf("\n", at);
  if (fenceNl === -1) {
    return null;
  }
  const fenceEnd = lineEndOf(payload, at, fenceNl);
  const fenceLen = fenceEnd - at;
  if (fenceLen < 3 || fenceLen > 64) {
    return null;
  }
  const fence = payload.slice(at, fenceEnd);
  return /^`{3,}$/u.test(fence) ? { fence, contentStart: fenceNl + 1 } : null;
};

/** Parses `htmlMarkdown`-extracted HTML Gmail (`# <title>` + fenced `<pre>` header block) without splitting the body. */
const parseFencedMailText = (payload: string): ParsedMailText | null => {
  const opened = openFenceOf(payload);
  if (opened === null) {
    return null;
  }
  const { fence: openFence, contentStart } = opened;
  let at = contentStart;
  let insideCount = 0;
  let hasIdentifyingHeader = false;
  let from: string | undefined;
  let closed = false;
  while (at < payload.length && insideCount <= maxMailHeaderLines) {
    const nl = payload.indexOf("\n", at);
    const lineEnd = lineEndOf(payload, at, nl);
    if (
      lineEnd - at === openFence.length &&
      payload.slice(at, lineEnd) === openFence
    ) {
      at = nl === -1 ? payload.length : nl + 1;
      closed = true;
      break;
    }
    if (insideCount === maxMailHeaderLines) {
      return null;
    }
    const head = payload.slice(at, Math.min(lineEnd, at + 16));
    if (insideCount === 0 && !syncedHeader.test(head)) {
      return null;
    }
    hasIdentifyingHeader ||=
      head.startsWith("From: ") ||
      head.startsWith("Date: ") ||
      head.startsWith("Subject: ");
    if (from === undefined && payload.startsWith("From: ", at)) {
      const valueStart = at + "From: ".length;
      from = payload.slice(
        valueStart,
        Math.min(lineEnd, valueStart + maxFromHeaderRead)
      );
    }
    insideCount += 1;
    at = nl === -1 ? payload.length : nl + 1;
  }
  if (!closed || insideCount === 0 || !hasIdentifyingHeader) {
    return null;
  }
  return {
    from,
    link: undefined,
    body: sliceMailBody(payload, skipBlankLines(payload, at)),
  };
};

/**
 * Reads a synced mail's stored text after verifying `brain-sync.ts`'s exact
 * `${aboutTitle}\n\n` prefix, in either format the syncs produce:
 * - plain-text headers (`Format: mail-v2` optional first, then `From:`, `To:`,
 *   `Cc:`, `Date:`, `Subject:`, `Link:`) followed by a blank line and body
 *   (Outlook and plain-text Gmail); or
 * - `htmlMarkdown`-extracted HTML Gmail (`apps/core/src/files/extractor/html.ts`),
 *   where an optional `# <title>` heading precedes a fenced code block holding
 *   `mime.ts`'s `<pre>` headers, followed by the body.
 * When the `${aboutTitle}\n\n` prefix does not match (for instance a pre-v2
 * multiline title or a subject that changed between list and read), line 0 is
 * attacker-controlled `item.title`, so no headers (`Format: mail-v2`, `Link:`,
 * `From:`) are parsed from it. `Link:` is trusted only when the matched
 * payload starts with `Format: mail-v2`.
 */
export const parseMailText = (
  storedText: string,
  aboutTitle: string
): ParsedMailText => {
  const { payload, matched } = syncedPayloadOf(storedText, aboutTitle);
  if (!matched) {
    return {
      from: undefined,
      link: undefined,
      body: sliceMailBody(storedText, 0),
    };
  }
  return (
    parsePlainMailHeaders(payload) ??
    parseFencedMailText(payload) ?? {
      from: undefined,
      link: undefined,
      body: sliceMailBody(payload, 0),
    }
  );
};

/**
 * Today's and tomorrow's meetings of `connection`, at most `meetingsMax`,
 * as its calendar sync kept them: none that started before today, none
 * all day. Those the person accepted or organised (not `pending`) come
 * before invitations they haven't answered, each earliest first, as the
 * facts say no more: not when a meeting ends, nor whether they declined
 * it. `left`: how many events past those listed it holds, read or not, as
 * one not read may be all day until the calendar syncs say so in the
 * facts; and at least one more when pages were left unread.
 */
type MeetingBriefEntry = Extract<HomeBriefEntry, { kind: "meeting" }>;

const meetingEnded = (start: string | null, end: string | null, now: number) =>
  (end === null ? Date.parse(start ?? "") + 30 * 60_000 : Date.parse(end)) <=
  now;

export const expired = (entry: HomeBriefEntry, now: number): boolean =>
  entry.kind === "meeting"
    ? meetingEnded(entry.at, entry.end, now)
    : typeof entry.expiresAt === "string" && Date.parse(entry.expiresAt) <= now;

const meetingsOf = async (
  reader: OwnSyncedReader,
  connection: BriefConnection,
  day: { from: Date; until: Date; now: Date },
  internal: readonly string[],
  calendar: Set<string>,
  budget: Budget
): Promise<{ entries: MeetingBriefEntry[]; events: number; left: number }> => {
  const { listed, more } = await listEvents(reader, connection, day, budget);
  const events = listed.filter(({ about }) => isEvent(about));
  const sources = [
    ...events.filter(({ about }) => isEvent(about) && !about.pending),
    ...events.filter(({ about }) => isEvent(about) && about.pending),
  ];
  const entries: MeetingBriefEntry[] = [];
  let read = 0;
  while (
    entries.length < meetingsMax &&
    read < Math.min(sources.length, perConnection.eventTexts)
  ) {
    const turn: AboutSource[] = [];
    while (
      turn.length < fewAtATime &&
      read + turn.length < Math.min(sources.length, perConnection.eventTexts) &&
      take(budget, "eventTexts")
    ) {
      const next = sources[read + turn.length];
      if (next !== undefined) {
        turn.push(next);
      }
    }
    if (turn.length === 0) {
      break;
    }
    read += turn.length;
    // oxlint-disable-next-line no-await-in-loop -- a few at a time, until there are enough
    const texts = await Promise.all(
      turn.map(
        async (source) =>
          await reader.version({
            source: source.source,
            version: source.version,
          })
      )
    );
    for (const [index, source] of turn.entries()) {
      const { about } = source;
      const text = texts[index];
      // One whose text can't be read now can't be told from an all-day one.
      if (!isEvent(about) || text === null || text === undefined) {
        continue;
      }
      const payload = calendarPayloadOf(text.text, about.title);
      const line = saysAllDay(payload) ? null : shownLine(about.title);
      if (line !== null) {
        const startIso = new Date(about.at).toISOString();
        // Hard cut at the reader: only v2 payloads starting with `Format: calendar-v2`
        // are parsed for structured headers or description. Pre-v2 stored items
        // give no people, no answer, no links, and no description until rewritten.
        const v2 = isCalendarV2(payload);
        const end = v2 ? endOf(payload, startIso) : null;
        const { myResponse, attendees } = v2
          ? meetingPeople(payload, about.pending, internal, calendar)
          : { myResponse: null, attendees: [] };
        if (meetingEnded(startIso, end, day.now.getTime())) {
          continue;
        }
        if (v2) {
          const joinUrl = joinUrlOf(payload);
          entries.push({
            kind: "meeting",
            key: `event:${itemOf(source.source)}`,
            text: line,
            at: startIso,
            end,
            organizer: organizerOf(payload),
            attendees,
            myResponse,
            pending: about.pending,
            location: locationOf(payload, joinUrl),
            joinUrl,
            eventUrl: eventUrlOf(payload),
            description: eventDescriptionOf(payload),
            cites: [{ key: citeKeyOf(source), connectionId: connection.id }],
          });
        } else {
          entries.push({
            kind: "meeting",
            key: `event:${itemOf(source.source)}`,
            text: line,
            at: startIso,
            end: null,
            organizer: null,
            attendees: [],
            myResponse: null,
            pending: about.pending,
            location: null,
            joinUrl: null,
            eventUrl: null,
            description: null,
            cites: [{ key: citeKeyOf(source), connectionId: connection.id }],
          });
        }
      }
    }
  }
  const kept = entries.slice(0, meetingsMax);
  return {
    entries: kept,
    events: listed.length,
    left:
      entries.length - kept.length + (sources.length - read) + (more ? 1 : 0),
  };
};

/**
 * The threads of a connection's mail since `since`, as the Brain lists
 * them: what one of them is now decides what becomes of its card.
 */
interface MailRead {
  /** Those that may wait for the person's answer. */
  threads: FingerprintedThread[];
  /** Every thread listed, including automated notices, by key. */
  seen: ReadonlySet<string>;
  /** Those the person answered last, even when a card was cached. */
  answered: ReadonlySet<string>;
  messages: number;
  /** Whether mail was left unlisted. */
  more: boolean;
}

// Only explicit sender, domain or subject rules can be matched without
// a model. Other preferences are still judged by the triage skill.
const focused = (about: ListedMessage["about"], rules: readonly string[]) => {
  const sender = addressOf(about.from);
  const domain = sender?.split("@")[1];
  return rules.some((rule) => {
    const topic = rule
      .trim()
      .toLowerCase()
      .replace(/^vip[: ]+|^from /u, "");
    return (
      topic !== "" &&
      (topic === sender ||
        topic.replace(/^@/u, "") === domain ||
        (!topic.includes("@") && about.title.toLowerCase().includes(topic)))
    );
  });
};

type MailCursor = NonNullable<HomeBrief["sources"][number]["mailAfter"]>;

// Give every active mailbox a page each round. A short or empty mailbox
// immediately yields its remaining share. Always check the newest page
// before continuing an unfinished sweep, so new mail needn't wait for it.
const listMail = async (
  reader: OwnSyncedReader,
  connections: BriefConnection[],
  window: { from: Date; until: Date },
  previous: ReadonlyMap<string, MailCursor | undefined>,
  budget: Budget
) => {
  const boxes = connections.map<{
    id: ConnectionId;
    sources: Map<string, AboutSource>;
    after: AboutAfter | undefined;
    resume: MailCursor | undefined;
    partial: boolean;
    done: boolean;
  }>(({ id }) => ({
    id,
    sources: new Map<string, AboutSource>(),
    after: undefined,
    resume: previous.get(id),
    partial: false,
    done: false,
  }));
  let pending = boxes;
  while (pending.length > 0 && budget.mailPages > 0) {
    // oxlint-disable-next-line no-await-in-loop -- the last delivered item starts the next page
    await inTurns(pending.slice(0, budget.mailPages), async (box) => {
      budget.mailPages -= 1;
      const { sources, next } = await reader.about(box.id, {
        kind: "mail",
        ...window,
        ...(box.after === undefined ? {} : { after: box.after }),
      });
      for (const source of sources) {
        box.sources.set(source.source.id, source);
      }
      box.done = next === null;
      if (
        next !== null &&
        box.after === undefined &&
        box.resume !== undefined &&
        Date.parse(box.resume.at) >= window.from.getTime()
      ) {
        box.partial = true;
        box.after = {
          at: new Date(box.resume.at),
          source: { producer: "sync", id: box.resume.id },
        };
      } else {
        box.after = next ?? undefined;
      }
    });
    pending = pending.filter((box) => !box.done);
  }
  return new Map(
    boxes.map((box) => [
      box.id,
      {
        sources: [...box.sources.values()],
        more: box.partial || !box.done,
        cursor:
          box.after === undefined
            ? undefined
            : { at: box.after.at.toISOString(), id: box.after.source.id },
      },
    ])
  );
};

const requestOf = (thread: Thread) =>
  (thread.priorHuman ?? thread).latest.about;

const senderOf = (about: ListedMessage["about"]) =>
  addressOf(
    /<(?<address>[^<>]+)>\s*$/u.exec(about.from ?? "")?.groups?.address ??
      about.from
  );

const automatedMail = (about: ListedMessage["about"]) =>
  about.automated ||
  machineSender(senderOf(about)) ||
  automaticSubject(about.title);

// Keep the newest update and the four most pressing earlier ones.
const noticesMax = 5;
const priorityOfNotice = (thread: Thread) =>
  needsAttention(thread.latest.about.title) ? 0 : 1;

const earlierNotices = (notices: readonly Thread[] = []) =>
  notices
    .toSorted((a, b) => priorityOfNotice(a) - priorityOfNotice(b))
    .slice(0, noticesMax - 1);

const addNotice = (
  automatic: Map<string, Thread>,
  key: string,
  latest: ListedMessage
) => {
  const notice = {
    key,
    connection: latest.connection,
    latest,
    participatedInThread: false,
    messages: 1,
    cites: [citeKeyOf(latest.source)],
  };
  const first = automatic.get(key);
  if (first === undefined) {
    automatic.set(key, { ...notice, notices: [] });
  } else {
    first.notices?.push(notice);
  }
};

const sentByOwner = (
  about: ListedMessage["about"],
  connection: BriefConnection
) => {
  const from = addressOf(about.from);
  return about.sent ?? (from !== null && connection.own.has(from));
};

const threadsOf = async (
  connection: BriefConnection,
  page: readonly AboutSource[],
  more: boolean,
  contacts: Contacts,
  fingerprintOf: (thread: Thread) => Promise<string>
): Promise<MailRead> => {
  const human = new Map<string, Thread>();
  const automatic = new Map<string, Thread>();
  const seen = new Set<string>();
  const answered = new Set<string>();
  const messages = page.length;
  for (const source of page) {
    const { about } = source;
    if (!isMail(about)) {
      continue;
    }
    const theirs = sentByOwner(about, connection);
    if (about.automated && theirs) {
      continue;
    }
    const key =
      about.thread === ""
        ? `mail:${itemOf(source.source)}`
        : // oxlint-disable-next-line no-await-in-loop -- preserve source order
          `mail:${connection.id}/${await sha256Hex(about.thread)}`;
    seen.add(key);
    if (!theirs && automatedMail(about)) {
      if (!human.has(key) && !answered.has(key)) {
        addNotice(automatic, key, { connection, source, about });
      }
      continue;
    }
    if (about.sent === true) {
      rememberSent(contacts, about);
    }
    const known = human.get(key);
    if (known !== undefined) {
      known.preceding ??= theirs ? "sent" : { connection, source, about };
      known.messages += 1;
      known.participatedInThread ||= about.sent === true;
      if (known.cites.length < homeBriefLimits.maxCitations) {
        known.cites.push(citeKeyOf(source));
      }
    } else if (!answered.has(key)) {
      if (theirs) {
        answered.add(key);
      } else {
        human.set(key, {
          key,
          connection,
          latest: { connection, source, about },
          participatedInThread: false,
          messages: 1,
          cites: [citeKeyOf(source)],
        });
      }
    }
  }
  for (const [key, thread] of automatic) {
    const prior = human.get(key);
    if (prior !== undefined) {
      thread.priorHuman = prior;
    }
    thread.priorAnswered = answered.delete(key);
    thread.notices = earlierNotices(thread.notices);
    human.set(key, thread);
  }
  return {
    threads: await inTurns([...human.values()], async (thread) => ({
      thread,
      fingerprint: await fingerprintOf(thread),
    })),
    seen,
    answered,
    messages,
    more,
  };
};

const utf8 = new TextEncoder();

/**
 * How much of a request `text` can take, in tokens at most: its UTF-8
 * bytes, as no tokenizer makes more tokens of a text than it has bytes,
 * whatever its script.
 */
const tokensAtMost = (text: string): number => utf8.encode(text).length;

/** `text` cut to at most `chars` characters and `bytes` bytes of its JSON, whole characters. */
export const cutText = (
  text: string,
  chars: number,
  bytes = Number.POSITIVE_INFINITY
): string => {
  let cut = "";
  let used = 0;
  for (const character of text.slice(0, chars * 2)) {
    const size = tokensAtMost(promptJsonOf(character)) - 2;
    if (cut.length + character.length > chars || used + size > bytes) {
      break;
    }
    cut += character;
    used += size;
  }
  return cut;
};

/** The fewest bytes one thread gets, however long the policies are: its head and a little text. */
const leastShare = 900;

/** The room each of `count` threads has beside `prompt`, which holds none of them yet. */
const shareOf = ({ system, prompt }: HomePrompt, count: number): number =>
  Math.max(
    leastShare,
    Math.floor(
      (smallWindow.tokens -
        smallWindow.answer -
        tokensAtMost(system) -
        tokensAtMost(prompt)) /
        count
    )
  );

/** Of `rules`, those that fit `topicsBytesMax` together, in order. */
const topicsWithin = (rules: readonly string[]): string[] => {
  let used = 0;
  return rules.filter((rule) => {
    used += tokensAtMost(promptJsonOf(rule)) + 1;
    return used <= topicsBytesMax;
  });
};

/** Formats `at` as `YYYY-MM-DD` in `timeZone`, for day-scoped triage cache invalidation. */
export const companyDayOf = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);

/** What a triage weighs threads by, beside the threads. */
interface TriageContext {
  now: Date;
  timeZone: string;
  companyDay: string;
  shadow?: ShadowSample | undefined;
  modelId: string;
  caller: HomeCaller;
  own: ReadonlySet<string>;
  focusRules: readonly string[];
  muteRules: readonly string[];
  triage: HomeSkill;
  suite: HomeSkills;
}

// Free-form instructions can change any verdict. An explicit address
// or domain only changes the verdicts for that sender.
const senderRule = (rule: string) =>
  /^(?:vip[: ]+|from )?[^\s@]*@[^\s@]+$/iu.test(rule.trim());

/**
 * Hashes what can change a thread's verdict without the thread itself
 * changing: the Home rules, the person's own addresses, the small model,
 * the skill that judges it with the policies above it, and the version of
 * what core does with the answer. Not the day: a message's dates are read
 * against when it was sent, so a new day weighs no mail again. Nor the
 * skills a card may be routed to, so connecting an app weighs none again
 * either; what helps prepare a card is the card's own (`skills`).
 */
const triageContextHashOf = async ({
  focusRules,
  muteRules,
  own,
  modelId,
  suite,
}: Pick<
  TriageContext,
  "focusRules" | "modelId" | "muteRules" | "own" | "suite"
>): Promise<string> =>
  await sha256Hex(
    JSON.stringify({
      v: briefPromptVersion,
      focusRules: topicsWithin(focusRules).filter((rule) => !senderRule(rule)),
      muteRules: topicsWithin(muteRules).filter((rule) => !senderRule(rule)),
      ownAddressesHash: await sha256Hex(JSON.stringify([...own].toSorted())),
      modelId,
      skills: [suite.triageSkill, ...suite.mandatoryPolicies].map((skill) =>
        skill === null
          ? null
          : [skill.card.scope, skill.card.name, skill.card.version]
      ),
    })
  );

/** Stable fingerprint of a thread's latest message under the active triage context. */
const threadFingerprintOf = async (
  thread: Thread,
  contextHash: string,
  context: Pick<TriageContext, "focusRules" | "muteRules">
): Promise<string> =>
  await sha256Hex(
    JSON.stringify({
      at: new Date(thread.latest.about.at).toISOString(),
      latestCiteKey: thread.cites[0] ?? "",
      latestVersion: thread.latest.source.version,
      priorAnswered: thread.priorAnswered,
      preceding:
        thread.preceding === "sent"
          ? "sent"
          : thread.preceding?.source.source.id,
      previous: thread.priorHuman?.latest.source.version,
      previousKey: thread.priorHuman?.cites[0],
      notices: thread.notices?.map(({ latest }) => [
        latest.source.source.id,
        latest.source.version,
      ]),
      filing: [requestOf(thread).inInbox, requestOf(thread).category],
      preferences: [context.focusRules, context.muteRules].map((rules) =>
        rules.filter(
          (rule) => senderRule(rule) && focused(requestOf(thread), [rule])
        )
      ),
      contextHash,
    })
  );

/** A thread, and which state of it this is. */
interface FingerprintedThread {
  thread: Thread;
  fingerprint: string;
}

const ignoredAs = (
  threadKey: string,
  fingerprint: string
): HomeBriefThreadDecision => ({
  threadKey,
  fingerprint,
  verdict: "ignore",
  entry: null,
});

const ignored = ({
  thread,
  fingerprint,
}: FingerprintedThread): HomeBriefThreadDecision =>
  ignoredAs(thread.key, fingerprint);

/** The citations of `thread`, as an entry holds them. */
const citesOf = ({ cites, connection }: Thread): ReplyBriefEntry["cites"] =>
  cites.map((key) => ({ key, connectionId: connection.id }));

/** What a run read of every connection's mail, as the cards kept before are held against it. */
interface MailRun {
  threads: readonly FingerprintedThread[];
  answered: ReadonlySet<string>;
  /** Whether access was lost or a complete mailbox listing omitted this thread. */
  isGone: (key: string, connectionId: string) => boolean;
}

/** A card made before that still waits, and its own thread as it is now. */
interface KeptCard {
  entry: ReplyBriefEntry;
  fingerprint: string;
  /** Its thread as listed now; undefined when this run didn't come to it. */
  thread: FingerprintedThread | undefined;
  /** Whether its thread was weighed as it is now. */
  settled: boolean;
  /** Whether the person marked it done or put it off, as it stands. */
  aside: boolean;
}

/** When the latest message a card answers came. */
const cameAt = ({ at, latestAt }: ReplyBriefEntry): number =>
  Date.parse(at ?? latestAt);

/** Whether `thread`'s latest message is the one `entry` was made of. */
const sameMessage = (
  { latestAt, version, cites }: ReplyBriefEntry,
  { latest, cites: [latestKey] }: Thread
): boolean =>
  latestAt === new Date(latest.about.at).toISOString() &&
  version === latest.source.version &&
  cites[0]?.key === latestKey;

/**
 * The cards of `cachedThreads` that still wait, and the keys of those that
 * surely don't: the person answered, or the thread is gone. A card this run
 * didn't come to stays as it was, however much mail came since: only an
 * answer, the model's word on a newer message, the person or the window's
 * end takes it off Home. One of a connection that is off isn't shown, and
 * is left as it was kept.
 */
const keptCardsOf = (
  cachedThreads: ReadonlyMap<string, HomeBriefThreadDecision>,
  { threads, answered, isGone }: MailRun,
  now: number,
  {
    since,
    enabled,
    aside,
  }: {
    since: Date;
    enabled: ReadonlySet<string>;
    aside: ReadonlySet<string>;
  }
): { kept: KeptCard[]; closed: string[] } => {
  const listed = new Map(threads.map((item) => [item.thread.key, item]));
  const kept: KeptCard[] = [];
  const closed: string[] = [];
  for (const { threadKey, fingerprint, entry } of cachedThreads.values()) {
    const connectionId = entry?.cites[0]?.connectionId;
    if (
      entry === null ||
      expired(entry, now) ||
      connectionId === undefined ||
      !enabled.has(connectionId) ||
      cameAt(entry) < since.getTime()
    ) {
      continue;
    }
    const thread = listed.get(threadKey);
    if (
      answered.has(threadKey) ||
      // Past the window its own thread isn't listed, while one it answers
      // too may have gone on.
      (Date.parse(entry.latestAt) >= since.getTime() &&
        isGone(threadKey, connectionId))
    ) {
      closed.push(threadKey);
      continue;
    }
    kept.push({
      fingerprint,
      thread,
      settled: thread === undefined || thread.fingerprint === fingerprint,
      aside: aside.has(threadKey),
      entry: {
        ...entry,
        related: entry.related.filter(
          ({ key, cite }) =>
            !answered.has(key) && !isGone(key, cite.connectionId)
        ),
        ...(thread?.fingerprint === fingerprint &&
        sameMessage(entry, thread.thread)
          ? {
              messages: thread.thread.messages,
              cites: citesOf(thread.thread),
            }
          : {}),
      },
    });
  }
  return { kept, closed };
};

/**
 * The threads the model has yet to weigh, latest first. One a kept card
 * answers too is settled while that card and it are both as they were; one
 * whose card's own thread went on is weighed beside that thread.
 */
const unsettledOf = (
  threads: readonly FingerprintedThread[],
  kept: readonly KeptCard[],
  cachedThreads: ReadonlyMap<string, HomeBriefThreadDecision>,
  protectedMail: (thread: Thread) => boolean
): FingerprintedThread[] => {
  const settled = new Map(
    kept
      .filter((card) => card.settled)
      .flatMap(({ entry }) =>
        entry.related.map(({ key, fingerprint }) => [key, fingerprint] as const)
      )
  );
  const beside = new Map(
    kept
      .filter((card) => !card.settled)
      .flatMap(({ entry, thread }) =>
        entry.related.map(
          ({ key }) => [key, thread?.thread.latest.about.at ?? ""] as const
        )
      )
  );
  const weighedAt = ({ thread: { key, latest } }: FingerprintedThread) =>
    Math.max(
      Date.parse(latest.about.at),
      Date.parse(beside.get(key) ?? "") || 0
    );
  const deferred = new Set(
    kept
      .filter((card) => card.aside)
      .flatMap(({ entry }) => [
        entry.key,
        ...entry.related.map(({ key }) => key),
      ])
  );
  return threads
    .filter(({ thread, fingerprint }) => {
      const { key } = thread;
      const before = cachedThreads.get(key);
      if (deferred.has(key) || settled.get(key) === fingerprint) {
        return false;
      }
      // An ignore is valid only until the sender or thread joins open work.
      // Remember triage under that protection to avoid reweighing it forever.
      if (before?.verdict === "ignore") {
        return (
          before.fingerprint !== `protected:${fingerprint}` &&
          (before.fingerprint !== fingerprint || protectedMail(thread))
        );
      }
      return before?.fingerprint !== fingerprint;
    })
    .toSorted(
      (a, b) =>
        weighedAt(b) - weighedAt(a) || a.thread.key.localeCompare(b.thread.key)
    );
};

const relationOf = (thread: Thread, contacts: Contacts) => {
  const { about } = thread.latest;
  const sender = addressOf(about.from) ?? "";
  const received = Date.parse(about.at);
  const prior = (key: string) =>
    (contacts.sent.get(key) ?? []).filter((time) => time < received).length;
  return {
    participatedInThread: thread.participatedInThread,
    priorSentToSender: prior(sender),
    priorSentToDomain: prior(sender.slice(sender.lastIndexOf("@"))),
    colleague: contacts.colleagues.has(sender),
    calendarAttendee: contacts.calendar.has(sender),
  };
};

const isKnown = (relation: ReturnType<typeof relationOf>) =>
  relation.colleague ||
  relation.participatedInThread ||
  relation.priorSentToSender > 0 ||
  relation.calendarAttendee;

/** A thread whose latest message was read, and what its sender wrote there. */
interface ReadableThread extends FingerprintedThread {
  parsed: ParsedMailText;
  words: string;
  relation: ReturnType<typeof relationOf>;
}

/** A thread as the triage reads it, in at most `share` bytes of the request. */
const shownThread = (
  id: string,
  { thread, parsed, words, relation }: ReadableThread,
  own: ReadonlySet<string>,
  share: number
) => {
  const { about } = thread.latest;
  const to = about.to.map((address) => addressOf(address));
  const others = to.filter(
    (address): address is string => address !== null && !own.has(address)
  );
  const head = {
    id,
    sentAt: about.at,
    from: mailSenderOf(parsed.from, about.from),
    address: addressOf(about.from),
    toYou: to.some((address) => address !== null && own.has(address)),
    to: others.slice(0, recipientsMax),
    alsoTo: about.to.length - Math.min(others.length, recipientsMax),
    messages: thread.messages,
    relation,
    subject: plainLine(redactMail(about.title, words), subjectMax),
  };
  return {
    ...head,
    text: cutText(
      words,
      triageTextMax,
      Math.max(0, share - tokensAtMost(promptJsonOf(head)) - 16)
    ),
  };
};

/**
 * The spokes the triage is told of: those that share a word with what it
 * weighs first, then the others, `spokesMax` at most and each in a line, so
 * however many apps a person connected, the list costs the same.
 */
const offeredSpokes = (
  { availableSpokes }: HomeSkills,
  threads: readonly ReadableThread[]
): HomeSkillCard[] => {
  const task = threads
    .map(({ thread, words }) => `${thread.latest.about.title}\n${words}`)
    .join("\n");
  const fitting = new Set(
    selectSkills(
      task,
      availableSpokes.map(({ card }) => card)
    ).map(({ name }) => name)
  );
  return availableSpokes
    .toSorted(
      (a, b) =>
        Number(fitting.has(b.card.name)) - Number(fitting.has(a.card.name))
    )
    .slice(0, spokesMax)
    .map((spoke) => ({
      ...spoke,
      card: {
        ...spoke.card,
        description: trimWholeWords(spoke.card.description, spokeLineMax),
      },
    }));
};

/**
 * What the model answers: each card is held to the skill's own schema on
 * its own (`triageCardOf`), so one that breaks a rule costs neither the
 * others nor a second call.
 */
const triageAnswerSchema = z.object({
  cards: z.array(z.record(z.string(), z.unknown())),
  resolvesCardIds: z.array(z.string()).default([]),
});

/** A line of the model's, cut to `most`, or undefined when it isn't one a brief may show. */
const lineOf = (text: unknown, most: number): string | undefined =>
  typeof text === "string"
    ? (shownBounded(text, most, most * 2) ?? undefined)
    : undefined;

/** `raw` as the card `home-triage` may answer, its lines cut to what a card shows, or null. */
const triageCardOf = (raw: Record<string, unknown>): HomeTriageCard | null => {
  const title = lineOf(raw.title, homeBriefLimits.maxReplyTitleLength);
  const { data, error } = homeTriageCardSchema.safeParse({
    ...raw,
    title,
    // One that can't be shown leaves the card with its title alone.
    summary: lineOf(raw.summary, homeBriefLimits.maxSummaryLength) ?? title,
  });
  if (data === undefined) {
    log.warn("home.triage_card_refused", {
      fields: error.issues.map(({ path }) => path.join(".")).join(","),
    });
    return null;
  }
  return data;
};

/** `item` as another thread a card answers too. */
const relatedOf = ({
  thread,
  fingerprint,
  parsed,
}: ReadableThread): RelatedThread => {
  const { about, source } = thread.latest;
  return {
    key: thread.key,
    fingerprint,
    cite: {
      key: citeKeyOf(thread.latest.source),
      connectionId: thread.connection.id,
    },
    version: source.version,
    sentAt: new Date(about.at).toISOString(),
    address: addressOf(about.from),
    from: mailSenderOf(parsed.from, about.from),
    subject: shownLine(
      redactMail(about.title, parsed.body),
      homeBriefLimits.maxSubjectLength
    ),
    mailUrl: mailUrlOf(thread.connection, about.thread, parsed.link),
  };
};

/** `entry` with `joined` answered by it too, as recent as the latest of them. */
const joinedWith = (
  entry: ReplyBriefEntry,
  joined: readonly RelatedThread[]
): ReplyBriefEntry => ({
  ...entry,
  // One deadline cannot retire other threads the card also answers.
  expiresAt:
    joined.length > 0 || entry.related.length > 0 ? null : entry.expiresAt,
  at: new Date(
    Math.max(cameAt(entry), ...joined.map(({ sentAt }) => Date.parse(sentAt)))
  ).toISOString(),
  related: [
    ...joined,
    ...entry.related.filter(
      ({ key }) => !joined.some((one) => one.key === key)
    ),
  ]
    .filter(({ key }) => key !== entry.key)
    .slice(0, homeBriefLimits.maxRelated),
});

/** What a card says of its own thread's latest message, read in `item`. */
const messageOf = (
  { thread, parsed, words }: ReadableThread,
  own: ReadonlySet<string>
) => {
  const { about, source } = thread.latest;
  const latestAt = new Date(about.at).toISOString();
  const people = [about.from, ...about.to].flatMap(
    (address) => addressOf(address) ?? []
  );
  return {
    thread: about.thread.length <= 1024 ? about.thread : "",
    at: latestAt,
    latestAt,
    version: source.version,
    people: [...new Set(people)]
      .filter((address) => !own.has(address))
      .slice(0, homeBriefLimits.maxPeople),
    from: mailSenderOf(parsed.from, about.from),
    subject: shownLine(
      redactMail(about.title, parsed.body),
      homeBriefLimits.maxSubjectLength
    ),
    mailUrl: mailUrlOf(thread.connection, about.thread, parsed.link),
    snippet: cutText(words, homeBriefLimits.maxSnippetLength) || null,
    messages: thread.messages,
    cites: citesOf(thread),
  };
};

/** The entry of `card`, which `item` is the thread of. */
const entryOf = (
  item: ReadableThread,
  card: HomeTriageCard,
  own: ReadonlySet<string>,
  prior: ReplyBriefEntry | undefined
): ReplyBriefEntry => {
  const { thread } = item;
  // The same message in the same words: a card never rewords itself.
  const unchanged = prior !== undefined && sameMessage(prior, thread);
  const summary = card.summary === card.title ? null : card.summary;
  return {
    kind: "reply",
    key: thread.key,
    // Meetings are prepared from the calendar alone: a thread is never one.
    card: card.type === "needs_prep" ? "needs_action" : card.type,
    priority: card.priority,
    expiresAt: card.expiresAt,
    consultSkills: card.consultSkills,
    skills: "",
    needsCalendar: card.needsCalendar,
    declineSuitable: card.declineSuitable,
    ...messageOf(item, own),
    related: [],
    dismissLabel: unchanged ? prior.dismissLabel : card.dismissLabel,
    text: unchanged ? prior.text : card.title,
    summary: unchanged ? prior.summary : summary,
  };
};

const participants = (entry: ReplyBriefEntry) => [
  ...entry.people,
  ...entry.related.flatMap(({ address }) => address ?? []),
];

const requestTerms = (text: string) =>
  text.toLowerCase().match(/[\p{L}\p{N}]{5,}/gu) ?? [];
// Even a model-requested resolution needs a participant and evidence of
// which obligation changed. In a new thread require a subject reference
// or a distinctive term from the request. "All sorted" alone is ambiguous.
const canResolve = (
  entry: ReplyBriefEntry,
  { thread, words }: ReadableThread
) => {
  const { about } = thread.latest;
  if (!participants(entry).includes(addressOf(about.from) ?? "")) {
    return false;
  }
  if (
    entry.key === thread.key ||
    entry.related.some(({ key }) => key === thread.key)
  ) {
    return true;
  }
  if (Date.parse(about.at) <= cameAt(entry)) {
    return false;
  }
  const reference = new Set(
    requestTerms(`${about.title} ${words.slice(0, triageTextMax)}`)
  );
  return requestTerms(
    [
      entry.subject,
      entry.text,
      ...entry.related.map((other) => other.subject),
    ].join(" ")
  ).some(
    (term) =>
      reference.has(term) &&
      !/^(?:reply|please|request|update|follow|thanks|answer|question|confirmation|status|about|onderwerp|bedankt)$/u.test(
        term
      )
  );
};

/** An open card the model is told of. */
interface OpenCard {
  /** Before detaching any related thread weighed by this call. */
  original: ReplyBriefEntry;
  entry: ReplyBriefEntry;
  fingerprint: string;
  /** Its own thread, weighed again now as a newer message came in it. */
  item?: ReadableThread;
}

/**
 * `entry`, still open, with what `card` says a newer message adds: what it
 * asks now, the skills and the calendar it needs, and how pressing it is.
 * What it is called and what it needs of the person stay: it is one ask.
 */
const updatedBy = (
  entry: ReplyBriefEntry,
  card: HomeTriageCard
): ReplyBriefEntry => ({
  ...entry,
  priority: Math.min(entry.priority, card.priority),
  expiresAt: card.expiresAt,
  summary: card.summary === card.title ? entry.summary : card.summary,
  consultSkills: [
    ...new Set([...card.consultSkills, ...entry.consultSkills]),
  ].slice(0, homeSkillLimits.consultSkills),
  needsCalendar: entry.needsCalendar || card.needsCalendar,
  declineSuitable: entry.declineSuitable || card.declineSuitable,
});

/** The cards and decisions a triage leaves. */
interface Settled {
  replies: { entry: ReplyBriefEntry; fingerprint: string }[];
  /** The threads that wait for nobody, as they are now. */
  ignored: HomeBriefThreadDecision[];
}

/**
 * What the model's `answer` makes of the threads it weighed (`t1`, `t2`,
 * …) and the cards already open (`c1`, `c2`, …). Only an ID core gave out
 * counts, each thread once: as its own card, or as one more a card answers
 * too. An open card goes only when the model says it is settled and
 * someone on it wrote again, or when its thread moves to another card: one
 * the answer says nothing of stays, at its thread's latest message.
 */
const settledBy = (
  answer: z.output<typeof triageAnswerSchema>,
  weighed: readonly ReadableThread[],
  open: readonly OpenCard[],
  { own, suite }: Pick<TriageContext, "own" | "suite">,
  priorReplies: ReadonlyMap<string, ReplyBriefEntry>
): Settled => {
  const threads = new Map<string, ReadableThread>(
    weighed.map((item, index) => [`t${index + 1}`, item] as const)
  );
  const cards = new Map<string, OpenCard>(
    open.map((card, index) => [`c${index + 1}`, { ...card }] as const)
  );
  const cardOfThread = new Map(
    [...cards].flatMap(([id, { item }]) =>
      item === undefined ? [] : [[item, id] as const]
    )
  );
  const gone = new Set(
    answer.resolvesCardIds.filter((id) => {
      const card = cards.get(id);
      return (
        card !== undefined &&
        weighed.some((item) => canResolve(card.original, item))
      );
    })
  );
  const undecided = new Set<string>();
  const used = new Set<string>();
  const claimed = (ids: readonly string[]): ReadableThread[] =>
    ids.flatMap((id) => {
      const item = threads.get(id);
      if (item === undefined || used.has(id)) {
        return [];
      }
      used.add(id);
      return [item];
    });
  const spokes = new Set(suite.availableSpokes.map(({ card }) => card.name));
  const read = answer.cards.flatMap((raw) => {
    const card = triageCardOf(raw);
    const named = homeTriageSourceSchema.safeParse(raw.source).data?.id;
    if (card === null) {
      // It may need them: weighed again next time, never kept as settled.
      undecided.add(named ?? "");
      return [];
    }
    return card.source.kind === "thread"
      ? [
          {
            ...card,
            consultSkills: card.consultSkills.filter((name) =>
              spokes.has(name)
            ),
          },
        ]
      : [];
  });
  /** The threads of the card `item` is the own thread of, which goes as `item` moves. */
  const leftBehind = (item: ReadableThread): RelatedThread[] => {
    const id = cardOfThread.get(item) ?? "";
    const { entry } = cards.get(id) ?? {};
    cards.delete(id);
    return entry?.related ?? [];
  };
  const made: { entry: ReplyBriefEntry; fingerprint: string }[] = [];
  // Every card takes its own thread before any takes another as related.
  const sourced = read.flatMap((card) => {
    const [item] = claimed([card.source.id]);
    return item === undefined ? [] : [{ card, item }];
  });
  for (const { card, item } of sourced) {
    const joined = claimed(card.relatedThreads).flatMap((each) => [
      relatedOf(each),
      ...leftBehind(each),
    ]);
    const intoId = card.mergeIntoCardId ?? "";
    const into = gone.has(intoId) ? undefined : cards.get(intoId);
    if (into !== undefined && into.item !== item) {
      into.entry = joinedWith(updatedBy(into.entry, card), [
        relatedOf(item),
        ...leftBehind(item),
        ...joined,
      ]);
    } else if (into === undefined) {
      made.push({
        entry: joinedWith(
          entryOf(item, card, own, priorReplies.get(item.thread.key)),
          [...joined, ...leftBehind(item)]
        ),
        fingerprint: item.fingerprint,
      });
    } else {
      into.entry = joinedWith(updatedBy(into.entry, card), joined);
    }
  }
  const unnamed = undecided.has("");
  // One whose card couldn't be read is weighed again next time.
  const unread = new Set(
    unnamed ? weighed : [...undecided].flatMap((id) => threads.get(id) ?? [])
  );
  const replies = [
    ...made,
    ...[...cards].flatMap(([id, { entry, fingerprint, item }]) =>
      gone.has(id)
        ? []
        : [
            item === undefined || unread.has(item)
              ? { entry, fingerprint }
              : {
                  entry: joinedWith(
                    { ...entry, ...messageOf(item, own) },
                    entry.related
                  ),
                  fingerprint: item.fingerprint,
                },
          ]
    ),
  ];
  // What a card answers now: the own card of such a thread is no more, and
  // is kept as one, or it would come back beside it.
  const answered = new Set(
    replies.flatMap(({ entry }) => entry.related.map(({ key }) => key))
  );
  return {
    replies,
    ignored: [
      ...[...cardOfThread].flatMap(([item, id]) =>
        !cards.has(id) && answered.has(item.thread.key) ? [ignored(item)] : []
      ),
      ...[...cards].flatMap(([id, { entry, fingerprint, item }]) =>
        gone.has(id)
          ? [ignoredAs(entry.key, item?.fingerprint ?? fingerprint)]
          : []
      ),
      ...[...threads].flatMap(([id, item]) =>
        used.has(id) ||
        unread.has(item) ||
        cards.has(cardOfThread.get(item) ?? "")
          ? []
          : [ignored(item)]
      ),
    ],
  };
};

const completeMessage = ({ thread, words, parsed }: ReadableThread) =>
  thread.messages === 1 &&
  !thread.priorHuman &&
  (thread.notices?.length ?? 0) === 0 &&
  parsed.from !== undefined &&
  words === parsed.body.trim() &&
  !/(?:…|\.\.\.|\[truncated\])$/iu.test(words) &&
  words.length <= 720 &&
  thread.latest.about.title.length <= 120;

// Match by thread, including secondary sources of a merged card. A
// rejected card is undecided, never an implicit ignore. A previous card
// (including a re-opened one) is outside the observation cohort.
const shadowCandidate = (
  item: ReadableThread & { rank: number },
  settled: Settled,
  prior: boolean
): ShadowCandidate => {
  const { thread, words, relation, rank } = item;
  const {
    connection,
    latest: { about },
    key,
  } = thread;
  const { provider } = connection;
  const direct = about.to.some((to) => {
    const address = addressOf(to);
    return address !== null && connection.own.has(address);
  });
  if (
    rank !== 2 ||
    prior ||
    !direct ||
    senderOf(about) === null ||
    connection.source !== "native" ||
    (provider !== "google" && provider !== "microsoft") ||
    !completeMessage(item)
  ) {
    return null;
  }
  const action = settled.replies.some(
    ({ entry }) =>
      entry.key === key || entry.related.some((other) => other.key === key)
  );
  if (!action && !settled.ignored.some(({ threadKey }) => threadKey === key)) {
    return null;
  }
  const flags = {
    protected: false,
    incomplete: false,
    restored: false,
    expired: false,
  };
  const clean = minimizeInboxEvidence({
    ...flags,
    sourceKind: provider === "google" ? "gmail" : "outlook",
    addressedTo: "direct",
    relationship: isKnown(relation) ? "established" : "new",
    title: about.title,
    excerpt: words,
  });
  return clean === "abstain"
    ? null
    : {
        connectionId: connection.id,
        provenance: thread.cites,
        evidence: { ...clean, ...flags },
        home: action ? "action" : "ignore",
      };
};

/** The model's triage of `weighed`, beside the cards still `open`. */
const triageOf = async (
  env: Env,
  person: Identity,
  weighed: readonly ReadableThread[],
  open: readonly OpenCard[],
  context: TriageContext
): Promise<z.output<typeof triageAnswerSchema>> => {
  const { own, suite } = context;
  // Only their addresses the model meets in these messages.
  const named = new Set(
    weighed
      .flatMap(({ thread: { latest } }) => [
        latest.about.from,
        ...latest.about.to,
      ])
      .map((address) => addressOf(address))
  );
  const you = [...own].filter((address) => named.has(address)).slice(0, youMax);
  const promptOf = (threads: unknown[]) =>
    buildHomeTriagePrompt({
      triage: context.triage,
      mandatoryPolicies: suite.mandatoryPolicies,
      availableSpokes: offeredSpokes(suite, weighed),
      clock: { now: context.now.toISOString(), timeZone: context.timeZone },
      preferences: {
        focusRules: topicsWithin(context.focusRules),
        muteRules: topicsWithin(context.muteRules),
      },
      openStackCards: open.map(({ entry }, index) => ({
        cardId: `c${index + 1}`,
        title: entry.text,
        participants: [
          ...new Set([entry.from ?? "", ...entry.people.slice(0, 2)]),
        ].filter((each) => each !== ""),
      })),
      data: { you, threads },
    });
  const share = shareOf(promptOf([]), weighed.length);
  const answer = await homeModelCall(
    env,
    person,
    { day: context.companyDay, caller: context.caller },
    {
      prompt: promptOf(
        weighed.map((item, index) =>
          shownThread(`t${index + 1}`, item, own, share)
        )
      ),
      purpose: "home.brief",
      schema: triageAnswerSchema,
      provenance: weighed.flatMap(({ thread }) => thread.cites),
      maxTokens: triageAnswer.base + triageAnswer.thread * weighed.length,
      timeoutMs: briefTimeoutMs,
      modelId: context.modelId,
    }
  );
  // An answer can combine any of the threads and cards it saw. Reject
  // the whole result if one of those accounts disconnected in flight.
  const cited = new Set([
    ...weighed.map(({ thread }) => thread.connection.id),
    ...open.flatMap(({ original }) => [
      ...original.cites.map((cite) => cite.connectionId),
      ...original.related.map((other) => other.cite.connectionId),
    ]),
  ]);
  const current = await connectionOwnersOf(env, [...cited]);
  if (
    current.length !== cited.size ||
    current.some(
      (owner) => owner.status !== "active" || !ownedBy(owner, person.userId)
    )
  ) {
    throw new Error("A mailbox changed while Home was refreshing. Look again.");
  }
  return answer;
};

/** The most pressing first, and of those the latest. */
const byPriority = (a: ReplyBriefEntry, b: ReplyBriefEntry): number =>
  a.priority - b.priority || cameAt(b) - cameAt(a);

/**
 * Names the skills a card is prepared by, as they are now: the one that
 * drafts, the policies above it and those the card consults. Once one of
 * them changes, what was prepared is no longer the card's.
 */
const skillsOf = async (
  { draftSkill, mandatoryPolicies, availableSpokes }: HomeSkills,
  consulted: readonly string[]
): Promise<string> =>
  await sha256Hex(
    JSON.stringify(
      [
        ...(draftSkill === null ? [] : [draftSkill]),
        ...mandatoryPolicies,
        ...availableSpokes.filter(({ card }) => consulted.includes(card.name)),
      ].map(({ card }) => [card.scope, card.name, card.version])
    )
  );

/** An older request gets the first turn in each mailbox even under a
 * continuous flood. Use the other places for protected work first. Within
 * each round spread across senders too, preserving source order for ties.
 * Return in the original order so IDs never depend on read completion. */
const selectMail = <T extends FingerprintedThread>(
  pending: readonly T[],
  limit: number,
  priority: (item: T) => number,
  cost: (item: T) => number = () => 1
): T[] => {
  if (pending.reduce((total, item) => total + cost(item), 0) <= limit) {
    return [...pending];
  }
  let remaining = limit;
  const queues = Map.groupBy(pending, (item) => item.thread.connection.id);
  const selected = new Set<T>();
  for (const queue of queues.values()) {
    const oldest = queue.at(-1);
    if (oldest !== undefined && cost(oldest) <= remaining) {
      selected.add(oldest);
      remaining -= cost(oldest);
    }
  }
  const rounds = [...queues.values()].flatMap((queue) => {
    const counts = new Map<string, number>();
    return queue
      .filter((item) => !selected.has(item))
      .map((item) => {
        const sender = senderOf(requestOf(item.thread)) ?? item.thread.key;
        const count = counts.get(sender) ?? 0;
        counts.set(sender, count + 1);
        // Reserve the first pass for distinct human senders, even
        // when an automated subject contains alarming words.
        const human =
          !automatedMail(item.thread.latest.about) ||
          item.thread.priorHuman !== undefined;
        return {
          item,
          count,
          rank:
            human && count === 0 ? Math.min(priority(item), 1) : priority(item),
        };
      })
      .toSorted((a, b) => a.rank - b.rank || a.count - b.count)
      .map((value, round) => ({ ...value, round }));
  });
  for (const { item } of rounds.toSorted(
    (a, b) => a.rank - b.rank || a.round - b.round
  )) {
    if (cost(item) <= remaining) {
      selected.add(item);
      remaining -= cost(item);
    }
  }
  return pending.filter((item) => selected.has(item));
};

const protectionOf = (kept: readonly KeptCard[], rules: readonly string[]) => {
  const active = kept.filter((card) => !card.aside);
  const keys = new Set(
    active.flatMap(({ entry }) => [
      entry.key,
      ...entry.related.map(({ key }) => key),
    ])
  );
  const people = new Set(active.flatMap(({ entry }) => participants(entry)));
  const open = (thread: Thread) =>
    keys.has(thread.key) || people.has(senderOf(requestOf(thread)) ?? "");
  const priority = (thread: Thread) => {
    if (open(thread)) {
      return 0;
    }
    const about = requestOf(thread);
    return focused(about, rules) || needsAttention(about.title) ? 1 : 2;
  };
  const filed = (thread: Thread) => {
    const about = requestOf(thread);
    const { category } = about;
    const outside =
      about.inInbox === false ||
      ((category === "promotions" ||
        category === "social" ||
        category === "forums") &&
        !focused(about, rules));
    return outside && !open(thread) && !consequential(about.title);
  };
  return { keys, open, priority, filed };
};

const readMail = async (
  reader: OwnSyncedReader,
  thread: Thread,
  contacts: Contacts
) => {
  const { source, about } = thread.latest;
  const text = await reader.version({
    source: source.source,
    version: source.version,
  });
  if (text === null) {
    return null;
  }
  const parsed = parseMailText(text.text, about.title);
  const words = ownWordsOf(parsed.body);
  return {
    thread,
    parsed: {
      ...parsed,
      from: parsed.from === undefined ? undefined : redactMail(parsed.from),
    },
    words,
    responder: automaticReply(words, about.title, about.automated),
    relation: relationOf(thread, contacts),
  };
};

const mailTurns = (thread: Thread) => [
  ...(thread.priorHuman === undefined ? [] : [thread.priorHuman]),
  thread,
  ...(thread.notices ?? []),
];

// Only fall back to the preceding turn when the message itself identifies
// a responder. Reserve that read in the scan even when no header was set.
const readConversation = async (
  reader: OwnSyncedReader,
  thread: Thread,
  contacts: Contacts
) => {
  const messages = await inTurns(
    mailTurns(thread),
    async (turn) => await readMail(reader, turn, contacts)
  );
  const visible = messages.filter((message) => message !== null);
  const candidate = thread.priorHuman ?? thread;
  const { preceding } = candidate;
  if (
    preceding !== undefined &&
    preceding !== "sent" &&
    visible.some((message) => message.thread === candidate && message.responder)
  ) {
    const prior = await readMail(
      reader,
      {
        key: thread.key,
        connection: thread.connection,
        latest: preceding,
        participatedInThread: candidate.participatedInThread,
        messages: candidate.messages - 1,
        cites: candidate.cites.slice(1),
      },
      contacts
    );
    if (prior !== null) {
      visible.unshift(prior);
    }
  }
  return visible;
};

const filingVerdict = (
  listed: Thread,
  { thread, responder }: NonNullable<Awaited<ReturnType<typeof readMail>>>,
  protection: ReturnType<typeof protectionOf>,
  card: KeptCard | undefined,
  human: boolean,
  action: boolean
) => {
  const { about } = thread.latest;
  // Filing the exact message that backs a card dismisses it, even when
  // a different delivery about that open work would deserve a look.
  if (
    (about.inInbox === false &&
      card?.entry.cites[0]?.key === thread.cites[0]) ||
    protection.filed(thread)
  ) {
    return "quiet";
  }
  if (
    !action &&
    (listed.notices !== undefined || responder || listed !== thread)
  ) {
    if (
      listed.priorAnswered === true ||
      (responder && (listed.priorHuman ?? listed).preceding === "sent")
    ) {
      return "quiet";
    }
    if (
      (!human && protection.keys.has(thread.key)) ||
      (card !== undefined && sameMessage(card.entry, thread))
    ) {
      return "unchanged";
    }
    if (responder) {
      return "quiet";
    }
  }
  return null;
};

/** Each text, including a human turn behind a machine response, spends
 * one of the 48 reads. Nobody past either cut gets a cached verdict. */
const readThreads = async (
  reader: OwnSyncedReader,
  unsettled: readonly FingerprintedThread[],
  protection: ReturnType<typeof protectionOf>,
  contacts: Contacts,
  kept: readonly KeptCard[]
) => {
  const priority = (item: FingerprintedThread) =>
    protection.priority(item.thread);
  const scan = selectMail(unsettled, candidatesMax, priority, ({ thread }) => {
    const { preceding } = thread.priorHuman ?? thread;
    return (
      mailTurns(thread).length +
      Number(preceding !== undefined && preceding !== "sent")
    );
  });
  const results = await inTurns(scan, async (item) => {
    const { thread: listed } = item;
    const visible = await readConversation(reader, listed, contacts);
    const human = visible.find(
      ({ thread, responder }) =>
        !responder && !automatedMail(thread.latest.about)
    );
    const action = visible.find(
      ({ thread, words, responder }) =>
        !responder &&
        automatedMail(thread.latest.about) &&
        (consequential(words) || consequential(thread.latest.about.title))
    );
    const read = human ?? action ?? visible[0];
    if (read === undefined) {
      return { kind: "gone", item } as const;
    }
    const { thread, words, parsed, relation } = read;
    const { about } = thread.latest;
    const card = kept.find(({ entry }) => entry.key === thread.key);
    const verdict = filingVerdict(
      listed,
      read,
      protection,
      card,
      human !== undefined,
      action !== undefined
    );
    if (verdict !== null) {
      return verdict === "quiet"
        ? ({ kind: "quiet", item } as const)
        : ({ kind: "unchanged", item } as const);
    }
    const rank = Math.min(
      protection.priority(thread),
      action !== undefined ||
        needsAttention(words) ||
        /\b(?:mailbox|sender|service) (?:is |has been )?paused\b/iu.test(
          `${about.title}\n${words}`
        )
        ? 1
        : 2
    );
    if (
      rank === 2 &&
      !(human !== undefined && visible.length > 1) &&
      needsNobody({
        automated: automatedMail(about),
        from: addressOf(about.from),
        name: mailSenderOf(parsed.from, about.from),
        subject: about.title,
        words,
        known: isKnown(relation),
        viaService: about.viaService === true,
      })
    ) {
      return { kind: "quiet", item } as const;
    }
    const context = visible
      .filter((other) => other !== read)
      .toSorted((a, b) => Number(b === action) - Number(a === action))
      .map((other) => {
        const { title } = other.thread.latest.about;
        return redactMail(`${title} — ${other.words}`, title).slice(0, 300);
      });
    const safe = redactMail(words, about.title);
    const text =
      context.length === 0
        ? safe
        : `${safe.slice(0, 800)}\nAutomated updates: ${context.join("\n")}`;
    return {
      kind: "eligible",
      item: { ...item, ...read, words: text, rank },
    } as const;
  });
  const eligible = results.flatMap((result) =>
    result.kind === "eligible" ? [result.item] : []
  );
  return {
    weighed: selectMail(eligible, shortlistMax, (item) => item.rank),
    quiet: results.flatMap((result) =>
      result.kind === "quiet" ? [result.item] : []
    ),
    gone: results.flatMap((result) =>
      result.kind === "gone" ? [result.item] : []
    ),
    unchanged: new Map(
      results.flatMap((result) =>
        result.kind === "unchanged"
          ? [[result.item.thread.key, result.item.fingerprint] as const]
          : []
      )
    ),
  };
};

/**
 * Of `cards`, those the model is told of: first those whose own thread it
 * weighs, then those with someone who wrote now, then the most pressing.
 */
const toldOf = (
  cards: readonly OpenCard[],
  weighed: readonly ReadableThread[]
): OpenCard[] => {
  const senders = new Set(
    weighed.flatMap(({ thread }) => addressOf(thread.latest.about.from) ?? [])
  );
  const keys = new Set(weighed.map(({ thread }) => thread.key));
  const rank = ({ item, original: entry }: OpenCard): number => {
    if (item !== undefined || entry.related.some(({ key }) => keys.has(key))) {
      return 0;
    }
    return participants(entry).some((address) => senders.has(address)) ? 1 : 2;
  };
  return cards
    .toSorted((a, b) => rank(a) - rank(b) || byPriority(a.entry, b.entry))
    .slice(0, toldMax);
};

/** The mail of a brief: its cards, what to remember of its threads, and how much was weighed. */
interface Replies {
  replies: ReplyBriefEntry[];
  decisions: HomeBriefThreadDecision[];
  /** The threads not weighed as they are now, for want of room. */
  left: ReadonlySet<string>;
}

/**
 * The cards of `person`'s mail, and the per-thread triage decisions to keep
 * in `Workspace`'s cache, those that changed alone. A thread weighed before
 * as it is now keeps its verdict with no Brain read and no model token;
 * one that can need nobody is settled without the model; and with nothing
 * left to weigh, no call is made.
 */
const repliesOf = async (
  env: Env,
  person: Identity,
  reader: OwnSyncedReader,
  run: MailRun,
  contacts: Contacts,
  context: Omit<TriageContext, "triage">,
  {
    priorReplies,
    cachedThreads,
    ...standing
  }: {
    priorReplies: ReadonlyMap<string, ReplyBriefEntry>;
    cachedThreads: ReadonlyMap<string, HomeBriefThreadDecision>;
    since: Date;
    enabled: ReadonlySet<string>;
    aside: ReadonlySet<string>;
  }
): Promise<Replies> => {
  const { suite } = context;
  const { kept, closed } = keptCardsOf(
    cachedThreads,
    run,
    context.now.getTime(),
    standing
  );
  const protection = protectionOf(kept, context.focusRules);
  const unsettled = unsettledOf(
    run.threads,
    kept,
    cachedThreads,
    protection.open
  );
  if (unsettled.length > 0 && suite.triageSkill === null) {
    throw new Error("Home has no skill to triage with");
  }
  // A card whose thread went on is still open, and the model's to settle;
  // the same message under other rules is weighed as if it were new.
  const wentOn = new Set(
    kept.filter(
      ({ entry, settled, thread, aside }) =>
        !settled &&
        !aside &&
        thread !== undefined &&
        !sameMessage(entry, thread.thread)
    )
  );
  // Settle filed mail from listing metadata before allocating any body reads.
  const { filed = [], pending = [] } = Object.groupBy(unsettled, ({ thread }) =>
    protection.filed(thread) ? "filed" : "pending"
  );
  const {
    weighed,
    quiet: skipped,
    gone,
    unchanged,
  } = await readThreads(reader, pending, protection, contacts, kept);
  const quiet = [...filed, ...skipped];
  const read = new Set(
    [...weighed, ...quiet, ...gone].map(({ thread }) => thread.key)
  );
  const byKey = new Map(weighed.map((item) => [item.thread.key, item]));
  const open: OpenCard[] = [];
  const untold: OpenCard[] = [];
  for (const card of kept) {
    const { entry, fingerprint, aside } = card;
    const now = {
      original: entry,
      fingerprint: unchanged.get(entry.key) ?? fingerprint,
      entry: {
        ...entry,
        // One weighed again now is whatever it is weighed as.
        related: entry.related
          .filter(({ key }) => !read.has(key))
          .map((other) => ({
            ...other,
            fingerprint: unchanged.get(other.key) ?? other.fingerprint,
          })),
      },
    };
    if (!read.has(entry.key)) {
      (aside ? untold : open).push(now);
    } else if (wentOn.has(card)) {
      const item = byKey.get(entry.key);
      // With its message gone, the card goes too.
      open.push(...(item === undefined ? [] : [{ ...now, item }]));
    }
  }
  const told = toldOf(open, weighed);
  untold.push(...open.filter((card) => !told.includes(card)));
  const settled = settledBy(
    weighed.length === 0 || suite.triageSkill === null
      ? { cards: [], resolvesCardIds: [] }
      : await triageOf(env, person, weighed, told, {
          ...context,
          triage: suite.triageSkill,
        }),
    weighed,
    told,
    context,
    priorReplies
  );
  if (context.caller === "background" && context.shadow) {
    context.shadow.day = context.companyDay;
    for (const item of weighed) {
      const { key } = item.thread;
      context.shadow.candidates.push(
        shadowCandidate(
          item,
          settled,
          priorReplies.has(key) ||
            standing.aside.has(key) ||
            cachedThreads.get(key)?.verdict === "reply" ||
            protection.open(item.thread)
        )
      );
    }
  }
  const cards = await Promise.all(
    [...settled.replies, ...untold].map(async ({ entry, fingerprint }) => ({
      fingerprint,
      entry: { ...entry, skills: await skillsOf(suite, entry.consultSkills) },
    }))
  );
  const { aside } = standing;
  const isAside = ({ key }: ReplyBriefEntry): boolean =>
    aside.has(key) && !byKey.has(key);
  return {
    replies: cards
      .map(({ entry }) => entry)
      .filter((entry) => !expired(entry, context.now.getTime()))
      .toSorted(
        (a, b) => Number(isAside(a)) - Number(isAside(b)) || byPriority(a, b)
      )
      .slice(0, repliesMax),
    decisions: [
      ...settled.ignored.map((decision) => {
        const item = byKey.get(decision.threadKey);
        return item === undefined || protection.open(item.thread)
          ? { ...decision, fingerprint: `protected:${decision.fingerprint}` }
          : decision;
      }),
      ...quiet.map((item) =>
        ignoredAs(
          item.thread.key,
          protection.open(item.thread)
            ? `protected:${item.fingerprint}`
            : item.fingerprint
        )
      ),
      ...gone.map(ignored),
      ...closed.map((key) => ignoredAs(key, "closed")),
      ...cards.flatMap(({ entry, fingerprint }): HomeBriefThreadDecision[] => {
        const before = cachedThreads.get(entry.key);
        return before?.fingerprint === fingerprint &&
          JSON.stringify(before.entry) === JSON.stringify(entry)
          ? []
          : [{ threadKey: entry.key, fingerprint, verdict: "reply", entry }];
      }),
    ],
    left: new Set(
      unsettled
        .map(({ thread }) => thread.key)
        .filter((key) => !read.has(key) && !unchanged.has(key))
    ),
  };
};

/**
 * The start of the organization's today, tomorrow and the day after, in
 * its time zone, around `now`; and the zone.
 */
export const daysAround = async (env: Env, now: Date) => {
  const day = 24 * 60 * 60 * 1000;
  const { midnights, timeZone } = await companyMidnightsBetween(
    env.DB,
    new Date(now.getTime() - 2 * day),
    new Date(now.getTime() + 3 * day)
  );
  const today = midnights.findLast((midnight) => midnight <= now);
  const [tomorrow, after] = midnights.filter((midnight) => midnight > now);
  if (today === undefined || tomorrow === undefined || after === undefined) {
    throw new Error("The organization's days could not be read");
  }
  return { today, tomorrow, after, timeZone };
};

/**
 * Of mail cards `cards`, by item ID and when their latest message came,
 * the IDs of those `userId` marked done and no message came to since, or
 * put off until later than `now`.
 */
export const setAsideAmong = async (
  env: Env,
  userId: string,
  cards: readonly { itemId: string; at: number }[],
  now: Date
): Promise<Set<string>> => {
  if (cards.length === 0) {
    return new Set();
  }
  const cameLast = new Map(cards.map(({ itemId, at }) => [itemId, at]));
  const states = await drizzle(env.DB)
    .select({
      itemId: homeItemState.itemId,
      status: homeItemState.status,
      snoozeUntil: homeItemState.snoozeUntil,
      updatedAt: homeItemState.updatedAt,
    })
    .from(homeItemState)
    .where(eq(homeItemState.userId, userId));
  return new Set(
    states
      .filter(({ itemId, status, snoozeUntil, updatedAt }) => {
        const at = cameLast.get(itemId);
        return (
          at !== undefined &&
          // A date still to come says nothing of when it came (waiting-rpc.ts).
          (status === "snoozed"
            ? snoozeUntil !== null && snoozeUntil > now
            : at <= updatedAt.getTime() || at > now.getTime())
        );
      })
      .map(({ itemId }) => itemId)
  );
};

/** The keys of the cards of `cachedThreads` that `person` set aside (`setAsideAmong`). */
const setAsideOf = async (
  env: Env,
  { userId }: Identity,
  cachedThreads: ReadonlyMap<string, HomeBriefThreadDecision>,
  now: Date,
  threads: readonly FingerprintedThread[]
): Promise<Set<string>> => {
  const entries = [...cachedThreads.values()].flatMap(
    ({ entry }) => entry ?? []
  );
  if (entries.length === 0) {
    return new Set();
  }
  const ids = await workspace(env, personalWorkspaceId(userId)).homeItemIds(
    userId,
    entries.map(({ key }) => key)
  );
  // Only a new request or explicit alert ends Done. A receipt can
  // follow either one, and a live Snooze still wins.
  const arrivals = new Map(
    threads.map(({ thread }) => {
      const about = requestOf(thread);
      const requestAt = automatedMail(about) ? 0 : Date.parse(about.at);
      const alert = [thread, ...(thread.notices ?? [])].find(
        ({ latest }) =>
          !automaticSubject(latest.about.title) &&
          consequential(latest.about.title)
      );
      return [
        thread.key,
        alert === undefined
          ? requestAt
          : Math.max(requestAt, Date.parse(alert.latest.about.at)),
      ];
    })
  );
  const cards = entries.map((entry, index) => ({
    key: entry.key,
    itemId: ids[index] ?? "",
    at: Math.max(
      cameAt(entry),
      arrivals.get(entry.key) ?? 0,
      ...entry.related.map(({ key }) => arrivals.get(key) ?? 0)
    ),
  }));
  const aside = await setAsideAmong(env, userId, cards, now);
  return new Set(
    cards.filter(({ itemId }) => aside.has(itemId)).map(({ key }) => key)
  );
};

/** Result of building a Home brief: the brief itself and the per-thread triage cache entries to persist. */
export interface MadeHomeBrief {
  brief: HomeBrief;
  threadDecisions: HomeBriefThreadDecision[];
}

/**
 * Makes `person`'s brief from the connections of `preferences` they can
 * use now (`usable`, by ID), as of `now`: their meetings today and
 * tomorrow, and the mail that waits for their answer, through core's
 * gateway as their own work (`home_briefing`) on the organization's model
 * for small tasks (`modelId`, when it was read already), for `caller`
 * (home-spend.ts). Reads only their own connections, within `briefReads`.
 * Throws `model.no_provider` while the organization has no model, before
 * reading anything; `HomeSpentError` when nobody asked and the day's share
 * is spent; and whatever a read or the model call throws.
 */
export const makeHomeBrief = async (
  env: Env,
  person: Identity,
  preferences: HomePreferences,
  usable: ReadonlyMap<string, BriefUsableConnection>,
  now: Date,
  previous: HomeBrief | null = null,
  cachedThreads: ReadonlyMap<string, HomeBriefThreadDecision> = new Map(),
  {
    modelId: known,
    caller = "asked",
    shadow,
    unread = new Set(),
  }: {
    modelId?: string;
    caller?: HomeCaller;
    /** Ephemeral, minimized comparisons for the background caller only. */
    shadow?: ShadowSample;
    /** The connections whose newest items couldn't be fetched first. */
    unread?: ReadonlySet<string>;
  } = {}
): Promise<MadeHomeBrief> => {
  // The brief's one model call is a small one (`models(env).small`: the
  // organization's model for small tasks, `smallModelOf`), which has a
  // model exactly when the organization has any. So none is made while it
  // has none, whatever there is to brief on, and nothing is read first:
  // the rule `HomeBriefView.canMake` shows.
  const modelId = known ?? (await activeSmallModel(env));
  if (modelId === undefined) {
    throw modelErrors.create("model.no_provider");
  }
  const ids = preferences.enabledConnectionIds.filter((id) => usable.has(id));
  const owners = await connectionOwnersOf(env, ids);
  const owned = ownAddressesOf(person.userId, owners);
  const ownEmailById = new Map(
    owners.flatMap((owner) =>
      ownedBy(owner, person.userId)
        ? [[owner.id, owner.accountEmail] as const]
        : []
    )
  );
  const chosen = ids.flatMap((id): BriefConnection[] => {
    const connection = usable.get(id);
    const own = owned.get(id);
    return connection === undefined
      ? []
      : [
          {
            id,
            name: connection.name,
            source: connection.source ?? null,
            provider: connection.provider ?? null,
            account:
              addressOf(connection.account) ??
              addressOf(ownEmailById.get(id) ?? null),
            own: own ?? new Set<string>(),
          },
        ];
  });
  const enabled = new Set(ids);
  const [reader, days, reach] = await Promise.all([
    ownSyncedReaderAs(env, person.userId),
    daysAround(env, now),
    homeReachOf(env, person, { usable, enabled }),
  ]);
  // What Home may do is the person's own: their skills, met by their own
  // connections alone.
  const suite = await resolveHomeSkillsForPerson(
    env,
    reach.authority,
    async () => await Promise.resolve(reach.held)
  );
  const context = {
    now,
    timeZone: days.timeZone,
    companyDay: companyDayOf(now, days.timeZone),
    shadow,
    modelId,
    caller,
    own: new Set(chosen.flatMap(({ own }) => [...own])),
    focusRules: preferences.focusRules,
    muteRules: preferences.muteRules,
    suite,
  };
  const internal = [
    ...(signInConfig(env)?.domains ?? []),
    ...[
      person.email,
      ...context.own,
      ...chosen.map(({ account }) => account),
    ].flatMap((email) => addressOf(email)?.split("@")[1] ?? []),
  ];
  const contextHash = await triageContextHashOf(context);
  const fingerprintOf = async (thread: Thread) =>
    await threadFingerprintOf(thread, contextHash, context);
  const since = new Date(now.getTime() - homeBriefMailWindowMs);
  const budget: Budget = { ...briefReads };
  const contacts: Contacts = {
    calendar: new Set(),
    colleagues: new Set(),
    sent: new Map(),
  };
  const nothing = {
    meetings: { entries: [], events: 0, left: 0 },
    mail: {
      threads: [],
      seen: new Set<string>(),
      answered: new Set<string>(),
      messages: 0,
      more: true,
    },
  };
  // The last brief already records the order. Rotate beyond the eight
  // connections read on the last turn without storing a second cursor.
  const resume = previous?.sources[briefReads.ownConnections]?.connectionId;
  const offset =
    chosen.length > briefReads.ownConnections
      ? Math.max(
          0,
          chosen.findIndex(({ id }) => id === resume)
        )
      : 0;
  const ordered = [...chosen.slice(offset), ...chosen.slice(0, offset)];
  const cursors = new Map(
    previous?.sources.map((source) => [source.connectionId, source.mailAfter])
  );
  const [pages, calendars] = await Promise.all([
    listMail(
      reader,
      ordered.slice(0, briefReads.ownConnections),
      { from: since, until: now },
      cursors,
      budget
    ),
    inTurns(
      chosen,
      async (connection) =>
        await meetingsOf(
          reader,
          connection,
          { from: days.today, until: days.after, now },
          internal,
          contacts.calendar,
          budget
        )
    ),
  ]);
  const byConnection = new Map(
    chosen.map(({ id }, index) => [id, calendars[index]])
  );
  const reads = await inTurns(ordered, async (connection) => {
    const page = pages.get(connection.id);
    const meetings = byConnection.get(connection.id) ?? nothing.meetings;
    if (page === undefined) {
      return {
        connection,
        meetings,
        mail: nothing.mail,
        synced: true,
        cursor: cursors.get(connection.id),
      };
    }
    const mail = await threadsOf(
      connection,
      page.sources,
      page.more,
      contacts,
      fingerprintOf
    );
    const found = meetings.events + mail.messages > 0;
    const synced = found || (await reader.holds(connection.id));
    return { connection, meetings, mail, synced, cursor: page.cursor };
  });
  contacts.colleagues = await colleaguesAmong(
    env,
    reads.flatMap(({ mail }) =>
      mail.threads.flatMap(({ thread }) => senderOf(requestOf(thread)) ?? [])
    )
  );
  // The meetings of all, earliest first, in a room of their own.
  const meetings = reads
    .flatMap(({ meetings: { entries } }) => entries)
    .toSorted(
      (a, b) =>
        Number(a.pending) - Number(b.pending) ||
        Date.parse(a.at ?? "") - Date.parse(b.at ?? "")
    )
    .slice(0, meetingsMax)
    .toSorted((a, b) => Date.parse(a.at ?? "") - Date.parse(b.at ?? ""));
  const priorReplies = new Map<string, ReplyBriefEntry>(
    (previous?.entries ?? []).flatMap((entry) =>
      entry.kind === "reply" ? [[entry.key, entry] as const] : []
    )
  );
  const mailById = new Map(
    reads.map(({ connection: { id }, mail }) => [String(id), mail] as const)
  );
  const threads = reads.flatMap(({ mail }) => mail.threads);
  const { replies, decisions, left } = await repliesOf(
    env,
    person,
    reader,
    {
      threads,
      answered: new Set(reads.flatMap(({ mail }) => [...mail.answered])),
      isGone: (key, connectionId) => {
        const mail = mailById.get(connectionId);
        return (
          mail === undefined ||
          (!unread.has(connectionId) && !mail.more && !mail.seen.has(key))
        );
      },
    },
    contacts,
    context,
    {
      priorReplies,
      cachedThreads,
      since,
      enabled,
      aside: await setAsideOf(env, person, cachedThreads, now, threads),
    }
  );
  const listedMeetings = new Set(meetings.map(({ key }) => key));
  // With nothing new fetched from any of them, this is still what was known
  // when the last one was made, and says so.
  const old =
    unread.size > 0 &&
    !reads.some(
      ({ connection, synced }) => synced && !unread.has(connection.id)
    )
      ? previous
      : null;
  return {
    brief: {
      format: homeBriefFormat,
      madeAt: old?.madeAt ?? now.toISOString(),
      since: since.toISOString(),
      entries: [...meetings, ...replies],
      sources: reads.map(
        ({ connection, meetings: met, mail, synced, cursor }) => {
          const shownMeetings = met.entries.filter(({ key }) =>
            listedMeetings.has(key)
          ).length;
          const weighed = mail.threads.filter(
            ({ thread }) => !left.has(thread.key)
          ).length;
          return {
            connectionId: connection.id,
            name: connection.name,
            items: shownMeetings + weighed,
            synced,
            unreadAt: unread.has(connection.id) ? now.toISOString() : null,
            ...(cursor === undefined ? {} : { mailAfter: cursor }),
            more: mail.more || weighed < mail.threads.length,
            meetingsLeft: met.left + met.entries.length - shownMeetings,
          };
        }
      ),
      unreachable: preferences.enabledConnectionIds.length - chosen.length,
    },
    threadDecisions: decisions,
  };
};

/** That an erasure of `userId` is recorded, as SQL. */
export const erasedSql = (userId: string): SQL =>
  sql`EXISTS (SELECT 1 FROM ${personErasures}
    WHERE ${personErasures.userId} = ${userId})`;

/** Whether `userId` may act now, and no erasure of theirs is recorded. */
export const standing = async (env: Env, userId: string): Promise<boolean> =>
  await holds(
    env,
    sql`(${activeMember(env, userId)} AND NOT ${erasedSql(userId)})`
  );

/**
 * Deletes `userId`'s D1 `home_item_state` rows for brief items that are
 * absent from the just-published brief (`keptIds`), older than
 * `homeBriefMailWindowMs`, and not currently snoozed.
 */
export const pruneBriefStates = async (
  env: Env,
  userId: string,
  keptIds: readonly string[]
): Promise<void> => {
  const db = drizzle(env.DB);
  const now = new Date();
  const cutoff = new Date(now.getTime() - homeBriefMailWindowMs);
  const notSnoozed = or(
    isNull(homeItemState.snoozeUntil),
    lte(homeItemState.snoozeUntil, now)
  );
  const condition =
    keptIds.length === 0
      ? and(
          eq(homeItemState.userId, userId),
          sql`${homeItemState.itemId} LIKE 'brief:%'`,
          lte(homeItemState.updatedAt, cutoff),
          notSnoozed
        )
      : and(
          eq(homeItemState.userId, userId),
          sql`${homeItemState.itemId} LIKE 'brief:%'`,
          lte(homeItemState.updatedAt, cutoff),
          notSnoozed,
          notInArray(homeItemState.itemId, [...keptIds])
        );
  try {
    await db.delete(homeItemState).where(condition);
  } catch (error) {
    log.warn("home.brief_states_prune_failed", errorFields(error));
  }
};
