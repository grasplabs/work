import { homeBriefLimits } from "@grasp-os/shared/home-preferences";
import type {
  HomeBriefEntry,
  ReplyBriefEntry,
} from "@grasp-os/shared/home-preferences";
import type { HomeTriageCard } from "@grasp-os/shared/home-skills";

import { companyDayOf, dayStart, workingDayAfter } from "./company-day.ts";
import { homeThreadPrefix } from "./home-brief-cache.ts";
import type { HomeBriefThreadDecision } from "./home-brief-cache.ts";
import type {
  Contacts,
  FingerprintedThread,
  ListedMessage,
  MailRun,
  ReadableThread,
  ReadMail,
  Thread,
  TriageContext,
} from "./home-brief.ts";
import { addressIn } from "./home-calls.ts";
import { machineSender, needsNobody, requestTerms } from "./home-mail-text.ts";
import { setAsideAmong } from "./home-set-aside.ts";
import { inTurns } from "./in-turns.ts";

// What the person sent that is still open: a mail of their own that nobody
// wrote after in its thread. The triage weighs each once (home-brief.ts),
// and one that matters is a card for a day, kept with the brief and shown
// from that day on.

/** Most of them weighed in a run, the latest first. */
const weighedMax = 6;

/** Most read to find those: a mere thank-you takes none of their room. */
const readMax = 12;

const dayMs = 24 * 60 * 60 * 1000;

/** How long nobody has answered one before it is weighed: most are answered by then. */
const weighedAfterMs = dayMs;

/** Most a brief keeps, the soonest due first. */
export const followUpsMax = 8;

/** Most of them shown at once. */
const shownMax = 3;

/** The working days after which nobody having answered matters, when the mail names no day. */
const dueAfter = 3;

/** The most days after a mail that a day it names may be: one past that is a slip, or someone's trick. */
const namedWithin = 90;

/** Most characters of what such a mail answered that the triage reads. */
const answeredTextMax = 300;

/** Which state of a mail of theirs is weighed: it never changes, so each is weighed once. */
export const sentFingerprint = `${homeThreadPrefix}sent`;

/** A mail of the person's own that nobody wrote after in its thread. */
export interface SentMail extends FingerprintedThread {
  /** Its thread, by a key of that very mail: a new last message is another card. */
  thread: Thread;
  /** The key of the thread it is in. */
  within: string;
  /** What they sent there right before it, with nobody writing in between. */
  before: ListedMessage | undefined;
  /** The last that someone else wrote there. */
  answered: ListedMessage | undefined;
}

/** One as the triage weighs it. */
export interface ReadSent extends ReadableThread {
  /** Whom it went to, without the person. */
  people: string[];
  /** What it answered, if anything. */
  answered: { from: string | null; sentAt: string; text: string } | null;
}

/** The card of one, with which state of its mail it is of. */
export interface FollowUp {
  entry: ReplyBriefEntry;
  fingerprint: string;
}

/** When `entry`, a follow-up, matters from. */
export const dueAt = ({ followUpOn }: ReplyBriefEntry): number =>
  Date.parse(followUpOn ?? "");

/**
 * Of `items`, all but the follow-ups that aren't due at `now` and those
 * past the first `shownMax` still open, the longest due first. One the
 * person set aside takes no place.
 */
export const withDueFollowUps = async <
  T extends { id: string; entry: HomeBriefEntry },
>(
  env: Env,
  userId: string,
  items: readonly T[],
  now: Date
): Promise<T[]> => {
  const due = items
    .flatMap(({ id, entry }) =>
      entry.kind === "reply" && entry.followUpOn !== undefined
        ? [{ itemId: id, at: Date.parse(entry.latestAt), due: dueAt(entry) }]
        : []
    )
    .filter((each) => each.due <= now.getTime())
    .toSorted((a, b) => a.due - b.due || a.at - b.at);
  const aside =
    due.length > shownMax
      ? await setAsideAmong(env, userId, due, now)
      : new Set<string>();
  const shown = new Set([
    ...aside,
    ...due
      .filter(({ itemId }) => !aside.has(itemId))
      .slice(0, shownMax)
      .map(({ itemId }) => itemId),
  ]);
  return items.filter(
    ({ id, entry }) =>
      entry.kind !== "reply" || entry.followUpOn === undefined || shown.has(id)
  );
};

/** What tells what a mail is about in its `subject`: its telling words, and its numbers. */
const topicOf = (subject: string): Set<string> =>
  new Set([...requestTerms(subject), ...(subject.match(/\d+/gu) ?? [])]);

const isWithin = (some: ReadonlySet<string>, others: ReadonlySet<string>) =>
  some.size > 0 && [...some].every((term) => others.has(term));

