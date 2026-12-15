import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { homePreferencesErrors } from "@grasp-os/shared/home-preferences";
import type {
  HomeOfferedAction,
  HomePrepared,
  HomeRecipients,
  PreparedCards,
  ReplyBriefEntry,
} from "@grasp-os/shared/home-preferences";
import { homeDraftOutputSchema } from "@grasp-os/shared/home-skills";
import type { HomeDraftOutput } from "@grasp-os/shared/home-skills";
import type { ConnectionId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { activeMember } from "./auth/membership-sql.ts";
import { ownSyncedReaderAs } from "./brain-next.ts";
import type { OwnSyncedReader } from "./brain-next.ts";
import { users } from "./db/core/schema.ts";
import { workspace } from "./durable-objects.ts";
import type { HomeCard } from "./home-brief-cache.ts";
import {
  companyDayOf,
  daysAround,
  homeChoicesOf,
  parseMailText,
  usableBy,
} from "./home-brief.ts";
import {
  busyTimesOf,
  freeSlotsOf,
  homeCall,
  homeReachOf,
  inputCheckOf,
  latestOf,
  lookupInputOf,
  offerWindow,
  recipientsOf,
} from "./home-calls.ts";
import type { HomeReach, LatestMessage, TimeSpan } from "./home-calls.ts";
import { draftTextMax, ownWordsOf } from "./home-mail-text.ts";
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
// - Two runs at once: a claim on each card (workspace.ts
//   `claimHomeCards`). One that dies leaves a claim that lapses.

/** The longest one call may take: well inside a claim (`homeCardClaimMs`). */
const draftTimeoutMs = 75_000;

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

/** What a lookup about `entry`'s sender searches for: their company, then their name. */
const searchedFor = (entry: ReplyBriefEntry): string[] => {
  const host = entry.people[0]?.split("@")[1]?.split(".").at(-2) ?? "";
  const name =
    entry.from === null || entry.from.includes("@") ? "" : entry.from;
  return [publicMailHosts.has(host) ? "" : host, name].filter(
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
  entry: ReplyBriefEntry,
  spokes: readonly HomeSkill[],
  inputs: ToolInputs
): Promise<Lookup[]> => {
  const words = searchedFor(entry);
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
const sendableOf = (draft: HomeDraftOutput): string =>
  [
    draft.primaryDraft?.body ?? "",
    draft.declineDraft ?? "",
    ...draft.options.map(({ body }) => body),
  ].join("\n\n");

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

/** Of `addresses`, those of people in the organization now. */
const colleaguesAmong = async (
  env: Env,
  addresses: readonly string[]
): Promise<Set<string>> => {
  if (addresses.length === 0) {
    return new Set();
  }
  const found = await drizzle(env.DB)
    .select({ email: users.email })
    .from(users)
    .where(
      and(
        // Within what one D1 statement binds: past it, they are outsiders.
        inArray(users.email, addresses.slice(0, 90)),
        activeMember(env, users.id)
      )
    );
  return new Set(found.map(({ email }) => email.toLowerCase()));
};

/** A card about to be prepared, with all it is prepared from. */
interface Material {
  card: HomeCard;
  latest: LatestMessage | null;
  text: string;
  spokes: HomeSkill[];
  lookups: Lookup[];
  external: boolean;
}

/** What every card of a run shares. */
interface Run {
  env: Env;
  person: Identity;
  reach: HomeReach;
  reader: OwnSyncedReader;
  routed: readonly HomeSkill[];
  inputs: ToolInputs;
}

/** The message a card's entry weighed, as the Brain keeps it: its own words. */
const textOf = async (
  { reader }: Run,
  entry: ReplyBriefEntry
): Promise<string | null> => {
  const read = await reader.version({
    // A card cites only what a sync kept (home-brief.ts `citeKeyOf`).
    source: {
      producer: "sync",
      id: (entry.cites[0]?.key ?? "").slice("sync:".length),
    },
    version: entry.version,
  });
  if (read === null) {
    return null;
  }
  // Only its body is used, so what the text says of its title is enough.
  const [title = ""] = read.text.split("\n\n", 1);
  const { body } = parseMailText(read.text, title);
  return ownWordsOf(body).slice(0, draftTextMax).toWellFormed();
};

/**
 * The latest message of a card's thread as its mailbox has it: `moved` when
 * that isn't the one the card weighed, or is the person's own; null when it
 * can't be read, so the card doesn't say whom a reply would reach.
 */
const latestFor = async (
  { env, person, reach }: Run,
  entry: ReplyBriefEntry
): Promise<LatestMessage | "moved" | null> => {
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
    return latest.own ||
      Math.abs(latest.at - Date.parse(entry.latestAt)) >= 1000
      ? "moved"
      : latest;
  } catch (error) {
    log.warn("home.thread_unread", errorFields(error));
    return null;
  }
};

/** All that `card` is prepared from, or null once its thread moved on or is gone. */
const materialOf = async (
  run: Run,
  card: HomeCard
): Promise<Material | null> => {
  const { entry } = card;
  const { env, person, reach, routed, inputs } = run;
  const spokes = routed.filter(({ card: { name } }) =>
    entry.consultSkills.includes(name)
  );
  const [text, latest] = await Promise.all([
    textOf(run, entry),
    latestFor(run, entry),
  ]);
  if (text === null || latest === "moved") {
    return null;
  }
  const people = [
    ...new Set([
      ...entry.people,
      ...(latest === null
        ? []
        : [latest.from ?? "", ...latest.replyTo, ...latest.to, ...latest.cc]),
    ]),
  ].filter((address) => address !== "" && !reach.own.has(address));
  const [lookups, colleagues] = await Promise.all([
    lookupsOf(env, person, entry, spokes, inputs),
    colleaguesAmong(env, people),
  ]);
  return {
    card,
    latest,
    text,
    spokes,
    lookups,
    external:
      people.length === 0 || people.some((address) => !colleagues.has(address)),
  };
};

/** Free times as a draft reads them: the instant, and how it reads where the person works. */
const readableSlots = (
  slots: readonly { start: string; end: string }[],
  timeZone: string
) => {
  const local = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
  return slots.map((slot) => ({
    ...slot,
    local: local.format(new Date(slot.start)),
  }));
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

/** A card's own material, as the checks on its draft compare it. */
const heldBy = ({ card: { entry }, text }: Material): string =>
  [text, entry.subject ?? "", entry.from ?? "", entry.people.join(" ")].join(
    "\n\n"
  );

/** What each other card of the run holds, what was looked up for it too. */
const othersOf = (
  material: Material,
  materials: readonly Material[]
): string[] =>
  materials
    .filter((other) => other !== material)
    .map((other) => `${heldBy(other)}\n\n${JSON.stringify(other.lookups)}`);

/** Every name and value `input` holds, as text. */
const wordsIn = (input: unknown): string =>
  typeof input === "object" && input !== null
    ? Object.entries(input)
        .map(([name, value]) => `${name}\n\n${wordsIn(value)}`)
        .join("\n\n")
    : String(input);

/**
 * Whether a follow-up's `input` carries what isn't its to write: anything
 * of another card; and, on a card with someone outside the company, what
 * was looked up in another app, or at all when the tool reaches others.
 * What an app itself said may go back to it: a note names the record it
 * is for.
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
  const its = heldBy(material);
  const { lookups, external } = material;
  const own = `${its}\n\n${JSON.stringify(lookups)}`;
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
  return external && carries(words, its, JSON.stringify(kept));
};

/** The follow-ups of a draft a card may offer, each with the connection it goes through. */
const followUpsOf = (
  draft: HomeDraftOutput,
  material: Material,
  others: readonly string[],
  run: Run
): HomeOfferedAction[] => {
  const { inputs } = run;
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
    if (connectionId === undefined) {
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
        done: false,
      },
    ];
  });
};

