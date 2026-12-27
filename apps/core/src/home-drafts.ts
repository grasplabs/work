import { skillNeedsOf } from "@grasp-os/brain/skill-needs";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import {
  homeBriefLimits,
  homePreferencesErrors,
} from "@grasp-os/shared/home-preferences";
import type {
  HomeOfferedAction,
  HomePrepared,
  HomeRecipients,
  HomeWriter,
  NamedMail,
  PreparedCard,
  PreparedCards,
  ReplyBriefEntry,
} from "@grasp-os/shared/home-preferences";
import {
  homeDraftOutputSchema,
  homeSkillLimits,
} from "@grasp-os/shared/home-skills";
import type { HomeDraftOutput } from "@grasp-os/shared/home-skills";
import type { ConnectionId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { nameOfDomain } from "@grasp-os/shared/organization";
import type { PageLanguage } from "@grasp-os/shared/page-limits";
import type { Identity } from "@grasp-os/shared/rpc";
import { stripIgnorables } from "@grasp-os/shared/visible-text";
import { z } from "zod";

import { ownSyncedReaderAs } from "./brain/index.ts";
import type { OwnSyncedReader } from "./brain/index.ts";
import type { HomeSkillCard } from "./brain/skill-selection.ts";
import { companyDayOf, daysAround } from "./company-day.ts";
import { readCompanyEvidence, toldOf } from "./company-evidence.ts";
import type { Evidence } from "./company-evidence.ts";
import { companyEvidenceRead } from "./history-access.ts";
import type { HomeCard, KeptPrepared } from "./home-brief-cache.ts";
import {
  areAlike,
  colleaguesAmong,
  messageAsWeighed,
  writtenMailOf,
} from "./home-brief.ts";
import type { WrittenMail } from "./home-brief.ts";
import {
  busyTimesOf,
  companyAddresses,
  freeSlotsOf,
  homeCall,
  homeReachOf,
  inputCheckOf,
  isThreadsOwn,
  isTaken,
  latestOf,
  lookupInputOf,
  offerWindow,
  readableSlots,
  recipientsOf,
} from "./home-calls.ts";
import type { HomeReach, LatestMessage, TimeSpan } from "./home-calls.ts";
import { homeConnectionsOf, shownPrepared } from "./home-choices.ts";
import type { HomeConnections } from "./home-choices.ts";
import { requirePins, withStandingDrafts } from "./home-knowledge.ts";
import {
  asksForInstructions,
  draftTextMax,
  earlierTextMax,
  hasMailHistory,
  relatedTextMax,
  writingHabitsOf,
} from "./home-mail-text.ts";
import type { WritingHabits } from "./home-mail-text.ts";
import {
  readRoutedSpokes,
  resolveHomeSkillsForPerson,
} from "./home-skills-resolve.ts";
import {
  buildHomeDraftPrompt,
  filterFollowUpActions,
  routedSpokesOf,
  runBoundedSpokeReads,
} from "./home-skills.ts";
import type { HomeSkill, HomeSkills, SpokeRead } from "./home-skills.ts";
import { soulReplyTo } from "./home-soul.ts";
import type { SoulReply } from "./home-soul.ts";
import {
  HomeSpentError,
  homeModelCall,
  homeSpendLimits,
} from "./home-spend.ts";
import { cutText } from "./home-text.ts";
import { workspace } from "./platform/durable-objects.ts";
import { personalWorkspaceId } from "./platform/personal-workspace.ts";

// What a mail card of a person's Home brief is prepared with: the reply in
// their words, the options of a decision, why it matters, the follow-ups a
// connected app offers and who it would all go to. Each card in a call of
// its own of the organization's model for small tasks, by `home-draft` and
// the skills it was routed to (home-skills.ts), so nothing of one card is
// ever near another's.
//
// How it can fail, and what holds:
//
// - Every card is the person's own: read from their own brief, with their
//   own connections and only those (home-calls.ts), and kept in their own
//   Workspace object. Nothing is sent or done here: a draft is text until
//   they press (home-send.ts).
// - The mail, what a lookup found and the tools a connection describes are
//   others' text: they go in as JSON between tags they can't close, the
//   model has no tools, and its answer is held to a schema. A follow-up is
//   only one of a routed skill's own write tools, its input checked
//   against the tool's own schema, shown whole, and waits for a press.
// - A reply tells someone, a colleague too, what they weren't told. An
//   earlier message, and another mail the card answers, goes in only when
//   everyone who gets the reply was on it, by their own address
//   (`sawAll`), and none does while who gets it can't be told. One
//   exception: another mail the card answers may go to colleagues alone,
//   people active here now, when someone outside wrote it themself. That
//   is nobody active here and no address at one of the company's domains
//   (`companyAddresses`), which may be a colleague without an account or a
//   shared mailbox. One that passes a message on, or can't be told from
//   one that does (`passesOn`), is held to the rule: that may be internal.
// - What another app said of someone goes outside: a draft with a figure,
//   address or phrase that only a lookup holds is thrown away
//   (`carries`). That proves no draft clean: the person reads it first.
//   A reply to colleagues alone may say what was looked up, unchecked:
//   it comes from the person's own app, for their own work with them, and
//   they read it before it goes.
// - Whoever writes decides what is looked up in the company's knowledge. It
//   is read as everyone in the company may, without the memories its
//   sources dispute; a passage of a document is never known to be
//   disputed. `carries` holds none of it back: the skill keeps what wasn't
//   asked out of what goes outside, and the card names what the draft was
//   given (`sources`), for the person to judge.
// - A fact is withdrawn, erased or changed: checked before each request,
//   and whenever the draft is kept, shown, rewritten or sent
//   (home-knowledge.ts).
// - What the person wrote to others turns up in a draft: of those mails the
//   model gets how they greet, how they close and how long they write, and
//   no other word (`writingHabitsOf`).
// - A time nobody is free at: a draft may name only times the person's own
//   calendars left free as it was made (`isOffered`).
// - Two runs at once: a claim on each card (home-store.ts
//   `claimHomeCards`). One that dies leaves a claim that lapses.
// - A card that can't be prepared, time after time: each run by itself that
//   fails says when (`failed_at`), and the next takes the others first
//   (home-auto-refresh.ts). It takes no other card along.
// - A mailbox that can't be read for a moment: the card isn't prepared, and
//   is tried again. Nothing is kept that says less than it should. While
//   the mailbox itself is out of reach, its cards say so (`unavailable`),
//   so nobody asks for each of the rest only to hear the same.

/** The longest one call may take: well inside a claim (`homeCardClaimMs`). */
const draftTimeoutMs = 75_000;

/** Most tokens a draft answers, what it thinks first among them. */
const draftAnswerMax = 1800;

/** Most other mails a card answers that its draft reads. */
const relatedMax = 3;

/** Most characters of what one lookup found. */
const lookupMax = 1500;

/** Most characters of a follow-up tool's input schema: a longer one isn't offered. */
const toolSchemaMax = 3000;

/** Mail hosts anyone can have an address at: their name says nothing of a company. */
const publicMailHosts: ReadonlySet<string> = new Set([
  "gmail",
  "googlemail",
  "outlook",
  "hotmail",
  "live",
  "msn",
  "icloud",
  "me",
  "yahoo",
  "proton",
  "protonmail",
  "gmx",
  "web",
  "aol",
]);

/** Search for the cited sender's company, then their display name. */
const searchedFor = (address: string | null, from: string | null): string[] => {
  const domain = address?.split("@")[1] ?? "";
  const company = nameOfDomain(domain)?.toLowerCase() ?? "";
  const name = from === null || from.includes("@") ? "" : from;
  return [publicMailHosts.has(company) ? "" : company, name].filter(
    (words) => words.length > 1
  );
};

/** What a tool takes, as its connection describes it, and that connection. */
interface ToolInput {
  connectionId: ConnectionId;
  input: string;
}

/** The tools each skill may use on Home, by the skill's name, then the tool's. */
type SkillTools = ReadonlyMap<string, ReadonlyMap<string, ToolInput>>;

/**
 * The tools `spokes` name for Home, as the person's connections describe
 * them. A skill that needs a connection uses its tools alone: another app
 * may name a tool the same, and would be asked and written to in its place.
 */
const skillToolsOf = async (
  env: Env,
  { owners, tools }: HomeReach,
  spokes: readonly HomeSkill[]
): Promise<SkillTools> => {
  const providers = new Map(owners.map(({ id, provider }) => [id, provider]));
  const matched = spokes.map(({ card, home, text }) => {
    const needed = skillNeedsOf(text)?.connections ?? [];
    const named = new Set([...home.readTools, ...home.writeTools]);
    const its = tools.filter(
      ({ action, connectionId }) =>
        named.has(action) &&
        (needed.length === 0 ||
          needed.includes(providers.get(connectionId) ?? ""))
    );
    return { name: card.name, its };
  });
  const byConnection = Map.groupBy(
    matched.flatMap(({ its }) => its),
    ({ connectionId }) => connectionId
  );
  const described = new Map(
    await Promise.all(
      [...byConnection].map(async ([connectionId, each]) => {
        try {
          const read = await env.CONNECT.connectionTools({
            connectionId,
            actions: [...new Set(each.map(({ action }) => action))],
          });
          return [
            connectionId,
            new Map(read.map(({ name, input }) => [name, input])),
          ] as const;
        } catch (error) {
          // Its tools can't be read now: the cards are prepared without them.
          log.warn("home.tools_unread", errorFields(error));
          return [connectionId, new Map<string, string>()] as const;
        }
      })
    )
  );
  return new Map(
    matched.map(({ name, its }) => [
      name,
      // Two connections with one tool: the first that could be read, as the
      // reach lists them.
      new Map(
        its.toReversed().flatMap(({ action, connectionId }) => {
          const input = described.get(connectionId)?.get(action);
          return input === undefined
            ? []
            : [[action, { connectionId, input }] as const];
        })
      ),
    ])
  );
};

/** What one lookup of a card came to, as its draft reads it. */
type Lookup = { skill: string; tool: string } & (
  | { found: string }
  | { failed: true }
);

/** The lookups of a card through its `spokes`: built here, from who wrote. */
const lookupsOf = async (
  env: Env,
  person: Identity,
  words: readonly string[],
  spokes: readonly HomeSkill[],
  skillTools: SkillTools
): Promise<Lookup[]> => {
  const reads = spokes.flatMap((spoke): SpokeRead<unknown>[] => {
    for (const tool of spoke.home.readTools) {
      const described = skillTools.get(spoke.card.name)?.get(tool);
      if (described === undefined) {
        continue;
      }
      const asked = words
        .map((each) =>
          lookupInputOf(described.input, each, spoke.home.readInput[tool])
        )
        .filter((input) => input !== null);
      if (asked.length > 0) {
        return asked.map((input) => ({
          skill: spoke.card.name,
          tool,
          run: async () =>
            await homeCall(env, {
              personId: person.userId,
              connectionId: described.connectionId,
              action: tool,
              input,
              press: null,
            }),
        }));
      }
    }
    return [];
  });
  const results = await runBoundedSpokeReads(reads, { spokes });
  return results.flatMap((result): Lookup[] => {
    if (result.status === "over_budget" || result.status === "refused") {
      return [];
    }
    const { skill, tool } = result;
    return [
      result.status === "ok"
        ? {
            skill,
            tool,
            found: (JSON.stringify(result.value) ?? "").slice(0, lookupMax),
          }
        : { skill, tool, failed: true },
    ];
  });
};

/** Runs of this many words, two texts rarely share by chance. */
const phraseWords = 6;

/** What tells `text` apart: its longer figures, its addresses and its phrases. */
export const tellsOf = (text: string): Set<string> => {
  const plain = text.toLowerCase();
  const words = plain.match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set([
    ...plain
      .split(/[\s<>()[\]",;:]+/u)
      .filter((word) => /^[^@]+@[^@.]+\.[^@]+$/u.test(word)),
    ...(plain.match(/\d[\d.,]*/gu) ?? [])
      .map((figure) => figure.replaceAll(/\D/gu, ""))
      .filter((figure) => figure.length >= 4),
    ...words.flatMap((_, at) =>
      at + phraseWords <= words.length
        ? [words.slice(at, at + phraseWords).join(" ")]
        : []
    ),
  ]);
};

/** Whether `draft` carries something `theirs` holds and `its` doesn't. */
export const carries = (
  draft: string,
  its: string,
  theirs: string
): boolean => {
  const own = tellsOf(its);
  const other = tellsOf(theirs);
  return [...tellsOf(draft)].some((tell) => other.has(tell) && !own.has(tell));
};

/** Every text of `draft` that could be sent. */
const bodiesOf = (draft: HomeDraftOutput): string[] => [
  draft.primaryDraft?.body ?? "",
  draft.declineDraft ?? "",
  ...draft.options.map(({ body }) => body),
];

/**
 * Names this very draft, for the message it answers, the people it goes to
 * and what it offers to do beside it, in order: a press names one of those
 * by its place. Whether one was done is no part of it.
 */
const revisionOf = async (
  answers: LatestMessage | null,
  prepared: Omit<HomePrepared, "revision">
): Promise<string> =>
  await sha256Hex(
    JSON.stringify([
      answers?.identity ?? null,
      prepared.recipients,
      prepared.reply,
      prepared.decline,
      prepared.options,
      prepared.slots,
      prepared.followUps.map(
        ({ skill, tool, label, summary, input, connectionId }) => [
          skill,
          tool,
          label,
          summary,
          input,
          connectionId,
        ]
      ),
    ])
  );

/**
 * Whether `prepared` was made for `latest`, the thread's latest message
 * now: not once a newer one came, from anyone.
 */
export const preparedFor = async (
  prepared: HomePrepared,
  latest: LatestMessage
): Promise<boolean> =>
  prepared.revision === (await revisionOf(latest, prepared));

/** A card about to be prepared, with all it is prepared from. */
interface Material {
  card: HomeCard;
  latest: LatestMessage | null;
  text: string;
  /** The other mails its one answer settles. */
  related: (NamedMail & WrittenMail)[];
  /** What was said in its thread before, the oldest first. */
  earlier: (NamedMail & WrittenMail)[];
  /** How the person writes to someone like those it goes to. */
  habits: WritingHabits[];
  /** What the company knows of what is asked. */
  knowledge: Evidence[];
  spokes: HomeSkill[];
  lookups: Lookup[];
  external: boolean;
}

/** The person's time as it was read for a run; null when no calendar could be. */
interface FreeTime {
  now: Date;
  until: Date;
  timeZone: string;
  taken: TimeSpan[] | null;
  offered: ReturnType<typeof readableSlots>;
}

/** What every card of a run shares. */
interface Run {
  env: Env;
  person: Identity;
  usable: HomeConnections["usable"];
  reach: HomeReach;
  reader: OwnSyncedReader;
  routed: readonly HomeSkill[];
  skillTools: SkillTools;
  /** The person's own Souls a card was routed to. */
  souls: readonly HomeSkillCard[];
  /** The language the person has Grasp in, where a page has said. */
  language: PageLanguage | undefined;
}

/** At most `most` characters of a mail as people see it: others could hold an order nobody reads. */
const seenOf = (text: string, most: number): string =>
  stripIgnorables(text, "emoji").slice(0, most).toWellFormed();

/** The message as it was weighed, limited to the draft's share. */
const messageOf = async (
  { reader }: Run,
  entry: ReplyBriefEntry
): Promise<{ text: string; address: string | null } | null> => {
  const key = entry.cites[0]?.key;
  if (key === undefined) {
    return null;
  }
  const read = await reader.version({
    // A card cites only what a sync kept (home-brief.ts `citeKeyOf`).
    source: { producer: "sync", id: key.slice("sync:".length) },
    version: entry.version,
  });
  const message = read === null ? null : messageAsWeighed(entry, read);
  return message === null
    ? null
    : {
        address: message.address,
        text: seenOf(message.text, draftTextMax),
      };
};

/** Those of `named` that Home may still read, each in at most `most` characters. */
const mailsOf = async (
  { reach, reader }: Run,
  named: readonly NamedMail[],
  most = Number.POSITIVE_INFINITY
): Promise<(NamedMail & WrittenMail)[]> => {
  const read = await Promise.all(
    named
      .filter(({ connectionId }) => reach.connections.has(connectionId))
      .map(async (each) => {
        const mail = await writtenMailOf(reader, each);
        return mail === null
          ? []
          : [
              {
                ...each,
                ...mail,
                text: seenOf(mail.text, most),
              },
            ];
      })
  );
  return read.flat();
};

/**
 * Whether all of `people` could read `mail`: each was on it by their own
 * address, as `conversation` has it now or, for one it doesn't tell of, as
 * it was synced.
 */
const sawAll = (
  { at, people: on }: WrittenMail,
  people: readonly string[],
  conversation: LatestMessage["conversation"]
): boolean => {
  const listed = conversation.filter((message) => message.at === at);
  const seen = listed.length === 0 ? [on] : listed.map((one) => one.people);
  return seen.every((each) =>
    people.every((address) => each.includes(address))
  );
};

/**
 * How the person writes in those of `sent` that went to `sender`, or to
 * others who are all colleagues, or all outside the company, as `people`,
 * whom the reply goes to, are. One that passes a mail on says how someone
 * else writes.
 */
const habitsOf = (
  { person, reach }: Run,
  sent: readonly WrittenMail[],
  {
    sender,
    people,
    colleagues,
  }: {
    sender: string | null;
    people: readonly string[];
    colleagues: ReadonlySet<string>;
  }
): WritingHabits[] =>
  sent
    .filter(({ yours, people: all, text }) => {
      const readers = all.filter((each) => !reach.own.has(each));
      return (
        yours &&
        !hasMailHistory(text) &&
        ((sender !== null && readers.includes(sender)) ||
          areAlike(readers, people, colleagues))
      );
    })
    .map(({ text }) => writingHabitsOf(text, person.name));

/** What the company knows of what `text` asks, without what is disputed in it, or null when it can't be read now. */
const knowledgeOf = async (
  { env, person }: Run,
  { needsBrain, subject }: ReplyBriefEntry,
  text: string
): Promise<Evidence[] | null> => {
  if (!needsBrain) {
    return [];
  }
  try {
    const found = await readCompanyEvidence(
      env,
      person.userId,
      [subject ?? "", text].filter(Boolean).join("\n\n")
    );
    return found.filter(({ pin }) => !pin.contested);
  } catch (error) {
    log.warn("home.knowledge_unread", errorFields(error));
    return null;
  }
};

/** Why a card can't be prepared from its thread now (`latestFor`). */
type Unprepared = "moved" | "unread" | "unreachable";

/**
 * The latest message of a card's thread as its mailbox has it: `moved` when
 * that isn't the one the card weighed, or is the person's own where the card
 * answers someone else's; `unread` when it couldn't be read now,
 * `unreachable` when its whole mailbox couldn't; null for a thread no
 * reply can go in from here.
 */
const latestFor = async (
  { env, person, reach }: Run,
  entry: ReplyBriefEntry
): Promise<LatestMessage | Unprepared | null> => {
  const suite = reach.suites.find(
    ({ connectionId }) => connectionId === entry.cites[0]?.connectionId
  );
  if (suite === undefined || entry.thread === "") {
    return null;
  }
  try {
    const latest = await latestOf(
      env,
      person.userId,
      suite,
      entry.thread,
      reach.own
    );
    const theirs =
      entry.followUpOn === undefined
        ? !latest.own &&
          (latest.from === null ||
            entry.people.length === 0 ||
            entry.people.includes(latest.from))
        : latest.own;
    // The sync and this read take the time from the same field.
    return theirs && latest.at === Date.parse(entry.latestAt)
      ? latest
      : "moved";
  } catch (error) {
    log.warn("home.thread_unread", errorFields(error));
    return isThreadsOwn(error) ? "unread" : "unreachable";
  }
};

/** A card's own mail, as the checks on its draft compare it. */
const heldBy = ({
  card: { entry },
  text,
  related,
  earlier,
}: Material): string =>
  [
    text,
    entry.subject ?? "",
    entry.from ?? "",
    entry.people.join(" "),
    ...[...related, ...earlier].flatMap((mail) => [
      mail.from ?? "",
      mail.subject ?? "",
      mail.text,
    ]),
  ].join("\n\n");

/** All a draft of a card may say to whoever it goes to. */
const sayableOf = (material: Material): string =>
  [heldBy(material), ...material.knowledge.map(({ text }) => text)].join(
    "\n\n"
  );

/** All that `card` is prepared from, or why it can't be now; `moved` also once its message is gone. */
const materialOf = async (
  run: Run,
  card: HomeCard
): Promise<Material | Unprepared> => {
  const { entry } = card;
  const { env, person, reach, routed, skillTools } = run;
  const spokes = routed.filter(({ card: { name } }) =>
    entry.consultSkills.includes(name)
  );
  const [message, latest, related, before, sent] = await Promise.all([
    messageOf(run, entry),
    latestFor(run, entry),
    mailsOf(
      run,
      entry.related
        .toSorted((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt))
        .slice(0, relatedMax)
        .map(({ cite, version }) => ({ ...cite, version })),
      relatedTextMax
    ),
    mailsOf(run, entry.earlier, earlierTextMax),
    mailsOf(run, entry.written),
  ]);
  if (message === null || latest === "moved") {
    return "moved";
  }
  if (latest === "unread" || latest === "unreachable") {
    return latest;
  }
  const people = [
    ...new Set(
      latest === null
        ? entry.people
        : [latest.from ?? "", ...latest.replyTo, ...latest.to, ...latest.cc]
    ),
  ].filter((address) => address !== "" && !reach.own.has(address));
  // Another participant can write at the same time. Only the cited message
  // ties the sender to the request we are drafting for.
  const words = searchedFor(message.address, entry.from);
  const [lookups, colleagues, knowledge] = await Promise.all([
    lookupsOf(env, person, words, spokes, skillTools),
    colleaguesAmong(env, [
      ...people,
      ...sent.flatMap((mail) => mail.people),
      ...related.flatMap(({ address }) => address ?? []),
    ]),
    knowledgeOf(run, entry, message.text),
  ]);
  if (knowledge === null) {
    return "unread";
  }
  const outsiders = people.filter((address) => !colleagues.has(address));
  // Nobody can say who has the mail: it counts as going outside.
  const known = latest !== null && !latest.unreadable && people.length > 0;
  const external = !known || outsiders.length > 0;
  const atCompany = companyAddresses(env, [person.email, ...reach.own]);
  const isOutsiders = ({ address, passedOn }: WrittenMail): boolean =>
    address !== null &&
    !passedOn &&
    !colleagues.has(address) &&
    !atCompany(address);
  return {
    card,
    latest,
    text: message.text,
    related: related.filter(
      (mail) =>
        known && (sawAll(mail, people, []) || (!external && isOutsiders(mail)))
    ),
    earlier: before
      .filter(
        (mail) =>
          known &&
          mail.thread === entry.thread &&
          sawAll(mail, people, latest.conversation)
      )
      .toSorted((a, b) => a.at - b.at),
    habits: habitsOf(run, sent, {
      sender: message.address,
      people,
      colleagues,
    }),
    knowledge,
    spokes,
    lookups,
    external,
  };
};

/** What the model answers, checked by `draftOf`. */
const answerSchema = z.record(z.string(), z.unknown());

/** Every name and value `input` holds, as text. */
const wordsIn = (input: unknown): string =>
  typeof input === "object" && input !== null
    ? Object.entries(input)
        .map(([name, value]) => `${name}\n\n${wordsIn(value)}`)
        .join("\n\n")
    : String(input);

/**
 * Whether a follow-up's `input` carries what isn't its to write, on a card
 * with someone outside the company: what was looked up in another app, or at
 * all when the tool reaches others. What an app itself said may go back to
 * it: a note names the record it is for.
 */
const followUpLeaks = (
  { tool, input }: HomeDraftOutput["followUpActions"][number],
  connectionId: ConnectionId,
  material: Material,
  { reach, skillTools }: Run
): boolean => {
  const { lookups, external } = material;
  const reachesOthers =
    reach.tools.find(
      (each) => each.connectionId === connectionId && each.action === tool
    )?.reachesOthers ?? true;
  const kept = lookups.filter(
    (lookup) =>
      reachesOthers ||
      skillTools.get(lookup.skill)?.get(lookup.tool)?.connectionId !==
        connectionId
  );
  return (
    external &&
    carries(wordsIn(input), sayableOf(material), JSON.stringify(kept))
  );
};

/** The follow-ups of a draft a card may offer, each with the connection it goes through. */
const followUpsOf = (
  draft: Pick<HomeDraftOutput, "followUpActions">,
  material: Material,
  run: Run
): HomeOfferedAction[] => {
  const { skillTools, usable } = run;
  return filterFollowUpActions(draft.followUpActions, {
    routedSkills: material.spokes,
    accepts: ({ skill, tool, input }) => {
      const schema = skillTools.get(skill)?.get(tool)?.input;
      return (
        schema !== undefined && inputCheckOf(schema).safeParse(input).success
      );
    },
  }).flatMap((action) => {
    const connectionId = skillTools
      .get(action.skill)
      ?.get(action.tool)?.connectionId;
    const app = usable.get(connectionId ?? "")?.name;
    if (connectionId === undefined || app === undefined) {
      return [];
    }
    if (followUpLeaks(action, connectionId, material, run)) {
      log.warn("home.follow_up_crossed", { tool: action.tool });
      return [];
    }
    return [
      {
        ...action,
        input: JSON.stringify(action.input),
        connectionId,
        app,
        done: false,
      },
    ];
  });
};

/**
 * Whether a draft may name `slot`: one of the free times it was given, or
 * a time its mail asks for that the person's calendars leave free. None
 * where no calendar was read for the card.
 */
const isOffered = (
  { start, end }: { start: string; end: string },
  said: string,
  { now, until, timeZone, taken, offered }: FreeTime
): boolean => {
  const span = { start: Date.parse(start), end: Date.parse(end) };
  if (
    taken === null ||
    span.start <= now.getTime() ||
    span.end > until.getTime() ||
    isTaken(span, taken)
  ) {
    return false;
  }
  if (
    offered.some(
      (free) =>
        Date.parse(free.start) === span.start &&
        Date.parse(free.end) === span.end
    )
  ) {
    return true;
  }
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(span.start)
  );
  const asked = new Set((said.match(/\d+/gu) ?? []).map(Number));
  return asked.has(hour) || asked.has(hour % 12 || 12);
};

/** A draft with nothing in it to send, ask or offer. */
const undrafted = {
  primaryDraft: null,
  declineDraft: null,
  recommendation: null,
  options: [],
  missingDetail: null,
  clarifyPrompt: null,
  proposedSlots: [],
  followUpActions: [],
} satisfies Partial<HomeDraftOutput>;

/**
 * The draft of `material` in `raw`, or null for one that isn't the
 * skill's, that carries what isn't for who gets it (`carries`), or that
 * names a time the person isn't known to be free (`isOffered`).
 */
const draftOf = (
  material: Material,
  free: FreeTime,
  raw: z.output<typeof answerSchema>
): HomeDraftOutput | null => {
  const parsed = homeDraftOutputSchema.safeParse({
    ...raw,
    // What the card needs is the triage's to say, never the draft's.
    cardType: material.card.entry.card,
  });
  if (!parsed.success) {
    log.warn("home.draft_refused", {
      fields: parsed.error.issues.map(({ path }) => path.join(".")).join(","),
    });
    return null;
  }
  const bodies = bodiesOf(parsed.data);
  const sendable = bodies.join("\n\n");
  const its = heldBy(material);
  if (
    material.external &&
    carries(sendable, sayableOf(material), JSON.stringify(material.lookups))
  ) {
    log.warn("home.draft_crossed", {});
    return null;
  }
  const question = bodies.find(asksForInstructions);
  if (question !== undefined) {
    const line = cutText(
      question.replaceAll(/\s+/gu, " ").trim(),
      homeSkillLimits.summary
    );
    const clarifyPrompt =
      homeDraftOutputSchema.shape.clarifyPrompt.safeParse(line).data ??
      parsed.data.clarifyPrompt;
    if (clarifyPrompt === null) {
      return null;
    }
    return {
      ...parsed.data,
      ...undrafted,
      confidence: "low",
      clarifyPrompt,
    };
  }
  if (
    parsed.data.proposedSlots.some(
      (slot) =>
        !material.card.entry.needsCalendar || !isOffered(slot, its, free)
    )
  ) {
    log.warn("home.draft_slot_refused", {});
    return null;
  }
  return parsed.data;
};

const pinsOf = ({ knowledge }: Material) => knowledge.map(({ pin }) => pin);

/** A draft, what it was written from, and the Soul that wrote it, if one did, with what it used of that. */
interface Written {
  material: Material;
  /** Null for one that doesn't hold up. The card has its title and summary already. */
  draft: Omit<HomeDraftOutput, "cardType" | "summary" | "title"> | null;
  soul?: Pick<SoulReply, "cited" | "restsOn"> & { writer: HomeWriter };
}

/** What the card of `written` is given; null without a draft. */
const preparedOf = async (
  { material, draft, soul }: Written,
  run: Run
): Promise<KeptPrepared | null> => {
  if (draft === null) {
    return null;
  }
  const { latest, knowledge } = material;
  const recipients: HomeRecipients | null =
    latest === null
      ? null
      : recipientsOf(latest, run.reach.own, {
          // A reminder goes to everyone who got the mail it is of.
          all: latest.own || draft.primaryDraft?.mode === "reply_all",
          introduced:
            !latest.own && (draft.primaryDraft?.moveIntroducerToBcc ?? false),
        });
  const prepared = {
    confidence: draft.confidence,
    whyContext: draft.whyContext,
    recommendation: draft.recommendation,
    reply: draft.primaryDraft?.body ?? null,
    decline: draft.declineDraft,
    options: draft.options,
    ask: draft.missingDetail ?? draft.clarifyPrompt,
    slots: draft.proposedSlots,
    recipients,
    sender: (latest?.own === true ? recipients?.to[0] : latest?.from) ?? null,
    sources: [
      ...new Set(
        (soul?.cited ?? knowledge).map(({ title = "", text }) =>
          cutText(title.trim() || text, homeBriefLimits.maxSourceTitle).trim()
        )
      ),
    ],
    ...(soul && { writer: soul.writer }),
    followUps: followUpsOf(draft, material, run),
  };
  return {
    ...prepared,
    revision: await revisionOf(latest, prepared),
    pins: pinsOf(material),
    ...soul?.restsOn,
  };
};

/**
 * When the calendars Home may use (`reach`) are taken in `window`, or null
 * when there are none. Throws when one can't be read.
 */
export const takenTimesOf = async (
  env: Env,
  person: Identity,
  reach: HomeReach,
  window: { from: Date; until: Date },
  timeZone: string
): Promise<TimeSpan[] | null> =>
  reach.suites.length === 0
    ? null
    : await busyTimesOf(env, person.userId, reach.suites, window, timeZone);

/**
 * The person's time from `now` on, when one of the cards needs it
 * (`wanted`): no time to offer when no calendar could be read, so a draft
 * asks for theirs.
 */
const freeTimeOf = async (
  { env, person, reach }: Run,
  now: Date,
  timeZone: string,
  wanted: boolean
): Promise<FreeTime> => {
  const until = new Date(now.getTime() + offerWindow.ahead);
  let taken: TimeSpan[] | null = null;
  try {
    taken = wanted
      ? await takenTimesOf(env, person, reach, { from: now, until }, timeZone)
      : null;
  } catch (error) {
    log.warn("home.calendar_unread", errorFields(error));
  }
  return {
    now,
    until,
    timeZone,
    taken,
    offered:
      taken === null
        ? []
        : readableSlots(freeSlotsOf(taken, now, timeZone), timeZone),
  };
};

/**
 * What a run made, by card key, null for one it stopped before as Home's
 * share of the day was spent; how many of its threads went on; the keys of
 * those whose mailbox is out of reach; and why the first that failed did.
 */
interface Drafted {
  made: Record<string, KeptPrepared | null>;
  moved: number;
  unreachable: ReadonlySet<string>;
  failure: unknown;
}

const mailboxOf = ({ entry }: HomeCard) => entry.cites[0]?.connectionId;

/**
 * The keys of those of `cards` whose mailbox is out of reach, as `read`
 * says in their order: one it failed once while it answered for another
 * card isn't, and may be read the next time.
 */
const unreachableAmong = (
  cards: readonly HomeCard[],
  read: readonly (Material | Unprepared)[]
): ReadonlySet<string> => {
  const answering = new Set(
    cards.filter((_, at) => read[at] !== "unreachable").map(mailboxOf)
  );
  return new Set(
    cards
      .filter((card) => !answering.has(mailboxOf(card)))
      .map(({ entry }) => entry.key)
  );
};

/** What the model answers for the card of `material`, in a call of its own. */
const answerFor = async (
  { env, person, skillTools, language }: Run,
  suite: HomeSkills & { draftSkill: HomeSkill },
  material: Material,
  { now, timeZone, offered }: FreeTime,
  ahead: boolean
): Promise<z.output<typeof answerSchema>> => {
  const { entry } = material.card;
  const { related, earlier, knowledge, spokes } = material;
  const pins = pinsOf(material);
  return await homeModelCall(
    env,
    person,
    { day: companyDayOf(now, timeZone), caller: ahead ? "ahead" : "asked" },
    {
      prompt: buildHomeDraftPrompt({
        draft: suite.draftSkill,
        mandatoryPolicies: suite.mandatoryPolicies,
        routedSkills: spokes,
        clock: { now: now.toISOString(), timeZone, language },
        you: { name: person.name },
        followUpTools: spokes.flatMap(({ card: { name }, home }) =>
          home.writeTools.flatMap((tool) => {
            const input = skillTools.get(name)?.get(tool)?.input;
            return input === undefined || input.length > toolSchemaMax
              ? []
              : [
                  {
                    skill: name,
                    tool,
                    input: z.json().parse(JSON.parse(input)),
                  },
                ];
          })
        ),
        isExternalRecipient: material.external,
        // A title or summary can outlive a related message it quotes.
        // Draft only from the messages verified for this call.
        card: { type: entry.card, declineSuitable: entry.declineSuitable },
        calendarFreeSlots: entry.needsCalendar ? offered : [],
        lookups: material.lookups,
        companyKnowledge: knowledge.map(toldOf),
        ownMails: material.habits,
        data: {
          ...(entry.followUpOn === undefined
            ? { from: entry.from }
            : { yours: true, to: entry.from }),
          subject: entry.subject,
          sentAt: entry.latestAt,
          text: material.text,
          earlier: earlier.map(({ yours, from, at, text }) => ({
            yours,
            from,
            sentAt: new Date(at).toISOString(),
            text,
          })),
          relatedThreads: related.map(({ from, subject, at, text }) => ({
            from,
            subject,
            sentAt: new Date(at).toISOString(),
            text,
          })),
        },
      }),
      purpose: "home.draft",
      schema: answerSchema,
      provenance: [
        ...entry.cites.slice(0, 1).map(({ key }) => key),
        ...[...related, ...earlier].map(({ key }) => key),
        ...pins.map(companyEvidenceRead),
      ],
      reauthorize: requirePins(env, person.userId, pins),
      maxTokens: draftAnswerMax,
      timeoutMs: draftTimeoutMs,
    }
  );
};

/**
 * The one address `latest` is with besides the person's own: whom it is
 * from, to and answered at alike, as a reply may go to any of them. Null
 * where it names another too, or one that can't be read.
 */
const aloneWith = (
  { from, replyTo, to, cc, unreadable }: LatestMessage,
  own: ReadonlySet<string>
): string | null => {
  const [only = null, ...others] = new Set(
    [from, ...replyTo, ...to, ...cc].filter(
      (address) => address !== null && !own.has(address)
    )
  );
  return unreadable || others.length > 0 ? null : only;
};

/**
 * The reply one of the person's own Souls writes to the card of `material`,
 * or null where none is for it: it answers what one person outside asks.
 * A decision, a time, a reminder and a colleague's mail stay Home's.
 * `waits` where it only writes once the person asks (`soulReplyTo`).
 */
const soulsDraftOf = async (
  { env, person, reach, souls }: Run,
  material: Material,
  { now, timeZone }: FreeTime,
  ahead: boolean
): Promise<Written | "waits" | null> => {
  const { latest, external, text, related, earlier } = material;
  const { entry } = material.card;
  // The one the triage named first for it.
  const [spoke] = entry.consultSkills.flatMap((name) =>
    souls.filter(({ card }) => card.name === name)
  );
  const to = latest === null ? null : aloneWith(latest, reach.own);
  if (
    spoke?.soul === undefined ||
    to === null ||
    !external ||
    entry.card !== "needs_reply" ||
    entry.needsCalendar ||
    entry.followUpOn !== undefined
  ) {
    return null;
  }
  const before = [...earlier, ...related].toSorted((a, b) => b.at - a.at);
  const reply = await soulReplyTo(
    env,
    person,
    { teammateId: spoke.soul.teammateId, generation: spoke.card.version },
    {
      to,
      subject: entry.subject ?? "",
      // What was said before stands below it, the latest first, as in any mail.
      task: [
        text,
        ...before.map(
          (mail) =>
            `${new Date(mail.at).toISOString()}, ${mail.yours ? person.name : (mail.from ?? "")}:\n${mail.text}`
        ),
      ].join("\n\n"),
      provenance: [...entry.cites.slice(0, 1), ...before].map(({ key }) => key),
    },
    { day: companyDayOf(now, timeZone), ahead }
  );
  if (reply === null || reply === "waits") {
    return reply;
  }
  const { notes, reasons, cited, restsOn } = reply;
  // It signs nothing: who sends it does, as Home's own draft.
  const body = `${reply.body}\n\n${person.name.split(" ")[0]}`;
  if (body.length > homeBriefLimits.maxReplyLength) {
    return null;
  }
  const sure =
    reply.missing === null && notes.length === 0 && reasons.length === 0;
  return {
    soul: {
      writer: { ...spoke.soul, notes, reasons },
      cited,
      restsOn,
    },
    material: { ...material, knowledge: reply.evidence, spokes: [] },
    draft: {
      ...undrafted,
      confidence: sure ? "high" : "medium",
      whyContext: null,
      primaryDraft: {
        mode: "reply",
        body,
        moveIntroducerToBcc: false,
      },
      missingDetail:
        reply.missing === null
          ? null
          : cutText(reply.missing, homeSkillLimits.summary),
    },
  };
};

/** Prepares `cards`, at most three (`maxPrepared`), side by side. */
const draftCards = async (
  env: Env,
  person: Identity,
  cards: readonly HomeCard[],
  connections: HomeConnections,
  { now, ahead }: { now: Date; ahead: boolean }
): Promise<Drafted> => {
  const [reach, reader, { timeZone }, language] = await Promise.all([
    homeReachOf(env, person, connections),
    ownSyncedReaderAs(env, person.userId),
    daysAround(env, now),
    workspace(env, personalWorkspaceId(person.userId)).homeLanguage(
      person.userId
    ),
  ]);
  const held = async () => await Promise.resolve(reach.held);
  const suite = await resolveHomeSkillsForPerson(env, reach.authority, held);
  const { draftSkill } = suite;
  if (draftSkill === null) {
    throw new Error("Home has no skill to draft with");
  }
  // Each card consults at most three, so a run reads at most nine.
  const consulted = [
    ...new Set(
      cards.flatMap(({ entry }) => routedSpokesOf(suite, entry.consultSkills))
    ),
  ];
  const souls = consulted.filter(({ soul }) => soul !== undefined);
  const routed = await readRoutedSpokes(
    env,
    reach.authority,
    held,
    consulted.filter(({ soul }) => soul === undefined)
  );
  const skillTools = await skillToolsOf(env, reach, routed);
  const { usable } = connections;
  const run: Run = {
    env,
    person,
    usable,
    reach,
    reader,
    routed,
    souls,
    skillTools,
    language,
  };
  const [free, all] = await Promise.all([
    freeTimeOf(
      run,
      now,
      timeZone,
      cards.some(({ entry }) => entry.needsCalendar)
    ),
    Promise.all(cards.map(async (card) => await materialOf(run, card))),
  ]);
  const materials = all.filter((material) => typeof material !== "string");
  const moved = all.filter((material) => material === "moved").length;
  const unreachable = unreachableAmong(cards, all);
  const answers = await Promise.allSettled(
    materials.map(
      async (material): Promise<Written | "waits"> =>
        (await soulsDraftOf(run, material, free, ahead)) ?? {
          material,
          draft: draftOf(
            material,
            free,
            await answerFor(
              run,
              { ...suite, draftSkill },
              material,
              free,
              ahead
            )
          ),
        }
    )
  );
  const made: Drafted["made"] = {};
  let failure: unknown;
  for (const [at, material] of materials.entries()) {
    const answer = answers[at];
    const { key } = material.card.entry;
    if (answer?.status === "fulfilled") {
      // One that waits is as good as not tried: its card offers to prepare it, and the others go on.
      const prepared =
        answer.value === "waits"
          ? null
          : // oxlint-disable-next-line no-await-in-loop -- hashes alone, three at most
            await preparedOf(answer.value, run);
      if (prepared !== null) {
        made[key] = prepared;
      }
    } else if (answer?.reason instanceof HomeSpentError) {
      made[key] = null;
    } else {
      failure ??= answer?.reason;
    }
  }
  return { made, moved, unreachable, failure };
};

/**
 * Where each of `cards` stands: one neither prepared nor on its way is
 * `otherwise`, or `unavailable` when its key is among `unreachable`.
 */
const standingOf = (
  cards: readonly HomeCard[],
  enabled: ReadonlySet<string>,
  otherwise: "retryable" | "paused",
  unreachable: ReadonlySet<string> = new Set()
): PreparedCards => ({
  cards: Object.fromEntries(
    cards.map(
      ({ itemId, entry, prepared, claimed }): [string, PreparedCard] => {
        if (prepared !== null) {
          return [
            itemId,
            { status: "ready", prepared: shownPrepared(prepared, enabled) },
          ];
        }
        if (claimed) {
          return [itemId, { status: "preparing" }];
        }
        return [
          itemId,
          { status: unreachable.has(entry.key) ? "unavailable" : otherwise },
        ];
      }
    )
  ),
});

/**
 * Prepares the cards `itemIds` of `person`'s brief that aren't yet, each in
 * a model call of its own, and says where each stands now. `ahead`: nobody asked for
 * them, so it stops, saying so (`paused`), once Home spent its share of the
 * day (home-spend.ts). With every card prepared, or on its way in another
 * run, it only says so. A card of an app Home no longer uses is left out,
 * and nothing of it is read. Throws `home.app_off`, `home.thread_moved` or
 * `home.prepare_failed` when the person asked for one and it can't be.
 */
export const prepareCards = async (
  env: Env,
  person: Identity,
  { itemIds, ahead }: { itemIds: readonly string[]; ahead: boolean },
  now: Date = new Date()
): Promise<PreparedCards> => {
  const { userId } = person;
  const own = workspace(env, personalWorkspaceId(userId));
  const [kept, connections] = await Promise.all([
    own.homeCards(userId, [...itemIds]),
    homeConnectionsOf(env, person),
  ]);
  const listed = await withStandingDrafts(env, userId, kept);
  const enabled: ReadonlySet<string> = connections.enabled;
  const cards = listed.filter(({ entry }) =>
    enabled.has(entry.cites[0]?.connectionId ?? "")
  );
  if (!ahead && cards.length === 0 && listed.length > 0) {
    throw homePreferencesErrors.create("home.app_off");
  }
  const open = cards.filter(
    ({ prepared, claimed }) => prepared === null && !claimed
  );
  if (open.length === 0) {
    return standingOf(cards, enabled, "retryable");
  }
  if (ahead) {
    const { timeZone } = await daysAround(env, now);
    const spent = await own.homeSpendOn(userId, companyDayOf(now, timeZone));
    if (spent >= homeSpendLimits.ahead) {
      return standingOf(cards, enabled, "paused");
    }
  }
  const claim = crypto.randomUUID();
  const claimed = new Set(
    await own.claimHomeCards(
      userId,
      claim,
      open.map(({ entry: { key }, state }) => ({ key, state }))
    )
  );
  const mine = open.filter(({ entry: { key } }) => claimed.has(key));
  let drafted: Drafted = {
    made: {},
    moved: 0,
    unreachable: new Set(),
    failure: undefined,
  };
  if (mine.length > 0) {
    try {
      drafted = await draftCards(env, person, mine, connections, {
        now,
        ahead,
      });
    } catch (error) {
      drafted.failure = error;
    }
    const { made, moved, failure } = drafted;
    // Keeps what was made, and lets go of the rest of the claim either way.
    await own.keepHomeCards(userId, claim, made, ahead ? now : undefined);
    const nothing = Object.values(made).every((each) => each === null);
    if (nothing && isExpectedError(failure)) {
      throw failure;
    }
    if (failure !== undefined) {
      log.error("home.prepare_failed", errorFields(failure));
    }
    if (nothing && !ahead && moved > 0) {
      throw homePreferencesErrors.create("home.thread_moved");
    }
  }
  const done = await withStandingDrafts(
    env,
    userId,
    await own.homeCards(
      userId,
      cards.map(({ itemId }) => itemId)
    )
  );
  // Also when none could be claimed: the Brain can't tell now whether what
  // was prepared before still stands.
  if (!ahead && done.every((card) => card.prepared === null && !card.claimed)) {
    throw homePreferencesErrors.create("home.prepare_failed");
  }
  return standingOf(
    done,
    enabled,
    Object.values(drafted.made).includes(null) ? "paused" : "retryable",
    drafted.unreachable
  );
};