/** Whether one of `people` wrote about `subject` after `at`, in a thread of its own. */
const answeredApart = (
  {
    people,
    subject,
    at,
    thread,
  }: { people: readonly string[]; subject: string; at: number; thread: string },
  { received }: Contacts
): boolean => {
  const topic = topicOf(subject);
  return received.some((mail) => {
    if (
      mail.at <= at ||
      mail.thread === thread ||
      !people.includes(mail.from ?? "")
    ) {
      return false;
    }
    // One word in common is too little: "Invoice 1041" answers no "Invoice 1042".
    const other = topicOf(mail.title);
    return isWithin(topic, other) || isWithin(other, topic);
  });
};

/** The follow-ups of `cachedThreads` that still stand, and the keys of those that don't. */
const keptOf = (
  cachedThreads: ReadonlyMap<string, HomeBriefThreadDecision>,
  { wentOn, isGone }: MailRun,
  contacts: Contacts,
  { since, enabled }: { since: Date; enabled: ReadonlySet<string> }
): { kept: FollowUp[]; closed: string[] } => {
  const kept: FollowUp[] = [];
  const closed: string[] = [];
  for (const { entry, fingerprint } of cachedThreads.values()) {
    const connectionId = entry?.cites[0]?.connectionId;
    if (entry?.followUpOn === undefined || connectionId === undefined) {
      continue;
    }
    const { key, people, subject, thread } = entry;
    const at = Date.parse(entry.latestAt);
    if (
      !enabled.has(connectionId) ||
      Math.max(at, dueAt(entry)) < since.getTime()
    ) {
      continue;
    }
    if (
      wentOn(entry, connectionId) ||
      // Past the window it isn't listed any more.
      (at >= since.getTime() && isGone(key, connectionId)) ||
      answeredApart({ people, subject: subject ?? "", at, thread }, contacts)
    ) {
      closed.push(key);
    } else {
      kept.push({ entry, fingerprint });
    }
  }
  return { kept, closed };
};

/**
 * Where it is kept when the person reminded in the thread of key `within`:
 * apart from what came in there, which an absence notice settles anew.
 */
export const remindedKey = (within: string): string => `reminded:${within}`;

/**
 * Whether `mail` reminds of one before it: the person wrote it once the
 * follow-up of that one was due, or after such a reminder, with nobody
 * else writing in between.
 */
const isReminder = (
  { thread: { key, connection, latest }, within, answered }: SentMail,
  cachedThreads: ReadonlyMap<string, HomeBriefThreadDecision>
): boolean => {
  const { about } = latest;
  const nobodySince = (at: string): boolean =>
    answered === undefined || Date.parse(answered.about.at) <= Date.parse(at);
  const reminded = cachedThreads.get(remindedKey(within))?.fingerprint;
  return (
    (reminded !== undefined &&
      nobodySince(reminded.slice(homeThreadPrefix.length))) ||
    [...cachedThreads.values()].some(
      ({ entry }) =>
        entry !== null &&
        entry.key !== key &&
        entry.thread !== "" &&
        entry.thread === about.thread &&
        entry.cites[0]?.connectionId === connection.id &&
        dueAt(entry) <= Date.parse(about.at) &&
        nobodySince(entry.latestAt)
    )
  );
};

const sentAt = ({ thread: { latest } }: SentMail): number =>
  Date.parse(latest.about.at);

type Read = (thread: Thread) => Promise<ReadMail>;

/** Whether `said`, in a mail of the person's own, may ask or promise something. */
const waits = (
  said: Exclude<Awaited<ReturnType<Read>>, "changed" | null>,
  subject: string
): boolean =>
  !said.responder &&
  // What it only passes on isn't theirs.
  !said.passedOn &&
  !needsNobody({
    from: null,
    name: said.from,
    subject,
    words: said.words,
    known: true,
  });

/**
 * `mail` with what it says, and what they sent right before it: a forgotten
 * file or a correction hides no question. "quiet" when neither asks
 * anything of anyone, "changed" when it is to be read again.
 */
const readSent = async (
  read: Read,
  { before, answered, ...mail }: SentMail & { people: string[] }
): Promise<ReadSent | "changed" | "quiet"> => {
  const one = async (latest: ListedMessage | undefined) =>
    latest === undefined ? null : await read({ ...mail.thread, latest });
  const { latest } = mail.thread;
  const [said, first, heard] = await Promise.all([
    one(latest),
    one(before),
    one(answered),
  ]);
  if (said === "changed" || first === "changed" || heard === "changed") {
    return "changed";
  }
  const own = [first, said].filter((each) => each !== null);
  if (said === null || !own.some((each) => waits(each, latest.about.title))) {
    return "quiet";
  }
  return {
    ...mail,
    ...said,
    words: own
      .flatMap(({ passedOn, safe }) => (passedOn ? [] : [safe]))
      .join("\n\n"),
    answered:
      heard === null || answered === undefined
        ? null
        : {
            from: heard.from,
            sentAt: answered.about.at,
            text: heard.safe.slice(0, answeredTextMax),
          },
  };
};