/**
 * The draft of `material` in `raw`, or null for one that isn't the
 * skill's, or that carries what isn't its card's to say (`carries`).
 */
const draftOf = (
  material: Material,
  others: readonly string[],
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
  const sendable = sendableOf(parsed.data);
  const its = heldBy(material);
  if (
    others.some((theirs) => carries(sendable, its, theirs)) ||
    (material.external &&
      carries(sendable, its, JSON.stringify(material.lookups)))
  ) {
    log.warn("home.draft_crossed", { cards: others.length + 1 });
    return null;
  }
  return parsed.data;
};

/** What `drafts` give each of `materials`, by card key: none for one whose draft doesn't hold up. */
const preparedOf = async (
  materials: readonly Material[],
  { drafts }: z.output<typeof answerSchema>,
  run: Run
): Promise<Record<string, HomePrepared>> => {
  const made = await Promise.all(
    materials.map(async (material, at) => {
      const others = othersOf(material, materials);
      const draft = draftOf(
        material,
        others,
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
        followUps: followUpsOf(draft, material, others, run),
      };
      return [
        [
          material.card.entry.key,
          {
            ...prepared,
            revision: await revisionOf(material.latest, prepared),
          },
        ] as const,
      ];
    })
  );
  return Object.fromEntries(made.flat());
};

/**
 * When the own calendars `person` has Home read are taken in `window`, or
 * null when Home reads none. Throws when one can't be read.
 */
export const takenTimesOf = async (
  env: Env,
  person: Identity,
  reach: HomeReach,
  window: { from: Date; until: Date },
  timeZone: string
): Promise<TimeSpan[] | null> => {
  const [kept, usable] = await Promise.all([
    workspace(env, personalWorkspaceId(person.userId)).homePreferences(
      person.userId
    ),
    usableBy(env, person),
  ]);
  const enabled = new Set<string>(
    homeChoicesOf(kept, usable).enabledConnectionIds
  );
  const suites = reach.suites.filter(({ connectionId }) =>
    enabled.has(connectionId)
  );
  return suites.length === 0
    ? null
    : await busyTimesOf(env, person.userId, suites, window, timeZone);
};

