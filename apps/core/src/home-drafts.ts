import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { homePreferencesErrors } from "@grasp-os/shared/home-preferences";
import type {
  HomeOfferedAction,
  HomePrepared,
  HomeRecipients,
  NamedMail,
  PreparedCard,
  PreparedCards,
  RelatedThread,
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
import type { Identity } from "@grasp-os/shared/rpc";
import { z } from "zod";

import { ownSyncedReaderAs } from "./brain/index.ts";
import type { OwnSyncedReader } from "./brain/index.ts";
import { readCompanyEvidence } from "./company-evidence.ts";
import type { Evidence } from "./company-evidence.ts";
import { workspace } from "./durable-objects.ts";
import { companyEvidenceRead } from "./history-access.ts";
import type { HomeCard, KeptPrepared } from "./home-brief-cache.ts";
import {
  colleaguesAmong,
  companyDayOf,
  cutText,
  daysAround,
  messageAsWeighed,
  writtenMailOf,
} from "./home-brief.ts";
import type { WrittenMail } from "./home-brief.ts";
import {
  busyTimesOf,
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
import {
  homeConnectionsOf,
  shownEntry,
  shownPrepared,
} from "./home-choices.ts";
import type { HomeConnections } from "./home-choices.ts";
import { checkPins, withStandingDrafts } from "./home-knowledge.ts";
import {
  asksForInstructions,
  draftTextMax,
  earlierTextMax,
  hasMailHistory,
  relatedTextMax,
  styleOf,
  withoutFormulas,
} from "./home-mail-text.ts";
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
import type { HomeDraftItem, HomeSkill, SpokeRead } from "./home-skills.ts";
import {
  HomeSpentError,
  homeModelCall,
  homeSpendLimits,
} from "./home-spend.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";

// What a mail card of a person's Home brief is prepared with: the reply in
// their words, the options of a decision, why it matters, the follow-ups a
// connected app offers and who it would all go to. Up to three cards in
// one call of the organization's model for small tasks, by `home-draft`
// and the skills each was routed to (home-skills.ts).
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
// - Cards answered together are about people who may not know of each
//   other. Each card's material stands apart in the prompt, and a draft
//   that carries a phrase, an address or a figure that only another card's
//   material holds is thrown away (`carries`): that card is prepared on
//   its own when it is opened. The same check drops a draft for someone
//   outside the company with a figure or phrase only a lookup found.
//   Neither proves a draft clean: the person reads it before it goes.
// - A card answers more than one mail: what the others say goes in too,
//   cut short. What someone who isn't on the card wrote there is kept out
//   of a draft for someone outside the company, as a lookup is.
// - The conversation so far holds what someone added later never saw: for
//   someone outside the company, an earlier message goes in only when they,
//   or someone else of their company, were on it (`sawAll`). One left out
//   is never near the model.
// - What the company knows is read as everyone in it may, and only for a
//   card whose mail asks for it. The skill keeps how the company talks of
//   itself or of others out of what goes outside; no check can tell that,
//   so the person's own look is what stands behind it. What was found is
//   checked again before each request, once the model answered, and
//   whenever the draft is shown, rewritten or sent (home-knowledge.ts).
// - The person's own mails show only how they write: names, figures,
//   addresses and links are left out before the model reads them
//   (`styleOf`), and a draft with a phrase of one is thrown away, whoever
//   it is for. A phrase they always use would throw it away each time, so a
//   card that failed once is prepared without them.
// - A time nobody is free at: a draft may name only times the person's own
//   calendars left free as it was made (`isOffered`).
// - Two runs at once: a claim on each card (workspace.ts
//   `claimHomeCards`). One that dies leaves a claim that lapses.
// - A card that can't be prepared, time after time: each run that fails
//   says when (`failed_at`), and the next by itself takes the others first
//   (home-auto-refresh.ts).
// - A mailbox that can't be read for a moment: the card isn't prepared, and
//   is tried again. Nothing is kept that says less than it should. While
//   the mailbox itself is out of reach, its cards say so (`unavailable`),
//   so nobody asks for each of the rest only to hear the same.

/** The longest one call may take: well inside a claim (`homeCardClaimMs`). */
const draftTimeoutMs = 75_000;

/**
 * Most tokens the drafts of one call answer, what it thinks first among
 * them: a little for itself and some for each card.
 */
const draftAnswer = { base: 1000, card: 800 };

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

/** What each tool named takes, and the connection it is called through. */
type ToolInputs = ReadonlyMap<
  string,
  { connectionId: ConnectionId; input: string }
>;

/** The input schemas of `tools`, by tool, as their connections describe them. */
const inputsOf = async (
  env: Env,
  tools: readonly { connectionId: ConnectionId; action: string }[]
): Promise<ToolInputs> => {
  const byConnection = Map.groupBy(tools, ({ connectionId }) => connectionId);
  const read = await Promise.all(
    [...byConnection].map(async ([connectionId, each]) => {
      try {
        const described = await env.CONNECT.connectionTools({
          connectionId,
          actions: each.map(({ action }) => action),
        });
        return described.map(
          ({ name, input }) => [name, { connectionId, input }] as const
        );
      } catch (error) {
        // Its tools can't be read now: the cards are prepared without them.
        log.warn("home.tools_unread", errorFields(error));
        return [];
      }
    })
  );
  // Two connections with one tool: the first, as the reach lists them.
  return new Map(read.flat().toReversed());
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
  inputs: ToolInputs
): Promise<Lookup[]> => {
  const reads = spokes.flatMap((spoke): SpokeRead<unknown>[] => {
    for (const tool of spoke.home.readTools) {
      const described = inputs.get(tool);
      if (described === undefined) {
        continue;
      }
      const asked = words
        .map((each) => lookupInputOf(described.input, each))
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
const tellsOf = (text: string): Set<string> => {
  const plain = text.toLowerCase();
  const words = plain.match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set([
    ...plain
      .split(/[\s<>()[\]",;:]+/u)
      .filter((word) => /^[^@]+@[^@]+\.[^@]+$/u.test(word)),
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
  related: {
    key: string;
    from: string | null;
    subject: string | null;
    sentAt: string;
    text: string;
    /** Whether who wrote it is on the card too. */
    onCard: boolean;
  }[];
  /** What was said in its thread before, the oldest first. */
  earlier: (NamedMail & WrittenMail)[];
  /** Mails the person sent, for how they write: as the model reads each, and its own words. */
  written: { key: string; style: string; words: string }[];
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
  inputs: ToolInputs;
}

/** The message as it was weighed, limited to the draft's share. */
const messageOf = async (
  { reader }: Run,
  entry: ReplyBriefEntry | RelatedThread
): Promise<{ text: string; address: string | null } | null> => {
  const related = "cite" in entry;
  const key = related ? entry.cite.key : entry.cites[0]?.key;
  if (key === undefined) {
    return null;
  }
  const read = await reader.version({
    // A card cites only what a sync kept (home-brief.ts `citeKeyOf`).
    source: { producer: "sync", id: key.slice("sync:".length) },
    version: entry.version,
  });
  const most = related ? relatedTextMax : draftTextMax;
  const message = read === null ? null : await messageAsWeighed(entry, read);
  return message === null
    ? null
    : {
        address: message.address,
        text: message.text.slice(0, most).toWellFormed(),
      };
};

/**
 * The latest of the other mails `entry` answers, the latest first, as its
 * draft reads them: none of a mailbox that is off for Home.
 */
const relatedOf = async (
  run: Run,
  entry: ReplyBriefEntry
): Promise<Material["related"]> => {
  const { related, people } = shownEntry(entry, run.reach.connections);
  const messages = await Promise.all(
    related
      .toSorted((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt))
      .slice(0, relatedMax)
      .map(async (item) => {
        const message = await messageOf(run, item);
        if (message === null) {
          return null;
        }
        return {
          key: item.cite.key,
          from: item.from,
          subject: item.subject,
          sentAt: item.sentAt,
          text: message.text,
          onCard: item.address !== null && people.includes(item.address),
        };
      })
  );
  // Only the primary message is required. Leave changed or erased
  // context out of both the model input and its source list.
  return messages.filter((message) => message !== null);
};

/** Those of `named` that Home may still read. */
const mailsOf = async (
  { reach, reader }: Run,
  named: readonly NamedMail[]
): Promise<(NamedMail & WrittenMail)[]> => {
  const read = await Promise.all(
    named
      .filter(({ connectionId }) => reach.connections.has(connectionId))
      .map(async (each) => {
        const mail = await writtenMailOf(reader, each);
        return mail === null ? [] : [{ ...each, ...mail }];
      })
  );
  return read.flat();
};

/** The person's own mails `entry` names, for how they write to someone like the sender. */
const writtenOf = async (
  run: Run,
  entry: ReplyBriefEntry,
  known: string
): Promise<Material["written"]> => {
  const mails = await mailsOf(run, entry.written);
  return mails.flatMap(({ key, yours, people, text }) =>
    // One that passes a mail on says how someone else writes.
    yours && !hasMailHistory(text)
      ? [
          {
            key,
            style: styleOf(
              text,
              people.filter((address) => !run.reach.own.has(address)),
              known
            ),
            words: text,
          },
        ]
      : []
  );
};

/** Who an address is of: its company, or itself at a host anyone can have one at. */
const partyOf = (address: string): string => {
  const domain = address.slice(address.lastIndexOf("@") + 1);
  return publicMailHosts.has(nameOfDomain(domain)?.toLowerCase() ?? "")
    ? address
    : domain;
};

/**
 * Whether all of `outsiders` could read `mail`: each, or someone else of
 * their company, was on it, as the mailbox has it now or, for one it
 * doesn't tell of, as it was synced. Never with nobody known to be outside.
 */
const sawAll = (
  { at, people }: WrittenMail,
  outsiders: readonly string[],
  latest: LatestMessage | null
): boolean => {
  const listed = (latest?.conversation ?? []).filter(
    (message) => message.at === at
  );
  const seen = listed.length === 0 ? [people] : listed.map((one) => one.people);
  return (
    outsiders.length > 0 &&
    seen.every((each) => {
      const parties = new Set(each.map(partyOf));
      return outsiders.every((address) => parties.has(partyOf(address)));
    })
  );
};

/** What the company knows of what `text` asks, or null when it can't be read now. */
const knowledgeOf = async (
  { env, person }: Run,
  { needsBrain, subject }: ReplyBriefEntry,
  text: string
): Promise<Evidence[] | null> => {
  if (!needsBrain) {
    return [];
  }
  try {
    return await readCompanyEvidence(
      env,
      person.userId,
      [subject ?? "", text].filter(Boolean).join("\n\n")
    );
  } catch (error) {
    log.warn("home.knowledge_unread", errorFields(error));
    return null;
  }
};

/** Why a card can't be prepared from its thread now (`latestFor`). */
type Unprepared = "moved" | "unread" | "unreachable";

/**
 * The latest message of a card's thread as its mailbox has it: `moved` when
 * that isn't the one the card weighed, or is the person's own; `unread`
 * when it couldn't be read now, `unreachable` when its whole mailbox
 * couldn't; null for a thread no reply can go in from here.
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
    // The sync and this read take the time from the same field.
    return latest.own ||
      latest.at !== Date.parse(entry.latestAt) ||
      (latest.from !== null &&
        entry.people.length > 0 &&
        !entry.people.includes(latest.from))
      ? "moved"
      : latest;
  } catch (error) {
    log.warn("home.thread_unread", errorFields(error));
    return isThreadsOwn(error) ? "unread" : "unreachable";
  }
};

/** What the mails `related` say, as text. */
const saidIn = (related: Material["related"]): string =>
  related
    .map(({ from, subject, text }) =>
      [from ?? "", subject ?? "", text].join("\n\n")
    )
    .join("\n\n");

/** A card's own mail, as the checks on its draft compare it: what the people on it wrote and were told. */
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
    saidIn(related.filter(({ onCard }) => onCard)),
    ...earlier.flatMap(({ from, text: said }) => [from ?? "", said]),
  ].join("\n\n");

/** What the company knows for a card, as text. */
const knownOf = ({ knowledge }: Material): string =>
  knowledge.flatMap(({ title, text }) => [title ?? "", text]).join("\n\n");

/** All a draft of a card may say to whoever it goes to. */
const sayableOf = (material: Material): string =>
  `${heldBy(material)}\n\n${knownOf(material)}`;

/** All that `card` is prepared from, or why it can't be now; `moved` also once its message is gone. */
const materialOf = async (
  run: Run,
  card: HomeCard
): Promise<Material | Unprepared> => {
  const { entry } = card;
  const { env, person, reach, routed, inputs } = run;
  const spokes = routed.filter(({ card: { name } }) =>
    entry.consultSkills.includes(name)
  );
  const [message, latest, related, before] = await Promise.all([
    messageOf(run, entry),
    latestFor(run, entry),
    relatedOf(run, entry),
    mailsOf(run, entry.earlier),
  ]);
  if (message === null || latest === "moved") {
    return "moved";
  }
  if (latest === "unread" || latest === "unreachable") {
    return latest;
  }
  const people = [
    ...new Set([
      ...entry.people,
      ...(latest === null
        ? []
        : [latest.from ?? "", ...latest.replyTo, ...latest.to, ...latest.cc]),
    ]),
  ].filter((address) => address !== "" && !reach.own.has(address));
  // Another participant can write at the same time. Only the cited message
  // ties the sender to the request we are drafting for.
  const words = searchedFor(message.address, entry.from);
  const [lookups, colleagues, knowledge] = await Promise.all([
    lookupsOf(env, person, words, spokes, inputs),
    colleaguesAmong(env, people),
    knowledgeOf(run, entry, message.text),
  ]);
  if (knowledge === null) {
    return "unread";
  }
  const outsiders = people.filter((address) => !colleagues.has(address));
  const external = people.length === 0 || outsiders.length > 0;
  const material = {
    card,
    latest,
    text: message.text,
    related,
    earlier: before
      .filter(
        (mail) =>
          mail.thread === entry.thread &&
          (!external || sawAll(mail, outsiders, latest))
      )
      .map((mail) => ({
        ...mail,
        text: mail.text.slice(0, earlierTextMax).toWellFormed(),
      }))
      .toSorted((a, b) => a.at - b.at),
    written: [],
    knowledge,
    spokes,
    lookups,
    external,
  };
  return {
    ...material,
    written:
      card.failedAt === null
        ? await writtenOf(run, entry, `${heldBy(material)}\n\n${person.name}`)
        : [],
  };
};

/** What the model answers: each draft checked on its own, so one bad one drops no other. */
const answerSchema = z.object({
  drafts: z.array(
    z.object({
      cardId: z.string(),
      draft: z.record(z.string(), z.unknown()),
    })
  ),
});

/** What a card's material holds that people outside the company may not have: what others wrote, and `lookups`. */
const innerOf = ({ related }: Material, lookups: readonly Lookup[]): string =>
  `${saidIn(related.filter(({ onCard }) => !onCard))}\n\n${JSON.stringify(lookups)}`;

/** What the mails that show a card how the person writes say beyond a greeting and a sign-off. */
const writtenIn = ({ written }: Material): string[] =>
  written.flatMap(({ style, words }) => [style, words].map(withoutFormulas));

/**
 * What no draft of `material` may carry: what the person's own mails say,
 * and what each other card of the run holds, what was looked up for it too.
 */
const othersOf = (
  material: Material,
  materials: readonly Material[]
): string[] => [
  ...writtenIn(material),
  ...materials.flatMap((other) =>
    other === material
      ? []
      : [
          `${sayableOf(other)}\n\n${innerOf(other, other.lookups)}`,
          ...writtenIn(other),
        ]
  ),
];

/** Every name and value `input` holds, as text. */
const wordsIn = (input: unknown): string =>
  typeof input === "object" && input !== null
    ? Object.entries(input)
        .map(([name, value]) => `${name}\n\n${wordsIn(value)}`)
        .join("\n\n")
    : String(input);

/**
 * Whether a follow-up's `input` carries what isn't its to write: anything
 * of another card or of the mails that only show how the person writes;
 * and, on a card with someone outside the company, what was looked up in
 * another app, or at all when the tool reaches others. What an app itself
 * said may go back to it: a note names the record it is for.
 */
const followUpLeaks = (
  { tool, input }: HomeDraftOutput["followUpActions"][number],
  connectionId: ConnectionId,
  {
    material,
    others,
    run: { reach, inputs },
  }: {
    material: Material;
    others: readonly string[];
    run: Run;
  }
): boolean => {
  const words = wordsIn(input);
  const its = sayableOf(material);
  const { lookups, external } = material;
  const own = `${its}\n\n${innerOf(material, lookups)}`;
  if (others.some((theirs) => carries(words, own, theirs))) {
    return true;
  }
  const reachesOthers =
    reach.tools.find(
      (each) => each.connectionId === connectionId && each.action === tool
    )?.reachesOthers ?? true;
  const kept = lookups.filter(
    (lookup) =>
      reachesOthers || inputs.get(lookup.tool)?.connectionId !== connectionId
  );
  return external && carries(words, its, innerOf(material, kept));
};

/** The follow-ups of a draft a card may offer, each with the connection it goes through. */
const followUpsOf = (
  draft: HomeDraftOutput,
  material: Material,
  others: readonly string[],
  run: Run
): HomeOfferedAction[] => {
  const { inputs, usable } = run;
  return filterFollowUpActions(draft.followUpActions, {
    routedSkills: material.spokes,
    accepts: (tool, input) => {
      const schema = inputs.get(tool)?.input;
      return (
        schema !== undefined && inputCheckOf(schema).safeParse(input).success
      );
    },
  }).flatMap((action) => {
    const connectionId = inputs.get(action.tool)?.connectionId;
    const app = usable.get(connectionId ?? "")?.name;
    if (connectionId === undefined || app === undefined) {
      return [];
    }
    if (followUpLeaks(action, connectionId, { material, others, run })) {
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

/**
 * The draft of `material` in `raw`, or null for one that isn't the
 * skill's, that carries what isn't its card's to say (`carries`), or that
 * names a time the person isn't known to be free (`isOffered`).
 */
const draftOf = (
  material: Material,
  others: readonly string[],
  free: FreeTime,
  raw: Record<string, unknown> | undefined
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
  const sayable = sayableOf(material);
  if (
    others.some((theirs) => carries(sendable, sayable, theirs)) ||
    (material.external &&
      carries(sendable, sayable, innerOf(material, material.lookups)))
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
      confidence: "low",
      primaryDraft: null,
      declineDraft: null,
      options: [],
      recommendation: null,
      missingDetail: null,
      clarifyPrompt,
      proposedSlots: [],
      followUpActions: [],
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

/** What `drafts` give each of `materials`, by card key: none for one whose draft doesn't hold up. */
const preparedOf = async (
  materials: readonly Material[],
  { drafts }: z.output<typeof answerSchema>,
  free: FreeTime,
  run: Run
): Promise<Record<string, KeptPrepared>> => {
  const pins = materials.map(({ knowledge }) =>
    knowledge.map(({ pin }) => pin)
  );
  const states = await checkPins(run.env, run.person.userId, pins);
  const made = await Promise.all(
    materials.map(async (material, at) => {
      if (states[at] !== "current") {
        return [];
      }
      const others = othersOf(material, materials);
      const draft = draftOf(
        material,
        others,
        free,
        drafts.find(({ cardId }) => cardId === `c${at + 1}`)?.draft
      );
      if (draft === null) {
        return [];
      }
      const recipients: HomeRecipients | null =
        material.latest === null
          ? null
          : recipientsOf(material.latest, run.reach.own, {
              all: draft.primaryDraft?.mode === "reply_all",
              introduced: draft.primaryDraft?.moveIntroducerToBcc ?? false,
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
        sender: material.latest?.from ?? null,
        followUps: followUpsOf(draft, material, others, run),
      };
      return [
        [
          material.card.entry.key,
          {
            ...prepared,
            revision: await revisionOf(material.latest, prepared),
            pins: pins[at] ?? [],
          },
        ] as const,
      ];
    })
  );
  return Object.fromEntries(made.flat());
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

/** What a run made, by card key; how many of its threads went on; and the keys of those whose mailbox is out of reach. */
interface Drafted {
  made: Record<string, KeptPrepared>;
  moved: number;
  unreachable: ReadonlySet<string>;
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

const draftCards = async (
  env: Env,
  person: Identity,
  cards: readonly HomeCard[],
  connections: HomeConnections,
  { now, ahead }: { now: Date; ahead: boolean }
): Promise<Drafted> => {
  const [reach, reader, { timeZone }] = await Promise.all([
    homeReachOf(env, person, connections),
    ownSyncedReaderAs(env, person.userId),
    daysAround(env, now),
  ]);
  const held = async () => await Promise.resolve(reach.held);
  const suite = await resolveHomeSkillsForPerson(env, reach.authority, held);
  if (suite.draftSkill === null) {
    throw new Error("Home has no skill to draft with");
  }
  // Each card consults at most three, so a run reads at most nine.
  const consulted = [
    ...new Set(
      cards.flatMap(({ entry }) => routedSpokesOf(suite, entry.consultSkills))
    ),
  ];
  const routed = await readRoutedSpokes(env, reach.authority, held, consulted);
  const named = new Set(
    routed.flatMap(({ home }) => [...home.readTools, ...home.writeTools])
  );
  const inputs = await inputsOf(
    env,
    reach.tools.filter(({ action }) => named.has(action))
  );
  const { usable } = connections;
  const run: Run = { env, person, usable, reach, reader, routed, inputs };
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
  if (materials.length === 0) {
    return { made: {}, moved, unreachable };
  }
  const writeTools = new Set(routed.flatMap(({ home }) => home.writeTools));
  const prompt = buildHomeDraftPrompt({
    draft: suite.draftSkill,
    mandatoryPolicies: suite.mandatoryPolicies,
    routedSkills: routed,
    clock: { now: now.toISOString(), timeZone },
    you: { name: person.name },
    followUpTools: [...inputs].flatMap(([tool, { input }]) =>
      writeTools.has(tool) && input.length <= toolSchemaMax
        ? [{ tool, input: z.json().parse(JSON.parse(input)) }]
        : []
    ),
    items: materials.map(
      (
        {
          card: { entry },
          text,
          related,
          earlier,
          written,
          knowledge,
          spokes,
          lookups,
          external,
        },
        at
      ) =>
        ({
          cardId: `c${at + 1}`,
          isExternalRecipient: external,
          routedSkills: spokes.map(({ card: { name } }) => name),
          // A title or summary can outlive a related message it quotes.
          // Draft only from the messages verified for this call.
          card: {
            type: entry.card,
            declineSuitable: entry.declineSuitable,
          },
          calendarFreeSlots: entry.needsCalendar ? free.offered : [],
          lookups,
          companyKnowledge: knowledge.map(({ title, text: known, pin }) => ({
            title,
            text: known,
            contested: pin.contested,
          })),
          ownMails: written.map(({ style }) => style),
          data: {
            from: entry.from,
            subject: entry.subject,
            sentAt: entry.latestAt,
            text,
            earlier: earlier.map(({ yours, from, at: sent, text: said }) => ({
              yours,
              from,
              sentAt: new Date(sent).toISOString(),
              text: said,
            })),
            relatedThreads: related.map(
              ({ from, subject, sentAt, text: said }) => ({
                from,
                subject,
                sentAt,
                text: said,
              })
            ),
          },
        }) satisfies HomeDraftItem
    ),
  });
  const answer = await homeModelCall(
    env,
    person,
    { day: companyDayOf(now, timeZone), caller: ahead ? "ahead" : "asked" },
    {
      prompt,
      purpose: "home.draft",
      schema: answerSchema,
      provenance: materials.flatMap(
        ({ card: { entry }, related, earlier, written, knowledge }) => [
          ...entry.cites.slice(0, 1).map(({ key }) => key),
          ...[...related, ...earlier, ...written].map(({ key }) => key),
          ...knowledge.map(({ pin }) => companyEvidenceRead(pin)),
        ]
      ),
      reauthorize: async () => {
        const states = await checkPins(
          env,
          person.userId,
          materials.map(({ knowledge }) => knowledge.map(({ pin }) => pin))
        );
        if (states.some((state) => state !== "current")) {
          throw new Error("What the company knows changed under a draft");
        }
      },
      maxTokens: draftAnswer.base + draftAnswer.card * materials.length,
      timeoutMs: draftTimeoutMs,
    }
  );
  return {
    made: await preparedOf(materials, answer, free, run),
    moved,
    unreachable,
  };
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
 * Prepares the cards `itemIds` of `person`'s brief that aren't yet, in one
 * model call, and says where each stands now. `ahead`: nobody asked for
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
  let made: Record<string, KeptPrepared> = {};
  let moved = 0;
  let unreachable: ReadonlySet<string> = new Set();
  let spent = false;
  if (mine.length > 0) {
    try {
      ({ made, moved, unreachable } = await draftCards(
        env,
        person,
        mine,
        connections,
        { now, ahead }
      ));
    } catch (error) {
      if (error instanceof HomeSpentError) {
        spent = true;
      } else if (isExpectedError(error)) {
        throw error;
      } else {
        log.error("home.prepare_failed", errorFields(error));
        throw homePreferencesErrors.create("home.prepare_failed");
      }
    } finally {
      // Keeps what was made, and lets go of the rest of the claim either way:
      // a day's share that is spent is no failure of theirs.
      await own.keepHomeCards(userId, claim, made, spent ? undefined : now);
    }
    if (!ahead && Object.keys(made).length === 0) {
      throw homePreferencesErrors.create(
        moved > 0 ? "home.thread_moved" : "home.prepare_failed"
      );
    }
  }
  return standingOf(
    await withStandingDrafts(
      env,
      userId,
      await own.homeCards(
        userId,
        cards.map(({ itemId }) => itemId)
      )
    ),
    enabled,
    spent ? "paused" : "retryable",
    unreachable
  );
};