/** What a run makes of the mail the person sent before the model weighs any. */
interface SentRun {
  /** The follow-ups made before that still stand. */
  kept: FollowUp[];
  weighed: ReadSent[];
  /** Those that wait for nobody, by key and which state of them that is. */
  quiet: (readonly [key: string, fingerprint: string])[];
}

/**
 * The mail of the person's own that is the last word in its thread: which
 * follow-ups made of it still stand, and those for the model to weigh. One
 * to nobody but the person or a machine, or to a large group, a reminder,
 * one answered elsewhere and one that asks nothing cost no model.
 */
export const sentOf = async (
  read: Read,
  run: MailRun,
  { contacts, own, now }: Pick<TriageContext, "contacts" | "now" | "own">,
  standing: { since: Date; enabled: ReadonlySet<string> },
  cachedThreads: ReadonlyMap<string, HomeBriefThreadDecision>
): Promise<SentRun> => {
  const { kept, closed } = keptOf(cachedThreads, run, contacts, standing);
  const quiet: [string, string][] = closed.map((key) => [key, sentFingerprint]);
  const asking: (SentMail & { people: string[] })[] = [];
  for (const mail of run.sent) {
    const { thread, fingerprint, within } = mail;
    const { about } = thread.latest;
    if (cachedThreads.has(thread.key)) {
      continue;
    }
    const people = [
      ...new Set(about.to.flatMap((address) => addressIn(address) ?? [])),
    ].filter((address) => !own.has(address));
    if (isReminder(mail, cachedThreads)) {
      // Home stays quiet there until someone else writes.
      quiet.push(
        [thread.key, fingerprint],
        [remindedKey(within), `${homeThreadPrefix}${about.at}`]
      );
    } else if (
      people.every(machineSender) ||
      people.length > homeBriefLimits.maxPeople ||
      answeredApart(
        {
          people,
          subject: about.title,
          at: sentAt(mail),
          thread: about.thread,
        },
        contacts
      )
    ) {
      quiet.push([thread.key, fingerprint]);
    } else if (sentAt(mail) <= now.getTime() - weighedAfterMs) {
      asking.push({ ...mail, people });
    }
  }
  const readNow = await inTurns(
    asking.toSorted((a, b) => sentAt(b) - sentAt(a)).slice(0, readMax),
    async (mail) => ({ mail, said: await readSent(read, mail) })
  );
  return {
    kept,
    weighed: readNow
      .flatMap(({ said }) => (typeof said === "string" ? [] : [said]))
      .slice(0, weighedMax),
    quiet: [
      ...quiet,
      ...readNow.flatMap(({ mail, said }) =>
        said === "quiet" ? [[mail.thread.key, mail.fingerprint] as const] : []
      ),
    ],
  };
};

/** The name people at `address` sign their mail with, or the address. */
const nameOf = (address: string, { received }: Contacts): string =>
  (
    received.find(({ from, name }) => from === address && name !== null)
      ?.name ?? address
  ).slice(0, homeBriefLimits.maxSenderLength);

/** One as the triage reads it, beside its text. */
export const shownSent = (
  id: string,
  { thread, subject, people, answered }: ReadSent,
  { contacts, timeZone }: Pick<TriageContext, "contacts" | "timeZone">,
  recipientsMax: number
) => {
  const { at } = thread.latest.about;
  return {
    id,
    sentAt: at,
    // What "Friday" in it is reckoned from.
    sentOn: new Intl.DateTimeFormat("en-GB", {
      timeZone,
      dateStyle: "full",
    }).format(new Date(at)),
    to: people.slice(0, recipientsMax).map((address) => ({
      name: nameOf(address, contacts),
      colleague: contacts.colleagues.has(address),
    })),
    alsoTo: Math.max(0, people.length - recipientsMax),
    subject,
    answered,
  };
};

/** `entry`, of the mail `item` of the person's own, as the follow-up `card` says it is. */
export const followUpOf = (
  entry: ReplyBriefEntry,
  { people: [first = ""] }: ReadSent,
  { type, followUpOn }: HomeTriageCard,
  { contacts, timeZone }: Pick<TriageContext, "contacts" | "timeZone">
): ReplyBriefEntry => {
  const sentOn = companyDayOf(new Date(entry.latestAt), timeZone);
  const daysAhead =
    followUpOn === null
      ? -1
      : (Date.parse(followUpOn) - Date.parse(sentOn)) / dayMs;
  const on =
    followUpOn !== null && daysAhead >= 0 && daysAhead <= namedWithin
      ? followUpOn
      : workingDayAfter(sentOn, dueAfter);
  return {
    ...entry,
    card: type === "needs_action" ? type : "needs_reply",
    expiresAt: null,
    declineSuitable: false,
    followUpOn: new Date(dayStart(on, timeZone)).toISOString(),
    from: nameOf(first, contacts),
  };
};