/** The times a draft may offer: none when no calendar could be read, so it asks for theirs. */
const offeredSlots = async (
  { env, person, reach }: Run,
  now: Date,
  timeZone: string
) => {
  const until = new Date(now.getTime() + offerWindow.ahead);
  try {
    const taken = await takenTimesOf(
      env,
      person,
      reach,
      { from: now, until },
      timeZone
    );
    return taken === null
      ? []
      : readableSlots(freeSlotsOf(taken, now, timeZone), timeZone);
  } catch (error) {
    log.warn("home.calendar_unread", errorFields(error));
    return [];
  }
};

const draftCards = async (
  env: Env,
  person: Identity,
  cards: readonly HomeCard[],
  { now, ahead }: { now: Date; ahead: boolean }
): Promise<{ made: Record<string, HomePrepared>; moved: number }> => {
  const [reach, reader, { timeZone }] = await Promise.all([
    homeReachOf(env, person),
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
  const run: Run = { env, person, reach, reader, routed, inputs };
  const [slots, all] = await Promise.all([
    cards.some(({ entry }) => entry.needsCalendar)
      ? offeredSlots(run, now, timeZone)
      : [],
    Promise.all(cards.map(async (card) => await materialOf(run, card))),
  ]);
  const materials = all.filter((material) => material !== null);
  const moved = cards.length - materials.length;
  if (materials.length === 0) {
    return { made: {}, moved };
  }
  const writeTools = new Set(routed.flatMap(({ home }) => home.writeTools));
  const prompt = buildHomeDraftPrompt({
    draft: suite.draftSkill,
    mandatoryPolicies: suite.mandatoryPolicies,
    routedSkills: routed,
    clock: { now: now.toISOString(), timeZone },
    preferences: null,
    you: { name: person.name },
    followUpTools: [...inputs].flatMap(([tool, { input }]) =>
      writeTools.has(tool) && input.length <= toolSchemaMax
        ? [{ tool, input: z.json().parse(JSON.parse(input)) }]
        : []
    ),
    items: materials.map(
      ({ card: { entry }, text, spokes, lookups, external }, at) =>
        ({
          cardId: `c${at + 1}`,
          isExternalRecipient: external,
          routedSkills: spokes.map(({ card: { name } }) => name),
          card: {
            type: entry.card,
            title: entry.text,
            summary: entry.summary,
            declineSuitable: entry.declineSuitable,
          },
          calendarFreeSlots: entry.needsCalendar ? slots : [],
          lookups,
          data: {
            from: entry.from,
            subject: entry.subject,
            sentAt: entry.latestAt,
            text,
            relatedThreads: entry.related.map(({ from, subject }) => ({
              from,
              subject,
            })),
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
      provenance: materials.flatMap(({ card: { entry } }) =>
        entry.cites.slice(0, 1).map(({ key }) => key)
      ),
      timeoutMs: draftTimeoutMs,
    }
  );
  return { made: await preparedOf(materials, answer, run), moved };
};

/** What is prepared of `cards`, by item. */
const readyOf = (cards: readonly HomeCard[]): Record<string, HomePrepared> =>
  Object.fromEntries(
    cards.flatMap(({ itemId, prepared }) =>
      prepared === null ? [] : [[itemId, prepared] as const]
    )
  );

/**
 * Prepares the cards `itemIds` of `person`'s brief that aren't yet, in one
 * model call, and gives what each has now. `ahead`: nobody opened them, so
 * it stops, saying so (`paused`), once Home spent its share of the day
 * (home-spend.ts). One being prepared elsewhere is left out, as is one
 * whose draft didn't hold up among others. Throws `home.thread_moved` or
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
  const cards = await own.homeCards(userId, [...itemIds]);
  const open = cards.filter(({ prepared }) => prepared === null);
  if (open.length === 0) {
    return { cards: readyOf(cards), paused: false };
  }
  if (ahead) {
    const { timeZone } = await daysAround(env, now);
    const spent = await own.homeSpendOn(userId, companyDayOf(now, timeZone));
    if (spent >= homeSpendLimits.ahead) {
      return { cards: readyOf(cards), paused: true };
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
  if (mine.length === 0) {
    return { cards: readyOf(cards), paused: false };
  }
  let made: Record<string, HomePrepared> = {};
  let moved = 0;
  try {
    ({ made, moved } = await draftCards(env, person, mine, { now, ahead }));
  } catch (error) {
    if (error instanceof HomeSpentError) {
      return { cards: readyOf(cards), paused: true };
    }
    if (isExpectedError(error)) {
      throw error;
    }
    log.error("home.prepare_failed", errorFields(error));
    throw homePreferencesErrors.create("home.prepare_failed");
  } finally {
    // Keeps what was made, and lets go of the rest of the claim either way.
    await own.keepHomeCards(userId, claim, made);
  }
  if (!ahead && Object.keys(made).length === 0) {
    throw homePreferencesErrors.create(
      moved > 0 ? "home.thread_moved" : "home.prepare_failed"
    );
  }
  return {
    cards: readyOf(await own.homeCards(userId, [...itemIds])),
    paused: false,
  };
};
