import { selectSkills } from "@grasp-os/brain/skills";
import { stripIgnorables } from "@grasp-os/shared/chat";
import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  homeBriefFormat,
  homeBriefLimits,
  homePreferencesLimits,
} from "@grasp-os/shared/home-preferences";
import type {
  BriefAttendee,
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
import { ownSyncedReaderAs } from "./brain/index.ts";
import type {
  AboutAfter,
  AboutSource,
  OwnSyncedReader,
} from "./brain/index.ts";
import type { HomeSkillCard } from "./brain/skill-selection.ts";
import { companyMidnightsBetween } from "./company-day.ts";
import { connectionOwnersOf } from "./connection-owners.ts";
import { homeItemState, personErasures, users } from "./db/core/schema.ts";
import { holds } from "./db/d1.ts";
import { workspace } from "./durable-objects.ts";
import {
  homeBriefMailWindowMs,
  homeThreadPrefix,
  restoredPrefix,
} from "./home-brief-cache.ts";
import type {
  FilteredDecision,
  HomeBriefThreadDecision,
  HomeSourceRead,
} from "./home-brief-cache.ts";
import { homeReachOf, ownAddressesOf } from "./home-calls.ts";
import { homeConnectionsOf } from "./home-choices.ts";
import type { BriefUsableConnection } from "./home-choices.ts";
import type { InboxEvidence } from "./home-decision.ts";
import { minimizeInboxEvidence } from "./home-decision.ts";
import { pilotPolicy, pilotRevision } from "./home-filter.ts";
import {
  automaticReply,
  automaticSubject,
  consequential,
  machineSender,
  mailBodyMax,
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
// Home lists the person's own sync facts by time (`ownSyncedReaderAs`).
// Only these facts supply names, addresses, answers, links and dates.
// Event descriptions and mail bodies come from the listed version.
// All-day events are excluded before reading descriptions. Meetings need
// no model. Mail is grouped by thread. A thread whose latest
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
//   an admin, or no longer their own) is checked at each run, not when
//   they chose it: only one of their own they can use now is read.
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
// - A sync deletion races triage, or a restored cache predates it. Keep
//   every generation an entry, count or decision used. Workspace fences
//   the claim on deletion and checks restored keys against the ledger.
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
 * tomorrow (earliest first) and event versions for their descriptions.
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

type EventFacts = Extract<SyncAbout, { pending: boolean }>;

/** Facts can refresh without changing the text version. Never pair a new body boundary with an older listing. */
const bodyAsListed = async (
  reader: OwnSyncedReader,
  { source, version, about }: AboutSource
): Promise<{ body: string } | "changed" | null> => {
  const current = await reader.version({ source, version });
  if (current === null) {
    return null;
  }
  return JSON.stringify(current.about) === JSON.stringify(about)
    ? { body: current.body }
    : "changed";
};

/**
 * A source's key without its generation (brain/sync.ts `keyOf`: the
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

const mailThreadKey = async (
  connectionId: string,
  thread: string,
  source: AboutSource["source"]
): Promise<string> =>
  thread === ""
    ? `mail:${itemOf(source)}`
    : `mail:${connectionId}/${await sha256Hex(thread)}`;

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
const unseen = /[\p{Cf}\p{Cs}]|[^\P{Cc}\s]/gu;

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
  stripIgnorables(text, "plain")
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

/** Show a person's name or, without a usable name, the words of their address before the @. */
const personNameOf = (
  person: EventFacts["organizer"],
  most: number
): string | null => {
  const name = shownBounded(person?.name ?? "", most);
  if (name !== null) {
    return name;
  }
  const local = addressOf(person?.address ?? null)?.split("@")[0];
  return shownLine(local?.replaceAll(/[._+-]+/gu, " ") ?? "", most);
};

/** Only provider addresses from invitations the person didn't pass on establish a relationship. */
const rememberAttendees = (
  { attendees, myResponse, pending }: EventFacts,
  calendar: Set<string>
) => {
  if (pending || myResponse === "declined" || myResponse === "pending") {
    return;
  }
  for (const person of attendees) {
    const address = addressOf(person.address);
    if (address !== null && person.response !== "declined") {
      calendar.add(address);
    }
  }
};

const attendeesOf = (
  { attendees }: EventFacts,
  internal: readonly string[]
): BriefAttendee[] => {
  const seen = new Set<string>();
  const list: BriefAttendee[] = [];
  for (const person of attendees) {
    const name = personNameOf(person, homeBriefLimits.maxAttendeeLength);
    if (
      name === null ||
      list.length >= homeBriefLimits.maxAttendees ||
      seen.has(name.toLowerCase())
    ) {
      continue;
    }
    seen.add(name.toLowerCase());
    const domain = addressOf(person.address)?.split("@")[1];
    const external =
      domain !== undefined &&
      z.hostname().safeParse(domain).success &&
      !internal.some((own) => domain === own || domain.endsWith(`.${own}`));
    list.push({
      name,
      response: person.response,
      ...(external ? { externalDomain: domain } : {}),
    });
  }
  return list;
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

/** Mail web URL allowlist for Outlook `webLink` values. */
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
  raw: string | null,
  allowed: (parsed: URL) => boolean
): string | null => {
  if (raw === null) {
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
 * - Outlook: Graph's webLink, restricted to Outlook web hosts.
 */
const mailUrlOf = (
  connection: BriefConnection,
  { thread: threadId, link }: ListedMessage["about"]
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
    return safeUrlOn(link, isOutlookMailUrl);
  }
  return null;
};

/** A physical room, never a URL. */
const locationOf = (location: string | null): string | null => {
  const raw = location?.slice(0, homeBriefLimits.maxLocationLength * 4).trim();
  if (raw === undefined || raw === "") {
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

/** Bound before parsing, strip vendor footers and omit lines with addresses. */
const eventDescriptionOf = (body: string, html: boolean): string | null => {
  const bounded = body.slice(0, descriptionInputMax);
  const plain = html && bounded !== "" ? htmlToPlainText(bounded) : bounded;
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

/** Show a meaningful display name, otherwise the provider's sender address. */
const mailSenderOf = ({
  fromName,
  from,
}: ListedMessage["about"]): string | null => {
  const display = shownBounded(
    redactMail(fromName ?? ""),
    homeBriefLimits.maxSenderLength
  );
  if (display !== null && !isMeaninglessSenderName(display)) {
    return display;
  }
  const address = addressOf(from);
  return address !== null && address.length <= homeBriefLimits.maxSenderLength
    ? address
    : null;
};

type MeetingBriefEntry = Extract<HomeBriefEntry, { kind: "meeting" }>;

const meetingEnded = (start: string | null, end: string | null, now: number) =>
  (end === null ? Date.parse(start ?? "") + 30 * 60_000 : Date.parse(end)) <=
  now;

export const expired = (entry: HomeBriefEntry, now: number): boolean =>
  entry.kind === "meeting"
    ? meetingEnded(entry.at, entry.end, now)
    : typeof entry.expiresAt === "string" && Date.parse(entry.expiresAt) <= now;

/** Timed meetings first, then unanswered invitations. Read the exact version for its description. */
const meetingsOf = async (
  reader: OwnSyncedReader,
  connection: BriefConnection,
  day: { from: Date; until: Date; now: Date },
  internal: readonly string[],
  calendar: Set<string>,
  budget: Budget
): Promise<{
  entries: MeetingBriefEntry[];
  events: number;
  left: number;
  remaining: string[];
}> => {
  const { listed, more } = await listEvents(reader, connection, day, budget);
  const upcoming: (AboutSource & { about: EventFacts })[] = [];
  // Past and all-day events can establish contacts without spending a
  // description read that could instead show an upcoming meeting.
  for (const source of listed) {
    const { about } = source;
    if ("pending" in about) {
      rememberAttendees(about, calendar);
      if (
        !about.allDay &&
        !meetingEnded(about.at, about.end, day.now.getTime())
      ) {
        upcoming.push({ ...source, about });
      }
    }
  }
  const sources = upcoming.toSorted(
    (a, b) => Number(a.about.pending) - Number(b.about.pending)
  );
  const entries: MeetingBriefEntry[] = [];
  let read = 0;
  while (
    entries.length < meetingsMax &&
    read < Math.min(sources.length, perConnection.eventTexts)
  ) {
    const turn: typeof sources = [];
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
    const bodies = await Promise.all(
      turn.map(async (source) => await bodyAsListed(reader, source))
    );
    for (const [index, source] of turn.entries()) {
      const { about } = source;
      const readBody = bodies[index];
      const line = shownLine(about.title);
      if (
        line === null ||
        readBody === null ||
        readBody === undefined ||
        readBody === "changed"
      ) {
        continue;
      }
      entries.push({
        kind: "meeting",
        key: `event:${itemOf(source.source)}`,
        text: line,
        at: new Date(about.at).toISOString(),
        end: about.end,
        organizer: personNameOf(
          about.organizer,
          homeBriefLimits.maxOrganizerLength
        ),
        attendees: attendeesOf(about, internal),
        myResponse: about.myResponse,
        pending: about.pending,
        location: locationOf(about.location),
        joinUrl:
          safeUrlOn(about.joinUrl, isVideoUrl) ??
          safeUrlOn(about.location, isVideoUrl),
        eventUrl: safeUrlOn(about.eventUrl, isCalendarUrl),
        description: eventDescriptionOf(readBody.body, about.html),
        cites: [{ key: citeKeyOf(source), connectionId: connection.id }],
      });
    }
  }
  const kept = entries.slice(0, meetingsMax);
  return {
    entries: kept,
    events: listed.length,
    remaining: [
      ...entries
        .slice(kept.length)
        .flatMap(({ cites }) => cites.map(({ key }) => key)),
      ...sources.slice(read).map(citeKeyOf),
    ],
    left:
      entries.length - kept.length + (sources.length - read) + (more ? 1 : 0),
  };
};

/**
 * The threads of a connection's mail since `since`, as the Brain lists
 * them: what one of them is now decides what becomes of its card.
 */
interface MailRead {
  sources: Map<string, string[]>;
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

const senderOf = (about: ListedMessage["about"]) =>
  addressOf(
    /<(?<address>[^<>]+)>\s*$/u.exec(about.from ?? "")?.groups?.address ??
      about.from
  );

// Only explicit sender, domain or subject rules can be matched without
// a model. Other preferences are still judged by the triage skill.
const focused = (about: ListedMessage["about"], rules: readonly string[]) => {
  const sender = senderOf(about);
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

const ownAutomaticReply = (
  about: ListedMessage["about"],
  connection: BriefConnection
) => about.automated && sentByOwner(about, connection);

const threadsOf = async (
  connection: BriefConnection,
  page: readonly AboutSource[],
  more: boolean,
  contacts: Contacts,
  fingerprintOf: (thread: Thread) => Promise<string>
): Promise<MailRead> => {
  const sources = new Map<string, string[]>();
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
    if (ownAutomaticReply(about, connection)) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- preserve source order
    const key = await mailThreadKey(connection.id, about.thread, source.source);
    const theirs = sentByOwner(about, connection);
    seen.add(key);
    // The display citation limit is not a limit on erasure. Even a
    // notice or an older, uncited message can change a thread's verdict.
    const keys = sources.get(key) ?? [];
    keys.push(citeKeyOf(source));
    sources.set(key, keys);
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
    sources,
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
): Promise<string> => {
  const hash = await sha256Hex(
    JSON.stringify({
      about: thread.latest.about,
      latestCiteKey: thread.cites[0] ?? "",
      latestVersion: thread.latest.source.version,
      priorAnswered: thread.priorAnswered,
      preceding:
        thread.preceding === "sent"
          ? "sent"
          : [
              thread.preceding?.source.source.id,
              thread.preceding?.source.version,
              thread.preceding?.about,
            ],
      previous: thread.priorHuman?.latest.source.version,
      previousFacts: thread.priorHuman?.latest.about,
      previousKey: thread.priorHuman?.cites[0],
      notices: thread.notices?.map(({ latest }) => [
        latest.source.source.id,
        latest.source.version,
        latest.about,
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
  return `${homeThreadPrefix}${hash}`;
};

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
  complete: (id: ConnectionId) => boolean;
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
  { latestAt, version, bodyLength, cites }: ReplyBriefEntry,
  { latest, cites: [latestKey] }: Thread
): boolean =>
  latestAt === new Date(latest.about.at).toISOString() &&
  version === latest.source.version &&
  bodyLength === latest.about.bodyLength &&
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
      settled:
        thread === undefined ||
        thread.fingerprint === fingerprint ||
        (fingerprint.startsWith(restoredPrefix) &&
          sameMessage(entry, thread.thread)),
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
  protectedMail: (thread: Thread) => boolean,
  revision: string | null,
  now: number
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
      if (before?.verdict === "filtered") {
        return (
          revision !== before.filter.revision ||
          before.filter.reviewAt <= now ||
          (protectedMail(thread) && !before.filter.protected) ||
          before.fingerprint !== `filtered:${fingerprint}`
        );
      }
      if (
        before?.entry &&
        before.fingerprint.startsWith(restoredPrefix) &&
        sameMessage(before.entry, thread)
      ) {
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
  wholeBody: boolean;
  subject: string | null;
  snippet: string | null;
  words: string;
  relation: ReturnType<typeof relationOf>;
}

/** A thread as the triage reads it, in at most `share` bytes of the request. */
const shownThread = (
  id: string,
  { thread, words, relation }: ReadableThread,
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
    from: mailSenderOf(about),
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
  subject,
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
    bodyLength: about.bodyLength,
    sentAt: new Date(about.at).toISOString(),
    address: addressOf(about.from),
    from: mailSenderOf(about),
    subject,
    mailUrl: mailUrlOf(thread.connection, about),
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

const mailSubjectOf = (title: string, body: string) =>
  shownLine(
    redactMail(title, body.slice(0, mailBodyMax)),
    homeBriefLimits.maxSubjectLength
  );

const snippetOf = (words: string) =>
  cutText(words, homeBriefLimits.maxSnippetLength) || null;

/** Facts may refresh while the same text version is current. Do not draft
 * with a different message, sender or body from the one on the card. */
export const messageAsWeighed = async (
  entry: ReplyBriefEntry | RelatedThread,
  {
    about,
    body,
    source,
  }: Pick<AboutSource, "about" | "source"> & { body: string }
): Promise<{ text: string; address: string | null } | null> => {
  if (
    !isMail(about) ||
    about.sent === true ||
    about.bodyLength !== entry.bodyLength ||
    mailSenderOf(about) !== entry.from ||
    mailSubjectOf(about.title, body) !== entry.subject
  ) {
    return null;
  }
  const at = new Date(about.at).toISOString();
  const message = {
    text: redactMail(ownWordsOf(body), about.title),
    address: addressOf(about.from),
  };
  if ("cite" in entry) {
    return at === entry.sentAt &&
      message.address === entry.address &&
      (await mailThreadKey(entry.cite.connectionId, about.thread, source)) ===
        entry.key
      ? message
      : null;
  }
  return at === entry.latestAt &&
    about.thread === entry.thread &&
    snippetOf(message.text) === entry.snippet
    ? message
    : null;
};

/** What a card says of its own thread's latest message, read in `item`. */
const messageOf = (
  { thread, subject, snippet }: ReadableThread,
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
    bodyLength: about.bodyLength,
    people: [...new Set(people)]
      .filter((address) => !own.has(address))
      .slice(0, homeBriefLimits.maxPeople),
    from: mailSenderOf(about),
    subject,
    mailUrl: mailUrlOf(thread.connection, about),
    snippet,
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
  carried: ReadonlySet<string>;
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
    // These cards kept their wording even when messageOf replaced every
    // citation. Newly made cards may reuse a key without using its history.
    carried: new Set(
      [...cards].flatMap(([id, { entry, item }]) =>
        item && !gone.has(id) ? [entry.key] : []
      )
    ),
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

const completeMessage = ({ thread, words, wholeBody }: ReadableThread) =>
  thread.messages === 1 &&
  !thread.priorHuman &&
  (thread.notices?.length ?? 0) === 0 &&
  wholeBody &&
  !/(?:…|\.\.\.|\[truncated\])$/iu.test(words) &&
  words.length <= 720 &&
  thread.latest.about.title.length <= 120;

// Match by thread, including secondary sources of a merged card. A
// rejected card is undecided, never an implicit ignore. A previous card
// (including a re-opened one) is outside the observation cohort.
const decisionCandidate = (
  item: ReadableThread & { rank: number },
  prior: boolean
) => {
  const { thread, words, relation, rank } = item;
  const {
    connection,
    latest: { about },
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
      };
};

const shadowCandidate = (
  item: ReadableThread & { rank: number },
  settled: Settled,
  prior: boolean
): ShadowCandidate => {
  const candidate = decisionCandidate(item, prior);
  const { key } = item.thread;
  const action = settled.replies.some(
    ({ entry }) =>
      entry.key === key || entry.related.some((other) => other.key === key)
  );
  return candidate &&
    (action || settled.ignored.some((other) => other.threadKey === key))
    ? { ...candidate, home: action ? "action" : "ignore" }
    : null;
};

const triagePrompt = (
  weighed: readonly ReadableThread[],
  open: readonly OpenCard[],
  context: TriageContext
) => {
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
  return promptOf(
    weighed.map((item, index) => shownThread(`t${index + 1}`, item, own, share))
  );
};

/** The most pressing first, and of those the latest. */
const byPriority = (a: ReplyBriefEntry, b: ReplyBriefEntry): number =>
  a.priority - b.priority || cameAt(b) - cameAt(a);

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
  const read = await bodyAsListed(reader, source);
  if (read === null || read === "changed") {
    return read;
  }
  const words = ownWordsOf(read.body);
  return {
    thread,
    subject: mailSubjectOf(about.title, read.body),
    words,
    wholeBody: words === read.body.trim(),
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
  if (messages.includes("changed")) {
    return "changed";
  }
  const visible = messages.filter(
    (message) => message !== null && message !== "changed"
  );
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
    if (prior === "changed") {
      return "changed";
    }
    if (prior !== null) {
      visible.unshift(prior);
    }
  }
  return visible;
};

const filingVerdict = (
  listed: Thread,
  {
    thread,
    responder,
  }: Exclude<Awaited<ReturnType<typeof readMail>>, "changed" | null>,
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
    if (visible === "changed") {
      // The sync queues another refresh. Leave the card out of this triage.
      return { kind: "changed", item } as const;
    }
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
    const { thread, words, relation } = read;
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
        name: mailSenderOf(about),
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
      item: {
        ...item,
        ...read,
        words: text,
        wholeBody: read.wholeBody && text === words,
        snippet: snippetOf(safe),
        rank,
      },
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
    changed: new Set(
      results.flatMap((result) =>
        result.kind === "changed" ? [result.item.thread.key] : []
      )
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

const recoverableMail = (
  connection: BriefConnection,
  about: ListedMessage["about"]
) => {
  const sender = senderOf(about);
  const subject = mailSubjectOf(about.title, "");
  if (
    sentByOwner(about, connection) ||
    sender === null ||
    sender.length > homePreferencesLimits.maxRuleLength ||
    subject === null ||
    shownLine(subject, homeBriefLimits.maxReplyTitleLength) === null ||
    mailUrlOf(connection, about) === null
  ) {
    return null;
  }
  return { sender, subject };
};

const sameFilteredSource = ({ filter }: FilteredDecision, thread: Thread) =>
  filter.sourceId === thread.latest.source.source.id &&
  filter.version === thread.latest.source.version;

// Receipts carry neither a sender nor a subject. Resolve against the live
// personal index, newest first, so an answered or superseded thread never
// offers an old version. Only a click needs the original's text and URL.
export const recoverMail = async (
  env: Env,
  person: Identity,
  receipts: FilteredDecision[],
  now: Date
) => {
  if (!receipts.length) {
    return [];
  }
  const [{ enabled, usable }, reader] = await Promise.all([
    homeConnectionsOf(env, person),
    ownSyncedReaderAs(env, person.userId),
  ]);
  const recent = receipts.filter(
    ({ filter }) =>
      enabled.has(filter.connectionId) &&
      Date.parse(filter.at) >= now.getTime() - homeBriefMailWindowMs
  );
  const owned = ownAddressesOf(
    person.userId,
    await connectionOwnersOf(env, [
      ...new Set(recent.map(({ filter }) => filter.connectionId)),
    ])
  );
  const boxes = Object.groupBy(recent, ({ filter }) => filter.connectionId);
  const pages = await inTurns(Object.values(boxes), async (items = []) => {
    const id = items[0]?.filter.connectionId;
    const box = id === undefined ? undefined : usable.get(id);
    if (!box || id === undefined) {
      return [];
    }
    const connection: BriefConnection = {
      ...box,
      id,
      source: box.source ?? null,
      provider: box.provider ?? null,
      own: owned.get(id) ?? new Set(),
    };
    const wanted = new Map(items.map((item) => [item.threadKey, item]));
    const from = new Date(
      Math.min(...items.map((item) => Date.parse(item.filter.at)))
    );
    const found: {
      receipt: FilteredDecision;
      thread: Thread;
      sender: string;
      subject: string;
    }[] = [];
    let after: AboutAfter | null = null;
    do {
      const page: Awaited<ReturnType<OwnSyncedReader["about"]>> =
        // oxlint-disable-next-line no-await-in-loop -- each page supplies the next cursor
        await reader.about(id, {
          kind: "mail",
          from,
          until: now,
          ...(after ? { after } : {}),
        });
      after = page.next;
      for (const source of page.sources) {
        const { about } = source;
        if (!isMail(about) || ownAutomaticReply(about, connection)) {
          continue;
        }
        // oxlint-disable-next-line no-await-in-loop -- take only the newest turn
        const key = await mailThreadKey(id, about.thread, source.source);
        const receipt = wanted.get(key);
        if (!receipt) {
          continue;
        }
        wanted.delete(key);
        const mail = recoverableMail(connection, about);
        if (
          !mail ||
          receipt.filter.sourceId !== source.source.id ||
          receipt.filter.version !== source.version ||
          receipt.filter.at !== about.at
        ) {
          continue;
        }
        found.push({
          receipt,
          ...mail,
          thread: {
            key,
            connection,
            latest: { connection, source, about },
            participatedInThread: false,
            messages: 1,
            cites: [citeKeyOf(source)],
          },
        });
      }
    } while (after && wanted.size);
    return found;
  });
  const found = pages
    .flat()
    .toSorted(
      (a, b) =>
        Date.parse(b.receipt.filter.at) - Date.parse(a.receipt.filter.at)
    );
  if (!found.length) {
    return [];
  }
  const ids = await workspace(
    env,
    personalWorkspaceId(person.userId)
  ).homeItemIds(
    person.userId,
    found.map(({ thread }) => thread.key)
  );
  const aside = await setAsideAmong(
    env,
    person.userId,
    found.map(({ receipt }, index) => ({
      itemId: ids[index] ?? "",
      at: Date.parse(receipt.filter.at),
    })),
    now
  );
  return found.filter((_, index) => !aside.has(ids[index] ?? ""));
};

export const recoveredEntry = async (
  env: Env,
  person: Identity,
  receipt: FilteredDecision
) => {
  const [item] = await recoverMail(env, person, [receipt], new Date());
  if (!item) {
    return null;
  }
  const { thread, sender } = item;
  const reader = await ownSyncedReaderAs(env, person.userId);
  const read = await readMail(reader, thread, {
    calendar: new Set(),
    sent: new Map(),
    colleagues: new Set(),
  });
  if (read === null || read === "changed") {
    return null;
  }
  const message = messageOf(
    {
      ...read,
      fingerprint: receipt.fingerprint,
      snippet: snippetOf(redactMail(read.words, thread.latest.about.title)),
    },
    new Set()
  );
  const text = shownLine(
    message.subject ?? "",
    homeBriefLimits.maxReplyTitleLength
  );
  const reach = await homeReachOf(env, person);
  const suite = await resolveHomeSkillsForPerson(
    env,
    reach.authority,
    async () => await Promise.resolve(reach.held)
  );
  if (text === null || !reach.connections.has(thread.connection.id)) {
    return null;
  }
  return {
    ...message,
    people: [sender],
    kind: "reply",
    key: thread.key,
    text,
    card: "needs_action",
    priority: 3,
    consultSkills: [],
    skills: await skillsOf(suite, []),
    needsCalendar: false,
    declineSuitable: false,
    related: [],
    dismissLabel: null,
    summary: null,
  } satisfies ReplyBriefEntry;
};

/** A restored card and its prepared work go away together when its
 * source is no longer current. Check only the timestamp of that message,
 * against the personal index rather than a historical version read. */
export const missingRestores = async (
  env: Env,
  person: Identity,
  entries: readonly HomeBriefEntry[],
  restored: readonly string[] = []
) => {
  const missing = new Set<string>();
  if (!restored.length) {
    return missing;
  }
  const sources = await Promise.all([
    homeConnectionsOf(env, person),
    ownSyncedReaderAs(env, person.userId),
  ]).catch(() => null);
  if (!sources) {
    return new Set(restored);
  }
  const [{ enabled }, reader] = sources;
  await inTurns(
    entries.filter((entry) => restored.includes(entry.key)),
    async (entry) => {
      if (entry.kind !== "reply") {
        return;
      }
      const [source] = entry.cites;
      const from = new Date(entry.latestAt);
      if (
        source &&
        enabled.has(source.connectionId) &&
        from.getTime() >= Date.now() - homeBriefMailWindowMs
      ) {
        let after: AboutAfter | null = null;
        do {
          const page: Awaited<ReturnType<OwnSyncedReader["about"]>> | null =
            // oxlint-disable-next-line no-await-in-loop -- continue ties at this timestamp
            await reader
              .about(source.connectionId, {
                kind: "mail",
                from,
                until: new Date(from.getTime() + 1),
                ...(after ? { after } : {}),
              })
              .catch(() => null);
          if (!page) {
            break;
          }
          if (
            page.sources.some(
              (item) =>
                citeKeyOf(item) === source.key && item.version === entry.version
            )
          ) {
            return;
          }
          after = page.next;
        } while (after);
      }
      missing.add(entry.key);
    }
  );
  return missing;
};

const nextReview = (now: Date) => now.getTime() + 24 * 60 * 60 * 1000;

const receiptOf = (
  { thread, fingerprint }: FingerprintedThread,
  revision: string,
  now: Date
): FilteredDecision => ({
  threadKey: thread.key,
  fingerprint: `filtered:${fingerprint}`,
  verdict: "filtered",
  entry: null,
  filter: {
    id: crypto.randomUUID(),
    sourceId: thread.latest.source.source.id,
    version: thread.latest.source.version,
    connectionId: thread.connection.id,
    at: thread.latest.about.at,
    reason: "routine",
    protected: false,
    revision,
    reviewAt: nextReview(now),
  },
});

// Verify before constructing the reduced prompt. Mail that moved while
// the decision ran stays in the already reserved ordinary triage call.
const verifyReceipts = async (
  env: Env,
  person: Identity,
  receipts: FilteredDecision[],
  now: Date
) => {
  const checked = await recoverMail(
    env,
    person,
    receipts,
    new Date(Math.max(now.getTime(), Date.now()))
  );
  const revision = await pilotRevision(env, person);
  return new Set(
    checked
      .filter(({ receipt }) => receipt.filter.revision === revision)
      .map(({ receipt }) => receipt.filter.id)
  );
};

const triageOf = async (
  env: Env,
  person: Identity,
  weighed: readonly (ReadableThread & { rank: number })[],
  open: readonly OpenCard[],
  context: TriageContext,
  candidates: readonly ({
    evidence: InboxEvidence;
    receipt: FilteredDecision;
  } | null)[]
) => {
  const eligible = candidates.flatMap((candidate, index) =>
    candidate ? [{ index, ...candidate }] : []
  );
  const partition = (filtered: readonly number[]) => {
    const indexes = new Set(
      eligible
        .filter((_, index) => filtered.includes(index))
        .map((item) => item.index)
    );
    const remaining = weighed.filter((_, index) => !indexes.has(index));
    return {
      remaining,
      told: toldOf(open, remaining),
      filtered: eligible
        .filter(({ index }) => indexes.has(index))
        .map(({ receipt }) => receipt),
    };
  };
  let selected = partition([]);
  const answer = await homeModelCall(
    env,
    person,
    { day: context.companyDay, caller: context.caller },
    {
      prompt: triagePrompt(weighed, selected.told, context),
      ...(eligible.length > 0
        ? {
            decision: {
              policy: pilotPolicy,
              items: eligible.map(({ evidence }) => evidence),
              verify: async (indexes: readonly number[]) => {
                const verified = await verifyReceipts(
                  env,
                  person,
                  eligible
                    .filter((_, index) => indexes.includes(index))
                    .map(({ receipt }) => receipt),
                  context.now
                );
                return indexes.filter((index) =>
                  verified.has(eligible[index]?.receipt.filter.id ?? "")
                );
              },
              without: (indexes: readonly number[]) => {
                const { remaining, told } = partition(indexes);
                return remaining.length === 0
                  ? { empty: { cards: [], resolvesCardIds: [] } }
                  : triagePrompt(remaining, told, context);
              },
              accepted: (indexes: readonly number[]) => {
                selected = partition(indexes);
              },
            },
          }
        : {}),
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
    ...selected.told.flatMap(({ original }) => [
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
  return { answer, ...selected };
};

/** The mail of a brief: its cards, what to remember of its threads, and how much was weighed. */
interface Replies {
  carried: ReadonlySet<string>;
  replies: ReplyBriefEntry[];
  decisions: HomeBriefThreadDecision[];
  /** Threads left to weigh after a change or for want of room. */
  left: ReadonlySet<string>;
}

// A card whose thread went on is still open, and the model's to settle.
// The same message under other rules is weighed as if it were new.
const wentOn = ({ entry, settled, thread, aside }: KeptCard): boolean =>
  !settled &&
  !aside &&
  thread !== undefined &&
  !sameMessage(entry, thread.thread);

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
  const revision = await pilotRevision(env, person);
  const unsettled = unsettledOf(
    run.threads,
    kept,
    cachedThreads,
    protection.open,
    revision,
    context.now.getTime()
  );
  if (unsettled.length > 0 && suite.triageSkill === null) {
    throw new Error("Home has no skill to triage with");
  }
  // Settle filed mail from listing metadata before allocating any body reads.
  const { filed = [], pending = [] } = Object.groupBy(unsettled, ({ thread }) =>
    protection.filed(thread) ? "filed" : "pending"
  );
  const {
    weighed,
    quiet: skipped,
    gone,
    changed,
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
      (aside || changed.has(entry.key) ? untold : open).push(now);
    } else if (wentOn(card)) {
      const item = byKey.get(entry.key);
      // With its message gone, the card goes too.
      open.push(...(item === undefined ? [] : [{ ...now, item }]));
    }
  }
  const prior = (thread: Thread) =>
    priorReplies.has(thread.key) ||
    standing.aside.has(thread.key) ||
    cachedThreads.get(thread.key)?.verdict === "reply" ||
    protection.open(thread);
  const candidates =
    revision !== null && context.caller === "background"
      ? weighed.map((item) => {
          const { thread } = item;
          const before = cachedThreads.get(thread.key);
          const candidate = decisionCandidate(item, prior(thread));
          if (
            !candidate ||
            !run.complete(thread.connection.id) ||
            (before?.verdict === "filtered" &&
              sameFilteredSource(before, thread)) ||
            item.subject === null ||
            !recoverableMail(thread.connection, thread.latest.about)
          ) {
            return null;
          }
          return {
            evidence: candidate.evidence,
            receipt: receiptOf(item, revision, context.now),
          };
        })
      : [];
  const { answer, remaining, told, filtered } =
    weighed.length === 0 || suite.triageSkill === null
      ? {
          answer: { cards: [], resolvesCardIds: [] },
          remaining: weighed,
          told: toldOf(open, weighed),
          filtered: [],
        }
      : await triageOf(
          env,
          person,
          weighed,
          open,
          { ...context, triage: suite.triageSkill },
          candidates
        );
  untold.push(...open.filter((card) => !told.includes(card)));
  const settled = settledBy(answer, remaining, told, context, priorReplies);
  if (context.caller === "background" && context.shadow) {
    context.shadow.day = context.companyDay;
    for (const item of remaining) {
      context.shadow.candidates.push(
        shadowCandidate(item, settled, prior(item.thread))
      );
    }
  }
  const cards = await Promise.all(
    [...settled.replies, ...untold].map(async ({ entry, fingerprint }) => ({
      fingerprint,
      entry: { ...entry, skills: await skillsOf(suite, entry.consultSkills) },
    }))
  );
  // A review can promote a receipt to a card. An ordinary ignore must
  // leave the original receipt recoverable until the mail window ends.
  const reviewed = (
    decision: HomeBriefThreadDecision,
    item?: FingerprintedThread
  ): HomeBriefThreadDecision => {
    const before = cachedThreads.get(decision.threadKey);
    const protectedMail = !item || protection.open(item.thread);
    if (
      item &&
      before?.verdict === "filtered" &&
      sameFilteredSource(before, item.thread)
    ) {
      return {
        ...before,
        fingerprint: `filtered:${item.fingerprint}`,
        filter: {
          ...before.filter,
          protected: protectedMail,
          revision,
          reviewAt: nextReview(context.now),
        },
      };
    }
    return protectedMail
      ? { ...decision, fingerprint: `protected:${decision.fingerprint}` }
      : decision;
  };
  const { aside } = standing;
  const isAside = ({ key }: ReplyBriefEntry): boolean =>
    aside.has(key) && !byKey.has(key);
  return {
    carried: settled.carried,
    replies: cards
      .map(({ entry }) => entry)
      .filter((entry) => !expired(entry, context.now.getTime()))
      .toSorted(
        (a, b) => Number(isAside(a)) - Number(isAside(b)) || byPriority(a, b)
      )
      .slice(0, repliesMax),
    decisions: [
      ...filtered,
      ...settled.ignored.map((decision) =>
        reviewed(decision, byKey.get(decision.threadKey))
      ),
      ...quiet.map((item) => reviewed(ignored(item), item)),
      ...gone.map(ignored),
      ...closed.map((key) => ignoredAs(key, `${homeThreadPrefix}closed`)),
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
  reads: HomeSourceRead[];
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
    meetings: { entries: [], events: 0, left: 0, remaining: [] },
    mail: {
      sources: new Map<string, string[]>(),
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
  const { replies, decisions, left, carried } = await repliesOf(
    env,
    person,
    reader,
    {
      threads,
      complete: (id) => !unread.has(id) && mailById.get(id)?.more === false,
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
  const sourceReads: HomeSourceRead[] = [];
  return {
    brief: {
      format: homeBriefFormat,
      madeAt: old?.madeAt ?? now.toISOString(),
      since: since.toISOString(),
      entries: [...meetings, ...replies],
      sources: reads.map(
        ({ connection, meetings: met, mail, synced, cursor }) => {
          const weighed = new Set(
            mail.threads
              .map(({ thread }) => thread.key)
              .filter((key) => !left.has(key))
          );
          for (const [item, sources] of mail.sources) {
            sourceReads.push({
              item,
              sources,
              ...(carried.has(item) ? { carried: true } : {}),
              count: weighed.has(item) ? "items" : null,
            });
          }
          let shownMeetings = 0;
          for (const { key, cites } of met.entries) {
            const listed = listedMeetings.has(key);
            if (listed) {
              shownMeetings += 1;
            }
            sourceReads.push({
              item: key,
              sources: cites.map((cite) => cite.key),
              count: listed ? "items" : "meetingsLeft",
            });
          }
          for (const source of met.remaining) {
            sourceReads.push({
              item: source,
              sources: [source],
              count: "meetingsLeft",
            });
          }
          return {
            connectionId: connection.id,
            name: connection.name,
            items: shownMeetings + weighed.size,
            synced,
            unreadAt: unread.has(connection.id) ? now.toISOString() : null,
            ...(cursor === undefined ? {} : { mailAfter: cursor }),
            more: mail.more || weighed.size < mail.threads.length,
            meetingsLeft: met.left + met.entries.length - shownMeetings,
          };
        }
      ),
      unreachable: preferences.enabledConnectionIds.length - chosen.length,
    },
    reads: sourceReads,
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
