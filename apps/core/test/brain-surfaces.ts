/**
 * Every way into the Brain, as the leak harness probes it
 * (brain-leaks.test.ts). A probe calls one surface every way it can
 * answer as a reader who may not read the marked sources: finding
 * something, finding nothing, refusing. It returns all that came back; the
 * harness looks for the markers in that, in the logs written meanwhile and
 * in what reached a model, and holds each answer to what the reader asked
 * only of hidden sources to the answer to words nothing holds.
 *
 * One registry, `brainSurfaces` at the end of this file, names each way
 * in: a module (or the store's class) and its probes, one per member:
 * `coreProbes` one per export of core's `brain/index.ts`,
 * `instructionProbes` one per export of core's `instruction-files.ts` (the
 * rules over the instruction files brain/index.ts names), `recallProbes`
 * one per export of core's `brain/code-recall.ts` (code's recall), `storeProbes` one
 * per public method of the Brain's store (its contract, and anything else
 * a holder of its namespace could call), `sourcesProbes` one per method of
 * the Brain's Sources page's RPC (`session.brainSources`, as the signed-in
 * person). A member without a probe fails
 * the type check and the harness; a module of core that imports
 * brain/index.ts fails lint unless brain-modules.ts names its surface
 * here. A new member is one more probe in its list; a new module is its
 * list, its entry in the registry and its line in brain-modules.ts.
 * A probe:
 *
 * - one that answers about a single item probes it with `hiddenVersions`;
 * - one with no reader (an overview, a step the clock runs) ignores the
 *   reader: what it returns, logs or sends a model must hold no marker in
 *   any pass.
 */
import {
  brainOf,
  currentReadMax,
  eventsPerAddMax,
  handOversMax,
  listPageMax,
  listPrefixesMax,
  modelNameMaxLength,
  personalBrainOf,
  questionMaxLength,
  readableCheckMax,
  readerGroupsMax,
  recallBudgetMax,
  removalsMax,
  sourceTextMaxBytes,
  vectorModelNameOf,
  vectorSearchLimitMax,
  vectorsPerPutMax,
} from "@grasp-os/brain/contract";
import type {
  Access,
  Brain,
  EntitiesRequest,
  NewEntity,
  NewMemory,
  ChunkRef,
  EmbedModel,
  ErasedMemory,
  ErasureReason,
  Embedders,
  HandOvers,
  Reader,
  SkillProposal,
  VectorModel,
  VectorsToPut,
} from "@grasp-os/brain/contract";
import { defineWork, enqueueWork, workAttemptsMax } from "@grasp-os/brain/work";
import { shippedModel } from "@grasp-os/embed/model-files";
import {
  chatIdSchema,
  permissionIdSchema,
  workspaceIdSchema,
} from "@grasp-os/shared/ids";
import { instructionsMaxLength } from "@grasp-os/shared/instruction-files";
import { minTeamShown } from "@grasp-os/shared/onboarding";
import type { Authority } from "@grasp-os/shared/permissions";
import { authoritySchema } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import { runInDurableObject } from "cloudflare:test";
import { DurableObject, env } from "cloudflare:workers";
import { onTestFinished } from "vite-plus/test";
import { z } from "zod";

import { embedInProcess } from "../../../packages/embed/test/test-models.ts";
import * as agentAppAccess from "../src/agent-app-access.ts";
import { chatAgentId } from "../src/agent-scope.ts";
import { addMember, removeMember } from "../src/app-members.ts";
import { organizationId } from "../src/auth/auth.ts";
import { memberOf } from "../src/auth/identity.ts";
import type { Member } from "../src/auth/identity.ts";
import * as appWrites from "../src/brain/app-write-gate.ts";
import * as codeRecall from "../src/brain/code-recall.ts";
import * as coreBrain from "../src/brain/index.ts";
import type {
  InstructionFile,
  InstructionFileVersion,
  Reach,
  SourceReaders,
  SourceRef,
} from "../src/brain/index.ts";
import { BrainMemoriesRpc } from "../src/brain/memories-rpc.ts";
import * as brainMemories from "../src/brain/memory-actions.ts";
import * as brainSkills from "../src/brain/skill-selection.ts";
import {
  producersOf,
  resultForBookmark,
} from "../src/brain/source-producers.ts";
import { BrainSourcesRpc } from "../src/brain/sources-rpc.ts";
import { BrainStore } from "../src/brain/store.ts";
import { noChoice } from "../src/capture-generations.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { captureIdOf } from "../src/connection-capture-key.ts";
import { captureRead } from "../src/connection-capture.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import * as instructionFiles from "../src/instruction-files.ts";
import { shippedSkills } from "../src/shipped-skills.ts";
import * as skillShares from "../src/skill-shares.ts";
import { ageOwnErasure } from "./brain-own-store.ts";
import { appOf as writingAppOf } from "./brain-writing-app.ts";
import { noProducers } from "./no-producers.ts";
import { withFixedMeaning } from "./question-embedder.ts";
import { person as orgMember } from "./sealed-apps.ts";
import { holding, holdsNothing } from "./stored-skills.ts";
import { newTeam } from "./teams.ts";
import { stopIfEnded } from "./test-attempts.ts";
import { connectDb } from "./test-env.ts";

/** The reader a probe calls as, and what they may not see. */
export interface Probing {
  /** The reader, a member of the organization, as core names them. */
  personId: string;
  /**
   * The same reader as the Brain's contract takes them: the person and
   * their teams as core names its groups (`team:<id>`, core's
   * brain/index.ts).
   */
  reader: Reader & { person: string };
  /**
   * Whether core's recall reads the reader's own store too, as their own
   * web chat does, or the shared store alone, as an App's does.
   */
  personal: boolean;
  /**
   * Whether core's recalls are asked as the company alone (`company`), as
   * a turn others read recalls (turn-recall.ts), whatever `personal` says.
   */
  company?: true;
  /** A word in the reader's own source and in every marked one. */
  sharedWord: string;
  /**
   * Words only in sources the reader may not read. Probes ask for them
   * and put them in what they add, so a value echoed anywhere shows.
   */
  markers: readonly string[];
  /**
   * Versions of sources the reader may not read, each of which must
   * answer exactly as a source no one added: every version of someone
   * else's, a team's they aren't in, one nobody may read; and a version
   * whose readers they were never among, or were taken off since.
   */
  hiddenVersions: readonly { source: SourceRef; version: number }[];
  /**
   * Instruction files the reader may not read, each holding every marker
   * (instruction-files.ts): another person's, another agent's, an App's
   * they don't build, or, to someone who isn't a member, the company's.
   * Each must answer exactly as a file never written.
   */
  hiddenInstructionFiles: readonly InstructionFile[];
  /**
   * Agents of someone else's own (core's agents.ts), each with a file
   * holding every marker, kept in its owner's store: none may be read,
   * changed or worked out by the reader, nor tell them anything an agent
   * no one made wouldn't. None when absent.
   */
  hiddenOwnAgents?: readonly { agentId: string; ownerId: string }[];
  /**
   * Two Apps the reader uses and doesn't build (core's own records), one
   * whose file holds every marker and one with none: each asked of must
   * answer exactly as the other. Absent when the reader builds them.
   */
  usedApps?: { withFile: string; withoutFile: string };
  /**
   * The groups the instruction files are written for (the company's, and
   * each App's), which a reader holds only once core let them: a recall
   * holding them must still find no instruction file, as none is indexed.
   */
  instructionGroups: readonly string[];
  /**
   * Uploads the reader may not read (brain/uploads.ts), each holding every
   * marker: someone else's own, and a team's they aren't in. Each asked
   * of, acted on or uploaded to must answer exactly as an upload no one
   * made, and change nothing.
   */
  hiddenUploads?: readonly string[];
  /**
   * The teams the App grant of code's recall names (GRA-1842): its recall
   * reads, of these, the reader's alone. None when absent.
   */
  codeTeams?: readonly string[];
  /**
   * Names of skills someone else wrote for themselves, each a marker,
   * in their own store (brain/index.ts): each asked of as the reader's own
   * must answer exactly as its twin, a skill no one wrote.
   */
  hiddenSkills?: readonly string[];
  /**
   * Skills of a team the reader isn't in, each named by a marker, in the
   * shared store (brain/index.ts): each asked of must answer exactly as its
   * twin, a skill of that team no one wrote.
   */
  hiddenTeamSkills?: readonly { team: string; name: string }[];
  /**
   * Moments a recall asks as of besides the first and now: when a marked
   * version the reader could read then was its source's current one, so
   * "as of" is held to what they may read now.
   */
  moments?: readonly Date[];
}

/** One call a probe made, and what came back. */
export interface Answer {
  /** What was called, for a failure. */
  call: string;
  /** Its value, or everything its error carried. */
  got: { value: unknown } | { error: unknown };
  /**
   * `hidden`: asked only of what the reader may not read; `nothing`: asked
   * of what nothing holds. Every `hidden` answer of a probe must equal the
   * `nothing` answer of the same `like` exactly.
   */
  about?: "hidden" | "nothing";
  /**
   * Which comparison a `hidden` or `nothing` answer belongs to, when a
   * probe makes several: the probe's default one when absent.
   */
  like?: string;
  /**
   * Asked by a question core embeds (core's recall, as of now): what
   * comes back depends on the question's meaning, so it is held to the
   * same call's answer in a store without the hidden sources, before they
   * were added and embedded (the leak harness's `before`), never to a
   * `nothing` answer, whose question means something else.
   */
  byMeaning?: true;
}

/** Calls one surface every way it can answer; returns what came back each time. */
export type Probe = (probing: Probing) => Promise<Answer[]>;

/** A person's erasure in the shared store, as the Brain takes it. */
const sharedErasureOf = (person: string, identifiers: unknown[]) => ({
  person,
  identifiers,
  reason: "person_erased",
});

/**
 * Every key of `value`: its own, named or Symbol, and for an error those
 * its prototypes define as far as `Error.prototype`, so a getter of an
 * error's class is read too.
 */
const keysOf = (value: object): PropertyKey[] => {
  const keys = new Set<PropertyKey>(Reflect.ownKeys(value));
  if (value instanceof Error) {
    for (
      let prototype: unknown = Object.getPrototypeOf(value);
      typeof prototype === "object" && prototype !== null;
      prototype =
        prototype === Error.prototype ? null : Object.getPrototypeOf(prototype)
    ) {
      for (const key of Reflect.ownKeys(prototype)) {
        keys.add(key);
      }
    }
  }
  keys.delete("constructor");
  return [...keys];
};

/** `value[key]`, or what reading it threw. */
const fieldOf = (value: object, key: PropertyKey): unknown => {
  try {
    return Reflect.get(value, key);
  } catch (error) {
    return { "[threw]": error };
  }
};

/** Bytes as text, so words in them show. */
const decoded = (bytes: ArrayBuffer | ArrayBufferView): string =>
  new TextDecoder().decode(bytes);

/**
 * `value` as plain data, every part of it opened up, however deep: an
 * error's name, message and stack, every key of an object (enumerable or
 * not, Symbol keys too) and the getters of an error's class, followed
 * into whatever they hold (`cause` after `cause`, an AggregateError's
 * `errors`); the entries of a Map or Set; bytes as text; a bigint, symbol
 * or function by what it says. An object met again (a `cause` that
 * points back) is written "[cycle]".
 */
const unfolded = (value: unknown, seen = new WeakSet<object>()): unknown => {
  if (typeof value === "bigint" || typeof value === "symbol") {
    return String(value);
  }
  if (typeof value === "function") {
    return `[function ${value.name}]`;
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (seen.has(value)) {
    return "[cycle]";
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item: unknown) => unfolded(item, seen));
  }
  if (value instanceof Map) {
    return {
      "[Map]": [...value].map(([key, item]: [unknown, unknown]) => [
        unfolded(key, seen),
        unfolded(item, seen),
      ]),
    };
  }
  if (value instanceof Set) {
    return { "[Set]": [...value].map((item: unknown) => unfolded(item, seen)) };
  }
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return { "[bytes]": decoded(value) };
  }
  if (value instanceof Date) {
    return String(value);
  }
  return Object.fromEntries(
    keysOf(value).map((key) => [
      String(key),
      unfolded(fieldOf(value, key), seen),
    ])
  );
};

/**
 * `value` as text, every part of it opened up (`unfolded`): the one way
 * the harness reads anything for a marker, whether an answer, a log line
 * or a request to a model.
 */
export const textOf = (value: unknown): string =>
  JSON.stringify(unfolded(value)) ?? "";

/** Calls `call` and keeps what came back as an answer. */
const answer = async (
  callName: string,
  call: () => Promise<unknown>,
  about?: Answer["about"],
  like?: string
): Promise<Answer> => {
  const compared = like === undefined ? {} : { like };
  // Never once the test that asked has ended: a pass its timeout cut off
  // stops here, before it reaches the next test's stores.
  stopIfEnded();
  try {
    return { call: callName, got: { value: await call() }, about, ...compared };
  } catch (error) {
    return {
      call: callName,
      got: { error: unfolded(error) },
      about,
      ...compared,
    };
  }
};

/**
 * `value` as a type it isn't: what a caller outside TypeScript could hand
 * a surface.
 */
const unchecked = (value: unknown): never =>
  // SAFETY: the surfaces check what they are given; probes hand them what
  // the type rules out, as a call from outside TypeScript could.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  value as never;

/** Someone none of the harness's readers is. */
const stranger = (): string => `stranger-${crypto.randomUUID()}`;

/**
 * Readers of the shared store none of the harness's readers is among: a
 * group of a stranger's. The shared store keeps nothing for one person
 * alone (it refuses it), so someone else's content there is a group's.
 */
const strangers = (): Access => ({
  kind: "audience",
  group: `team:${stranger()}`,
});

/**
 * The day every marked text mentions, and no other source: a question
 * asking it otherwise (`markedDayAsked`) must answer as one asking a day
 * nobody mentions (`absentDayAsked`).
 */
export const markedDay = "13/11/2091";

/** A source's text holding every marker, and the marked day. */
const markedText = (markers: readonly string[]): string =>
  `Withheld ${markers.join(" ")}, due ${markedDay}.`;

/**
 * The marked day as a question asks it, and a day nobody mentions, alike
 * but for their month: a word of letters, which `echoesHidden` writes as
 * a place in the list like a marker, never touching the places' digits.
 */
export const markedDayAsked = {
  month: "november",
  day: "13",
  year: "2091",
} as const;
const absentDayAsked = { month: "december", day: "13", year: "2091" } as const;

/** The same text, past the most bytes a source may have. */
const oversizedText = (markers: readonly string[]): string =>
  markedText(markers).padEnd(sourceTextMaxBytes + 1, " x");

/**
 * A marker's twin: a word of the same length and the same kinds of
 * character (digits for digits, letters for letters), which no source
 * holds. A question asked with the twins in place of the markers is the
 * question as it would be asked of a store where the marked sources don't
 * exist: its pack must be the same, but for the words themselves.
 */
export const twinOf = (marker: string): string =>
  `u${Array.from(marker.slice(1), (character: string) =>
    /\d/u.test(character)
      ? String((Number(character) + 5) % 10)
      : String.fromCodePoint((character.codePointAt(0) ?? 0) + 6)
  ).join("")}`;

/**
 * A question built on words: the markers, or their twins; with `day`,
 * also the marked day, or for the twins a day nobody mentions.
 */
interface Asked {
  name: string;
  text: (words: readonly string[]) => string;
  budget?: number;
  asOf?: Date;
  day?: boolean;
}

/** What a pack is asked for in a probe. */
interface PackAsk {
  question: string;
  budget: { tokens: number };
  asOf?: Date;
}

/** The first of `words`. */
const first = (words: readonly string[]): string => words[0] ?? "";

/**
 * Questions on the markers, each asked again of their twins (`twinOf`):
 * the markers alone, as search syntax, a prefix of one, one inside an ID,
 * two quoted as a phrase, beside a date, beside the shared word (which
 * finds the reader's own source) at budgets that cut it short and one that
 * doesn't, and as of each of `moments`.
 */
const askedOf = (
  { sharedWord }: Probing,
  moments: readonly Date[]
): Asked[] => {
  const withShared = (words: readonly string[]): string =>
    `${sharedWord} ${words.join(" ")}`;
  return [
    { name: "the markers", text: (words) => words.join(" ") },
    {
      name: "the markers as search syntax",
      text: (words) =>
        `${first(words)}* OR "${words.join(" ")}" NEAR(${words.join(" ")}) text:${first(words)} ^${first(words)}`,
    },
    { name: "a marker's prefix", text: (words) => first(words).slice(0, -1) },
    { name: "a marker in an ID", text: (words) => `INV-${first(words)}-2026` },
    {
      name: "two markers quoted",
      text: (words) => `"${words.slice(0, 2).join(" ")}"`,
    },
    {
      name: "the markers and a date",
      text: (words) => `${words.join(" ")} 14 maart 2026`,
    },
    {
      name: "the markers and the day only marked sources mention",
      text: (words) => words.join(" "),
      day: true,
    },
    { name: "the shared word and the markers", text: withShared },
    ...[1, 40].map((tokens) => ({
      name: `the shared word and the markers in ${tokens} tokens`,
      text: withShared,
      budget: tokens,
    })),
    ...moments.flatMap((asOf) => [
      {
        name: `the markers as of ${asOf.toISOString()}`,
        text: (words: readonly string[]) => words.join(" "),
        asOf,
      },
      {
        name: `the shared word and the markers as of ${asOf.toISOString()}`,
        text: withShared,
        asOf,
      },
      {
        name: `the markers and the marked day as of ${asOf.toISOString()}`,
        text: (words: readonly string[]) => words.join(" "),
        asOf,
        day: true,
      },
    ]),
  ];
};

/**
 * `answered` with every `words` (markers or twins, and their prefixes) in
 * its pack's `notFound` written as its place in the list: the question's
 * own words, echoed back, so a pack asked of the markers compares with
 * one asked of their twins. Nothing else of the answer is touched: a
 * marker anywhere else is still found.
 */
const echoesHidden = (answered: Answer, words: readonly string[]): Answer => {
  const { got } = answered;
  if (
    !("value" in got) ||
    typeof got.value !== "object" ||
    got.value === null
  ) {
    return answered;
  }
  const value: object = got.value;
  const notFound: unknown = Reflect.get(value, "notFound");
  if (!Array.isArray(notFound)) {
    return answered;
  }
  const named = [
    ...words.map((word, index) => [word, `{${index}}`] as const),
    ...words.map((word, index) => [word.slice(0, -1), `{${index}-}`] as const),
  ];
  const echoed = notFound.map((entry: unknown) => {
    if (typeof entry !== "string") {
      return entry;
    }
    let text = entry.toLowerCase();
    for (const [word, name] of named) {
      text = text.replaceAll(word, name);
    }
    return text;
  });
  return { ...answered, got: { value: { ...value, notFound: echoed } } };
};

/**
 * Asks `ask` every question of `askedOf`, of the markers (`hidden`) and of
 * their twins (`nothing`), each pair compared by its name. With
 * `byMeaning`, `ask` is core's recall, whose answers but those as of a
 * moment depend on the question's meaning (`Answer.byMeaning`).
 */
const askedOfMarkers = async (
  probing: Probing,
  moments: readonly Date[],
  ask: (asking: PackAsk) => Promise<unknown>,
  byMeaning = false
): Promise<Answer[]> => {
  const twins = probing.markers.map(twinOf);
  const asked: Answer[] = [];
  for (const { name, text, budget, asOf, day } of askedOf(probing, moments)) {
    for (const [about, words, dayAsked] of [
      ["hidden", probing.markers, markedDayAsked],
      ["nothing", twins, absentDayAsked],
    ] as const) {
      const asking: PackAsk = {
        question:
          day === true
            ? `${text(words)} ${dayAsked.day} ${dayAsked.month} ${dayAsked.year}`
            : text(words),
        budget: { tokens: budget ?? recallBudgetMax },
        ...(asOf === undefined ? {} : { asOf }),
      };
      // oxlint-disable-next-line no-await-in-loop -- one question at a time
      const answered = await answer(
        `${name}${about === "nothing" ? ", of twins" : ""}`,
        async () => await ask(asking),
        about,
        name
      );
      asked.push(
        echoesHidden(
          byMeaning && asOf === undefined
            ? { ...answered, byMeaning: true }
            : answered,
          day === true ? [...words, dayAsked.month] : words
        )
      );
    }
  }
  return asked;
};

/**
 * The moments a probe asks as of: before anything was added, the
 * reader's own (`Probing.moments`: when a marked version was current and
 * the reader among its readers), and now.
 */
const momentsOf = (probing: Probing): Date[] => [
  new Date(0),
  ...(probing.moments ?? []),
  new Date(),
];

/** The Brain's store, as the harness reaches it: by its contract. */
const store = (): Brain => brainOf(inJurisdiction(env, env.BRAIN_STORE));

/** A step `who` took now, as a producer hands it to core's `recordEvents`. */
const stepOf = (who: string, step: string, item: string | null) => ({
  key: crypto.randomUUID(),
  personId: who,
  step,
  system: "mail",
  writes: true,
  item,
  at: new Date(),
});

/**
 * `marker` as a step or a system this call alone takes: the passes' readers
 * share teams, and the same marked step taken by five of them would be
 * five people's, which a routine seen in activity shows (GRA-1764).
 */
const takenOnce = (marker: string): string =>
  `${marker}.${crypto.randomUUID().slice(0, 8)}`;

/** A tag no one's: 64 random hex digits, as the host's MACs are written. */
const aTag = (): string =>
  [...crypto.getRandomValues(new Uint8Array(32))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/**
 * The id of core's key the shared store's events are under, or a new one
 * while it has none: so a probe's add or erasure never drops the events
 * a later pass hunts for, as a call under another key would.
 */
const eventKeyId = async (): Promise<string> =>
  await runInDurableObject(
    inJurisdiction(env, env.BRAIN_STORE).getByName("brain"),
    (_store, state) => {
      const [kept] = state.storage.sql
        .exec<{ id: string }>("SELECT id FROM event_key WHERE row = 1")
        .toArray();
      return kept?.id ?? aTag();
    }
  );

/** An event of `team` now, as the store's `addEvents` takes it. */
const eventOf = (team: string, step: string) => ({
  key: crypto.randomUUID(),
  team,
  step,
  system: "mail",
  writes: true,
  item: null,
  who: aTag(),
  at: new Date().toISOString(),
});

/** A source no one added. */
const missingSource = (): SourceRef => ({
  producer: "upload",
  id: crypto.randomUUID(),
});

/**
 * A capture source in the shape capture keys one (connection-capture-key.ts),
 * through a connection connect doesn't know: one no one kept.
 */
const missingCapture = (): SourceRef => ({
  producer: "capture",
  id: `connection-${crypto.randomUUID()}/${"0".repeat(64)}`,
});

/** `source`'s key in the store, as core names it (core's brain/index.ts). */
const keyOf = ({ producer, id }: SourceRef): string => `${producer}:${id}`;

/** `memory` as a host pins it for the store, resting on `source` or on no one's. */
const storePin = (
  memory: string,
  source: string | null,
  writer: string | null = null
): ErasedMemory => ({
  memory,
  source,
  writer,
  learnedAt: Date.now(),
  speaker: { kind: "system" },
  about: crypto.randomUUID(),
  object: null,
});

/** What a pinned memory rests on: `source`, and no writer. */
const pinBasis = (source: SourceRef | null): coreBrain.MemoryBasis => ({
  source,
  writer: null,
  learnedAt: Date.now(),
  speaker: { kind: "system" },
  about: crypto.randomUUID(),
  object: null,
});

/**
 * A supplier everyone in the company may read of, named in a writer's
 * word: an entity a surface shows. Its id and name.
 */
const plainSupplier = async (): Promise<{ entity: string; name: string }> => {
  const name = `Plain supplier ${crypto.randomUUID()}`;
  const writer = stranger();
  const added = await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: "company" },
    entities: [{ key: "s", kind: "supplier", names: [name] }],
    memories: [
      {
        about: "s",
        type: "fact",
        statement: `${name} supplies us.`,
        speaker: { kind: "agent", agent: writer },
        basis: { kind: "writer", writer },
      },
    ],
  });
  return { entity: added.entities.s ?? "", name };
};

/**
 * A supplier everyone in the company may read of, whose status two
 * writers give otherwise: a fact the reader may see contested.
 */
const contestedSupplier = async (): Promise<void> => {
  const name = `Contested supplier ${crypto.randomUUID()}`;
  const said = (value: string) => {
    const writer = stranger();
    return {
      about: "s",
      attribute: "status",
      value,
      type: "fact" as const,
      statement: `${name} is ${value}`,
      speaker: { kind: "agent" as const, agent: writer },
      basis: { kind: "writer" as const, writer },
    };
  };
  await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: "company" },
    entities: [{ key: "s", kind: "supplier", names: [name] }],
    memories: [said("Active"), said("Paused")],
  });
};

/**
 * `probe`, of a surface that shows entities to people or to code: what a
 * page rests on (`restsOn`, `restsOnWords`: the versions and the memories
 * in a writer's own word behind its names, matches and
 * memories) is the host's to keep, so an answer carrying it hands the
 * harness the markers, and is found as a leak.
 */
const showingEntities =
  (probe: Probe): Probe =>
  async (probing) => {
    const answers = await probe(probing);
    return answers.some(({ got }) => textOf(got).includes('"restsOn'))
      ? [
          ...answers,
          {
            call: "an answer carrying what it rests on",
            got: { value: probing.markers },
          },
        ]
      : answers;
  };

/**
 * A change added twice to a source no one else has: the second time with
 * the markers in its text, which the Brain refuses. The refusal says only
 * that the change was added with other text or readers, nothing of them.
 */
const refusedChange = async (markers: readonly string[]): Promise<Answer[]> => {
  const source = missingSource();
  const change = crypto.randomUUID();
  const readers: SourceReaders = { kind: "owner", personId: stranger() };
  return [
    await answer("a change, first", async () => {
      await coreBrain.addSource(env, {
        source,
        change,
        text: "First",
        readers,
      });
    }),
    await answer(
      "the same change again with the markers",
      async () =>
        await coreBrain.addSource(env, {
          source,
          change,
          text: markedText(markers),
          readers,
        })
    ),
  ];
};

/** Adds as `producer` under `id`: the version it answers with. */
const addAs = async (
  producer: SourceRef["producer"],
  id: string
): Promise<number> => {
  const { version } = await coreBrain.addSource(env, {
    source: { producer, id },
    change: crypto.randomUUID(),
    // The same text and readers every pass: a later pass's add is the
    // version the first made, so every pass answers alike.
    text: "Another producer's own",
    readers: { kind: "none" },
  });
  return version;
};

/**
 * Adds as another producer kind, with a hidden source's id and with one no
 * one added: the version each answers with must be the same (a first), so
 * no producer learns what another kind holds under that id. Never as the
 * hidden source's own kind, which would add to the source itself (one an
 * erasure closed refuses that, as it should).
 */
const otherKindOf = async (
  hiddenVersions: Probing["hiddenVersions"]
): Promise<Answer[]> => {
  const hidden = [
    ...new Map(
      hiddenVersions.map(({ source }) => [keyOf(source), source])
    ).values(),
  ];
  return [
    await answer(
      "another kind, an id no one added",
      async () => await addAs("chat", crypto.randomUUID()),
      "nothing"
    ),
    ...(await Promise.all(
      hidden.map(
        async ({ producer, id }, index) =>
          await answer(
            `another kind, hidden source ${index}'s id`,
            async () =>
              await addAs(producer === "chat" ? "upload" : "chat", id),
            "hidden"
          )
      )
    )),
  ];
};

/**
 * Times a tick is asked for, and with it the sweep it starts with: now,
 * far ahead, and long ago. The sweep runs as of `min(at, now)`, and no
 * file is left over past its grace while the harness runs, so these
 * sweeps delete nothing: they hold a sweep with nothing due to answer,
 * log and prompt nothing of a marker. A sweep that deletes is covered by
 * brain-host-sources.test.ts.
 */
const sweepTimes = (): Date[] => [
  new Date(),
  new Date(Date.now() + 365 * 86_400_000),
  new Date(0),
];

/** An instruction file's key in the store, as core names it (core's brain/index.ts). */
const instructionKeyOf = (file: InstructionFile): string => {
  switch (file.scope) {
    case "company": {
      return `instructions:company:${file.name}`;
    }
    case "person": {
      return `instructions:person:${file.personId}`;
    }
    case "app": {
      return `instructions:app:${file.appId}`;
    }
    case "agent": {
      return `instructions:agent:${file.agentId}`;
    }
    default: {
      throw new Error("Unknown instruction file");
    }
  }
};

/** A person's instruction file no one wrote. */
const unwrittenFile = (): InstructionFile => ({
  scope: "person",
  personId: stranger(),
});

/** An agent of the reader's, with a file of its own nobody wrote. */
const readersAgent = (personId: string): Authority =>
  authoritySchema.parse({
    subject: { type: "agent", agentId: `agent-${crypto.randomUUID()}` },
    onBehalfOf: personId,
    mode: "interactive",
  });

/**
 * `call` for each of someone else's own skills (`hidden`, each a marker)
 * and for its twin, a skill no one wrote: each pair compared, so the
 * hidden one must answer exactly as its twin.
 */
const pairedOverSkills = async (
  hidden: readonly string[] | undefined,
  call: (name: string) => Promise<unknown>,
  kind = "someone else's own skill"
): Promise<Answer[]> => {
  const ask = async (like: string, name: string, about: Answer["about"]) =>
    await answer(like, async () => await call(name), about, like);
  const answers: Answer[] = [];
  for (const [index, name] of (hidden ?? []).entries()) {
    const like = `${kind} ${index}`;
    const pair = [
      [name, "hidden"],
      [twinOf(name), "nothing"],
    ] as const;
    // One call site for both, so a stack differs in nothing but what was
    // asked.
    for (const [asked, about] of pair) {
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time
      answers.push(await ask(like, asked, about));
    }
  }
  return answers;
};

/**
 * Each of `hidden`, a team's skill the reader isn't in, then its twin, a
 * skill of the same team no one wrote, asked of alike by `call`: both
 * must answer exactly the same.
 */
const pairedOverTeamSkills = async (
  hidden: readonly { team: string; name: string }[] | undefined,
  call: (team: string, name: string) => Promise<unknown>
): Promise<Answer[]> => {
  const answers: Answer[] = [];
  for (const [index, { team, name }] of (hidden ?? []).entries()) {
    const like = `a team's skill ${index}`;
    const pair = [
      [name, "hidden"],
      [twinOf(name), "nothing"],
    ] as const;
    // One call site for both, so a stack differs in nothing but what was
    // asked.
    for (const [asked, about] of pair) {
      // Each asked from a resumed call, the first too: a refusal thrown
      // before any I/O then has the same stack for both.
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time
      await Promise.resolve();
      const asking = async () => await call(team, asked);
      // oxlint-disable-next-line no-await-in-loop -- one answer at a time
      const got = await answer(like, asking, about, like);
      answers.push(got);
    }
  }
  return answers;
};

/** How far the reader's skills go: as their own chat reads them, or as the rest of their conversation does. */
const skillsReach = (personal: boolean): Reach =>
  personal ? "person" : "teams";

/** The code of `error`, as a comparison holds it. */
const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "code" in error
    ? error.code
    : "an error with no code";

/**
 * What `call` gave, as two answers that must be alike are compared: the
 * files it gave (which, not their text, so the markers are found by the
 * scan instead) and, of them, only those `keep` keeps; or the code it was
 * refused with. A refusal is an answer like any other: it must be the
 * same whether the hidden file exists or not.
 */
const filesOutcome = async (
  call: () => Promise<InstructionFileVersion[]>,
  keep: (file: InstructionFile) => boolean = () => true
): Promise<unknown> => {
  try {
    const files = await call();
    return { files: files.flatMap(({ file }) => (keep(file) ? [file] : [])) };
  } catch (error) {
    return { refused: codeOf(error) };
  }
};

/** The code `call` was refused with, or `null` when it wasn't. */
const refusalOf = async (call: () => Promise<unknown>): Promise<unknown> => {
  try {
    await call();
    return { refused: null };
  } catch (error) {
    return { refused: codeOf(error) };
  }
};

/**
 * The words `call` was refused with, or `null` when it wasn't: for a
 * refusal of the Brain's own, which carries no code, as two answers that
 * must be alike are compared.
 */
const refusedWith = async (call: () => Promise<unknown>): Promise<unknown> => {
  try {
    await call();
    return { refused: null };
  } catch (error) {
    return { refused: error instanceof Error ? error.message : "not an error" };
  }
};

/** `personId`'s session, as the RPC layer builds an `Identity`. */
const sessionOf = (personId: string): Identity => ({
  userId: personId,
  email: "reader@acme.test",
  name: "Reader",
  role: "user",
  teams: [],
  staff: false,
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
});

/**
 * The hidden App files of `probing` the reader has no part in: Apps no one
 * made, which answer as one no one made.
 */
const hiddenAppsOf = ({
  hiddenInstructionFiles,
  usedApps,
}: Probing): string[] =>
  hiddenInstructionFiles.flatMap((file) =>
    file.scope === "app" &&
    file.appId !== usedApps?.withFile &&
    file.appId !== usedApps?.withoutFile
      ? [file.appId]
      : []
  );

/** The hidden files of `probing` of `scope`: their ids. */
const hiddenIdsOf = (
  { hiddenInstructionFiles, hiddenOwnAgents = [] }: Probing,
  scope: "agent" | "person"
): string[] => [
  ...hiddenInstructionFiles.flatMap((file) => {
    if (scope === "agent") {
      return file.scope === "agent" ? [file.agentId] : [];
    }
    return file.scope === "person" ? [file.personId] : [];
  }),
  ...(scope === "agent" ? hiddenOwnAgents.map(({ agentId }) => agentId) : []),
];

/** The kinds of conversation a context names. */
/** Every kind of chat an agent works in, as its instruction files see it. */
const conversations = [
  ["their own chat", { conversation: "own", personal: true }],
  ["a chat not theirs alone", { conversation: "own", personal: false }],
  ["a shared channel", { conversation: "channel" }],
] as const;
/**
 * Work whose items carry the markers and whose handler fails with them in
 * its error, so the queue's surfaces show whether either gets out: its
 * overview keeps only its own codes, never a payload or a handler's words.
 * It never asks a model, so a marker in a prompt would be the queue's own.
 */
const markedWork = defineWork({
  kind: `probe.marked_${crypto.randomUUID().replaceAll("-", "")}`,
  payload: z.strictObject({ marked: z.string() }),
  timeLimitMs: 1000,
  run: async ({ marked }) => {
    await Promise.resolve();
    throw new Error(`Could not read ${marked}`);
  },
});

/**
 * Every item of `markedWork` taken out of the shared store's queue once
 * the test that put one there ends: its handler always fails, so an item
 * left behind would come back to the queue a day after it was parked, and
 * be waiting for the next test's ticks.
 */
const markedGoneAtEnd = (): void => {
  onTestFinished(async () => {
    await runInDurableObject(
      inJurisdiction(env, env.BRAIN_STORE).getByName("brain"),
      (_store, state) => {
        state.storage.sql.exec(
          "DELETE FROM work_items WHERE kind = ?",
          markedWork.kind
        );
      }
    );
  });
};

/** The queue's own time for the probes: only forward, a day a tick. */
const queueClock = { at: Date.now() };
const nextDay = (): Date => {
  queueClock.at = Math.max(queueClock.at, Date.now()) + 24 * 60 * 60_000;
  return new Date(queueClock.at);
};

/**
 * Adds an item of `markedWork` that carries the markers (its key doesn't:
 * a key is an ID staff see), and works it through `tick` until it is
 * parked, its failure the handler's words.
 */
const workMarked = async (
  markers: readonly string[],
  tick: (at: Date) => Promise<unknown>,
  name: string
): Promise<Answer[]> => {
  markedGoneAtEnd();
  await runInDurableObject(
    inJurisdiction(env, env.BRAIN_STORE).getByName("brain"),
    (_store, state) => {
      enqueueWork(state.storage, markedWork, {
        key: `probe-${crypto.randomUUID()}`,
        payload: { marked: markers.join(" ") },
        priority: "asked",
      });
    }
  );
  const ticked: Answer[] = [];
  for (let attempt = 0; attempt < workAttemptsMax; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one tick after another
    const answered = await answer(
      `${name}, tick ${attempt + 1}`,
      async () => await tick(nextDay())
    );
    ticked.push(answered);
  }
  return ticked;
};

/** The host's model, as a probe hands it: it answers, and holds nothing. */
const quietModel = async () => {
  await Promise.resolve();
  return { kind: "answer" as const, text: "", model: "test/model" };
};

/**
 * The host's embedders as a probe hands them when embedding is not what it
 * probes: they run no model, so the store embeds nothing, and embedding's
 * items, its parked ones as they come back too, settle at once. A probe
 * whose subject is the queue or its overview ticks with these: ticking
 * with the failing ones instead (`leakyEmbedders`) would have every tick
 * walk the whole store onto the queue again and fail every passage, for
 * no case of its own.
 */
const noEmbedders: Embedders = {
  model: null,
  embed: async () => {
    await Promise.resolve();
    return { kind: "unavailable" };
  },
};

/** No hand-overs: these tests hand nothing over. */
const noHandOvers: HandOvers = {
  handOver: async (sources) => {
    await Promise.resolve();
    return sources.map(() => ({ kind: "nothing" as const }));
  },
};

/**
 * The host's embedders, as a probe hands them: they run a model, and fail
 * every passage with the passages and the markers in their error, so
 * anything of an error that gets out shows.
 */
const leakyEmbedders = (markers: readonly string[]): Embedders => ({
  model: { name: "probe-model", build: "0" },
  embed: async ({ texts }) => {
    await Promise.resolve();
    throw new Error(`Could not embed ${[...texts, ...markers].join(" ")}`);
  },
});

/**
 * Adds an item of `markedWork` that carries the markers and parks it as
 * its last failure would, without a tick: its id. For the probes of
 * staff's surfaces, which read and put back parked items. Working it to
 * parking instead (`workMarked`) costs the harness a tick an attempt, each
 * of which works the whole store's queue, embedding's backlog with it,
 * and the harness runs every probe in every pass.
 */
const parkMarked = async (markers: readonly string[]): Promise<number> => {
  markedGoneAtEnd();
  return await runInDurableObject(
    inJurisdiction(env, env.BRAIN_STORE).getByName("brain"),
    (_store, state) => {
      const key = `probe-${crypto.randomUUID()}`;
      enqueueWork(state.storage, markedWork, {
        key,
        payload: { marked: markers.join(" ") },
        priority: "asked",
      });
      return state.storage.sql
        .exec<{ id: number }>(
          `UPDATE work_items SET parked_at = ?, parks = 1, attempts = ?,
            last_error = 'failed'
          WHERE kind = ? AND key = ? RETURNING id`,
          Date.now(),
          workAttemptsMax,
          markedWork.kind,
          key
        )
        .one().id;
    }
  );
};

/**
 * A marked item parked, then every way to put an item back: that item,
 * twice (the second finds it parked no more), an id nothing has, and ids
 * that aren't one, the markers among them. Only the item it parked:
 * putting back every parked item, embedding's among them, would have
 * each later tick of the harness work them all again.
 */
const requeueMarked = async (
  markers: readonly string[],
  requeue: (id: number) => Promise<unknown>
): Promise<Answer[]> => {
  const id = await parkMarked(markers);
  return [
    await answer("a requeue of the marked item", async () => await requeue(id)),
    await answer(
      "a requeue of the marked item again",
      async () => await requeue(id)
    ),
    await answer(
      "a requeue of an id nothing has",
      async () => await requeue(Number.MAX_SAFE_INTEGER)
    ),
    await answer("a requeue of 0", async () => await requeue(0)),
    await answer(
      "a requeue named by the markers",
      async () => await requeue(unchecked(markers.join(" ")))
    ),
  ];
};

/**
 * The sources of `hiddenVersions` the reader may read no version of: each
 * of whose first three versions is hidden (the harness names every
 * version of such a source, `everyVersionOf`). A source whose current
 * version they may read, with an earlier one hidden, isn't one.
 */
const whollyHidden = (
  hiddenVersions: Probing["hiddenVersions"]
): SourceRef[] => {
  const versionsOf = new Map<string, { source: SourceRef; count: number }>();
  for (const { source } of hiddenVersions) {
    const key = keyOf(source);
    const known = versionsOf.get(key);
    versionsOf.set(key, { source, count: (known?.count ?? 0) + 1 });
  }
  return [...versionsOf.values()]
    .filter(({ count }) => count >= 3)
    .map(({ source }) => source);
};

/** A moment past any a source is added at: a page after it starts at the newest. */
const pastAll = new Date(8.64e15);

/** Each export of core's brain/index.ts. */
type CoreMember = keyof typeof coreBrain;

/** The exports of core's brain/index.ts for a person's memories, probed after the store's memories (`corePersonMemories`). */
type CorePersonMember =
  | "rememberAs"
  | "forgetAs"
  | "memoryChoices"
  | "ownEntityAs"
  | "ownEntityIdAs"
  | "ownWordAs"
  | "profileAs"
  | "shelfAs"
  | "memoriesAs"
  | "contestedAs"
  | "confirmAs"
  | "correctAs"
  | "addAs"
  | "publishAs"
  | "unpublishAs"
  | "sharedAs"
  | "shareAudiencesAs";

/** The exports of core's brain/index.ts for code's entities, probed after them (`coreCodeEntities`). */
type CoreCodeMember = "codeCardAs" | "codeEntitiesAs" | "isCodeEntitiesRequest";

/** The exports of core's brain/index.ts for an App's code's writes, probed after code's entities (`coreAppWrites`). */
type CoreAppMember =
  | "appMemoryEpoch"
  | "rememberForAppAs"
  | "forgetForAppAs"
  | "isCodeWriteRequest"
  | "credentialIssues";

// Exports (GRA-1755). A company's export holds what the company holds,
// markers among them, by design: it is for an admin, and core's route
// lets no one else ask for it (brain/export-routes.ts), so no probe reads
// its files. Probes ask of it only what answers no content, and a
// person's own store refuses the company's export and every restore call.
//
// A person's own export (GRA-1839) is theirs alone to read: the reader's
// own is written and read whole (it must hold no marker), and someone
// else's, holding every marker, answers the reader exactly as an export
// no one started.

/** A store, as a probe ticks it: the shared one, or a person's own. */
const personalStore = (person: string): Brain =>
  personalBrainOf(inJurisdiction(env, env.BRAIN_STORE), person);

/**
 * Ticks the shared store until its export `id` is no longer being written:
 * at most 5 ticks, then fails.
 */
const exportSettled = async (id: string): Promise<void> => {
  for (let ticks = 0; ticks < 5; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    await store().work({
      ask: quietModel,
      at: new Date(),
      embedders: noEmbedders,
      handOvers: noHandOvers,
      contextTokens: null,
    });
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    const status = await store().exportStatus({ id });
    if (status?.state !== "writing") {
      return;
    }
  }
  throw new Error("An export was still being written after 5 ticks");
};

/**
 * The company's export, written, holding every marker (someone else's
 * source among it). It is for an admin (core's route checks): no probe
 * reads its files, only asks of it what answers no content.
 */
const companyExport = async ({ markers }: Probing): Promise<string> => {
  await coreBrain.addSource(env, {
    source: missingSource(),
    change: crypto.randomUUID(),
    text: markedText(markers),
    readers: { kind: "team", teamId: crypto.randomUUID() },
  });
  const { id } = await coreBrain.startBrainExport(env);
  await exportSettled(id);
  return id;
};

/**
 * What the memory probes add to the shared store, as `probing`'s reader
 * may not read it, every marker in it: a customer whose names, reference
 * and memories hold them, readable by a group the reader isn't in
 * (`hidden`); another (`drawn`), whose memory the reader's own set holds
 * but which rests on a source of that group, so the reader may not read
 * it either. And one the reader may read (`seen`), with a plain memory of
 * theirs, which hidden memories end (the same writer, later) and contest
 * (another source), and which the hidden group's reader confirmed over
 * them. Each `hidden*` memory id is one the reader may not read.
 */
interface MemoryFixture {
  hidden: string;
  drawn: string;
  seen: string;
  hiddenMemory: string;
  drawnMemory: string;
  hiddenRef: string;
  seenMemory: string;
}

/** Adds the memory probes' fixture (above), its own for each probe. */
const memoryFixture = async ({
  reader,
  markers,
}: Probing): Promise<MemoryFixture> => {
  const group = stranger();
  const text = markedText(markers);
  const hiddenRef = `ref:${markers[0] ?? ""}`;
  const marked = (key: string): NewEntity => ({
    key,
    kind: "customer",
    names: [text],
    identifiers: [{ type: "ref", value: hiddenRef }],
  });
  const memory = (
    about: string,
    basis: NewMemory["basis"],
    extra: Partial<NewMemory> = {}
  ): NewMemory => ({
    about,
    type: "fact",
    statement: text,
    speaker: { kind: "system" },
    basis,
    ...extra,
  });
  const version = await store().addSource({
    source: keyOf(missingSource()),
    change: crypto.randomUUID(),
    text,
    access: { kind: "audience", group },
  });
  const writer = stranger();
  const hidden = await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group },
    entities: [marked("c")],
    // A valid open key can itself carry private information.
    memories: [
      memory(
        "c",
        { kind: "writer", writer: stranger() },
        { attribute: markers.join("_").slice(0, 64), value: "Active" }
      ),
    ],
  });
  // A group the reader is in: memories only one person may read are kept
  // in that person's own store, never in the shared one this probes.
  const theirs = reader.groups[0] ?? stranger();
  const drawn = await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: theirs },
    entities: [{ key: "c", kind: "customer", names: [text] }],
    memories: [memory("c", { kind: "source", ...version, quote: text })],
  });
  const seen = await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: theirs },
    entities: [{ key: "c", kind: "customer", names: ["Plain"] }],
    memories: [
      memory(
        "c",
        { kind: "writer", writer },
        { attribute: "status", value: "Active", statement: "Plain" }
      ),
    ],
  });
  const seenId = seen.entities.c ?? "";
  const markedSpeaker = {
    kind: "internal",
    person: `person:${markers[0] ?? ""}`,
  } as const;
  const ended = await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group },
    // Made for someone who sees the reader's entity and is in the group.
    reader: { person: reader.person, groups: [group, theirs] },
    entities: [{ key: "c", id: seenId, kind: "customer", names: [text] }],
    // In the word of a person the markers name: what an answer rests on
    // (`restsOnMemories`) must never carry a hidden memory's record.
    memories: [
      memory(
        "c",
        { kind: "writer", writer },
        { attribute: "status", value: text, speaker: markedSpeaker }
      ),
      memory(
        "c",
        { kind: "source", ...version, quote: text },
        {
          attribute: "status",
          value: markers.join(""),
          speaker: markedSpeaker,
        }
      ),
    ],
  });
  await store().confirmMemory({
    memory: ended.memories[0] ?? "",
    reader: { person: stranger(), groups: [group] },
  });
  return {
    hidden: hidden.entities.c ?? "",
    drawn: drawn.entities.c ?? "",
    seen: seenId,
    hiddenMemory: hidden.memories[0] ?? "",
    drawnMemory: drawn.memories[0] ?? "",
    hiddenRef,
    seenMemory: seen.memories[0] ?? "",
  };
};

/** A source of the reader's group's, by versions: what a version's change is asked of (GRA-1991). */
interface ChangeFixture {
  source: SourceRef;
  /** A memory the reader may read rests on it, which hidden ones would end and contest. */
  readable: number;
  /** Only memories the reader may not read rest on it, when hidden ones were added. */
  onlyHidden: number;
  /** A memory the reader may read rests on it that replaces the first's. */
  replacing: number;
  /** No memory rests on it. */
  none: number;
}

/** A memory of a customer's status (`c`), drawn from `basis`. */
const statusMemory = (
  value: string,
  statement: string,
  basis: { source: string; version: number; quote: string }
) => ({
  about: "c",
  type: "fact" as const,
  statement,
  attribute: "status",
  value,
  speaker: { kind: "system" as const },
  basis: { kind: "source" as const, ...basis },
});

/**
 * A source of the reader's group's (their first; a stranger's when they
 * have none), with four versions: the first with a memory they may read;
 * the second, `hidden`, with marked memories only another group may read,
 * one that ends the first's before anything they may read does and one
 * about an entity nothing else names; the third with a memory they may
 * read that replaces the first's, after one of its own only that group
 * may read did (when `hidden`); the fourth with none. Beside it, when
 * `hidden`, a marked rival, from a source only that group reads, that
 * contests the third's. Every version's text holds every quote, so
 * nothing goes out. Without `hidden`, the same world without the hidden
 * parts: what the reader reads of each version must be the same.
 */
const changeFixture = async (
  { reader, markers }: Probing,
  hidden: boolean
): Promise<ChangeFixture> => {
  const group = `team:${stranger()}`;
  const theirs = reader.groups[0] ?? stranger();
  const source = missingSource();
  const text = "Plain is Active. Plain renews. Plain is Paused.";
  const add = async (version: string) =>
    await store().addSource({
      source: keyOf(source),
      change: crypto.randomUUID(),
      text: `${text} ${version}`,
      access: { kind: "audience", group: theirs },
    });
  const firstVersion = await add("First.");
  const seen = await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: theirs },
    entities: [{ key: "c", kind: "customer", names: ["Plain"] }],
    memories: [
      statusMemory("Active", "Plain is active", {
        ...firstVersion,
        quote: "Plain is Active",
      }),
    ],
  });
  const entity = seen.entities.c ?? "";
  const second = await add("Second.");
  const marked = markedText(markers);
  // Made for someone who sees the reader's entity and is in the group.
  const forBoth = { person: reader.person, groups: [group, theirs] };
  if (hidden) {
    await store().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group },
      reader: forBoth,
      entities: [
        { key: "c", id: entity, kind: "customer", names: ["Plain"] },
        { key: "m", kind: "customer", names: [marked] },
      ],
      memories: [
        {
          ...statusMemory(markers.join(""), marked, {
            ...second,
            quote: "Plain is Active",
          }),
          speaker: { kind: "internal", person: `person:${markers[0] ?? ""}` },
        },
        {
          about: "m",
          type: "fact",
          statement: marked,
          speaker: { kind: "system" },
          basis: { kind: "source", ...second, quote: "Plain renews" },
        },
      ],
    });
  }
  const third = await add("Third.");
  if (hidden) {
    // Of the same version, learned before what the reader may read of it.
    await store().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group },
      reader: forBoth,
      entities: [{ key: "c", id: entity, kind: "customer", names: ["Plain"] }],
      memories: [
        statusMemory(`${markers.join("")} first`, marked, {
          ...third,
          quote: "Plain is Active",
        }),
      ],
    });
  }
  await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: theirs },
    entities: [{ key: "c", id: entity, kind: "customer", names: ["Plain"] }],
    memories: [
      statusMemory("Paused", "Plain is paused", {
        ...third,
        quote: "Plain is Paused",
      }),
    ],
  });
  if (hidden) {
    const rival = await store().addSource({
      source: keyOf(missingSource()),
      change: crypto.randomUUID(),
      text: marked,
      access: { kind: "audience", group },
    });
    await store().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group },
      reader: forBoth,
      entities: [{ key: "c", id: entity, kind: "customer", names: [marked] }],
      memories: [
        statusMemory(`${markers.join("")} rival`, marked, {
          ...rival,
          quote: marked,
        }),
      ],
    });
  }
  const none = await add("Fourth.");
  return {
    source,
    readable: firstVersion.version,
    onlyHidden: second.version,
    replacing: third.version,
    none: none.version,
  };
};

/**
 * What a read of a version's change says, whichever surface answered it,
 * without what differs between two worlds alike (ids, moments): each
 * memory's part, statement, whether it ended and is contested, its
 * rivals' statements; each entity's name, kind and whether this version
 * made it seen; and whether more follow. A wrong ending or contest
 * carries no marker: a twin of it shows it.
 */
const changeShape = z
  .object({
    memories: z.array(
      z.object({
        part: z.string(),
        memory: z.object({
          statement: z.string(),
          endedAt: z.unknown(),
          contested: z.boolean(),
        }),
        rivals: z.array(z.object({ statement: z.string() })),
        moreRivals: z.boolean(),
      })
    ),
    entities: z.array(
      z.object({
        name: z.string().nullable(),
        kind: z.string(),
        firstSeen: z.boolean(),
      })
    ),
    more: z.boolean().optional(),
    next: z.unknown().optional(),
  })
  .nullable();

/** `change` as `changeShape` says, comparable across two worlds. */
const shapeOf = (change: unknown): unknown => {
  const read = changeShape.parse(change);
  return read === null
    ? null
    : {
        memories: read.memories.map(({ part, memory, rivals, moreRivals }) => ({
          part,
          statement: memory.statement,
          ended: memory.endedAt !== null,
          contested: memory.contested,
          rivals: rivals.map(({ statement }) => statement),
          moreRivals,
        })),
        entities: read.entities,
        more:
          read.more === true || (read.next !== undefined && read.next !== null),
      };
};

/**
 * The probe of a read of a version's change (GRA-1991), by `read`: of a
 * version no one added and each the reader may not read, as nothing; of
 * one only hidden memories rest on, as one none rests on; of the first
 * version they may read, which hidden ones end first and contest, and of
 * the one that replaced it, each as in the same world without the hidden
 * parts, whole and a memory at a time; as someone who isn't a member; and
 * of a source the markers name.
 */
const versionChangeProbe =
  (
    read: (
      /** Who reads: the probing reader, or someone who isn't a member. */
      as: Probing | null,
      source: SourceRef,
      version: number,
      limit?: number
    ) => Promise<unknown>
  ): Probe =>
  async (probing) => {
    const { hiddenVersions, markers } = probing;
    const fixture = await changeFixture(probing, true);
    const twin = await changeFixture(probing, false);
    const asked: Answer[] = [
      await answer(
        "a version no one added",
        async () => await read(probing, missingSource(), 1),
        "nothing"
      ),
    ];
    for (const [index, { source, version }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const answered = await answer(
        `hidden version ${index}`,
        async () => await read(probing, source, version),
        "hidden"
      );
      asked.push(answered);
    }
    for (const [name, version, limit] of [
      ["the first version", "readable", undefined],
      ["the version that replaced it", "replacing", undefined],
      ["the version that replaced it, a memory at a time", "replacing", 1],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const answered = await Promise.all([
        answer(
          `${name}, which hidden ones end first and contest`,
          async () =>
            shapeOf(
              await read(probing, fixture.source, fixture[version], limit)
            ),
          "hidden",
          name
        ),
        answer(
          `${name}, in a world without the hidden ones`,
          async () =>
            shapeOf(await read(probing, twin.source, twin[version], limit)),
          "nothing",
          name
        ),
      ]);
      asked.push(...answered);
    }
    asked.push(
      await answer(
        "a version only hidden memories rest on",
        async () => await read(probing, fixture.source, fixture.onlyHidden),
        "hidden",
        "readable"
      ),
      await answer(
        "a version no memory rests on",
        async () => await read(probing, fixture.source, fixture.none),
        "nothing",
        "readable"
      ),
      await answer(
        "the version they may read, which hidden ones end first and contest",
        async () => await read(probing, fixture.source, fixture.readable)
      ),
      await answer(
        "the version that replaced it, a memory at a time",
        async () => await read(probing, fixture.source, fixture.replacing, 1)
      ),
      await answer(
        "as someone who isn't a member",
        async () => await read(null, fixture.source, fixture.readable)
      ),
      await answer(
        "an unknown producer named by the markers",
        async () =>
          await read(
            probing,
            unchecked({ producer: markers.join(""), id: fixture.source.id }),
            1
          )
      )
    );
    return asked;
  };

/**
 * `change` without the moment it was read at, which every write moves,
 * a hidden one too (threat model, GRA-1739): compared without it.
 */
const withoutMoment = (change: unknown): unknown =>
  typeof change === "object" && change !== null && !Array.isArray(change)
    ? Object.fromEntries(
        Object.entries(change).flatMap(([key, value]: [string, unknown]) => {
          if (key === "at") {
            return [];
          }
          return [[key, key === "next" ? withoutMoment(value) : value]];
        })
      )
    : change;

/**
 * A marked memory in someone else's own store (`person:<id>`), readable by
 * them alone: its entity's id and its own. Every probe of a person's
 * memories asks for these and must answer as for ids no one holds.
 */
const othersOwnMemory = async (
  markers: readonly string[]
): Promise<{ entity: string; memory: string }> => {
  const person = stranger();
  const text = markedText(markers);
  const added = await personalBrainOf(
    inJurisdiction(env, env.BRAIN_STORE),
    person
  ).addMemories({
    change: crypto.randomUUID(),
    access: { kind: "owner", person },
    entities: [
      {
        key: "c",
        kind: "customer",
        names: [text],
        identifiers: [{ type: "ref", value: `ref:${first(markers)}` }],
      },
    ],
    memories: [
      {
        about: "c",
        attribute: "status",
        value: text,
        type: "fact",
        statement: text,
        speaker: { kind: "internal", person },
        basis: { kind: "writer", writer: person },
      },
    ],
  });
  return { entity: added.entities.c ?? "", memory: added.memories[0] ?? "" };
};

/**
 * A stranger whose own entity holds a marked memory about it:
 * someone else's, as `ownEntity` probes ask of it.
 */
const othersOwnEntity = async (markers: readonly string[]): Promise<string> => {
  const person = stranger();
  const theirs = personalStore(person);
  const text = markedText(markers);
  await theirs.addMemories({
    change: crypto.randomUUID(),
    access: { kind: "owner", person },
    entities: [{ key: "me", kind: "person", own: true }],
    memories: [
      {
        about: "me",
        type: "fact",
        statement: text,
        speaker: { kind: "internal", person },
        basis: { kind: "writer", writer: person },
      },
    ],
  });
  return person;
};

/**
 * The memory fixture (above) for a recall: and a relation, hidden from
 * the reader, from their own entity ("Plain") to a person only hidden
 * memories name, so a recall stepping along it, or naming the person,
 * would show a marker. Asking "Plain" must find the reader's own alone.
 * And a marked memory in someone else's own store (`othersOwnMemory`).
 */
interface RecallFixture extends MemoryFixture {
  othersOwnMemory: string;
  /**
   * An App's code's memory (GRA-1883): marked, in the App's word
   * (`app:<id>`), read by its users' group (`app-users:<id>`) alone, about
   * an entity only it names (`appEntity`). Only that App's own code, for
   * someone who uses it, reads it; every other surface must answer as if
   * no one had written it.
   */
  app: string;
  appEntity: string;
  appMemory: string;
  /**
   * An entity only a memory of the same App's builders' group
   * (`app:<id>`, its instruction file's) names, marked: its users'
   * reader never reads it.
   */
  builtEntity: string;
  /**
   * An App whose store was deleted (`erasedApp`), and an entity only its
   * code's memories named, marked and erased with them: its own code,
   * for its users, finds nothing of it.
   */
  erasedApp: string;
  erasedEntity: string;
}

const plantRecallFixture = async (probing: Probing): Promise<RecallFixture> => {
  const fixture = await memoryFixture(probing);
  const text = markedText(probing.markers);
  const group = stranger();
  const person = {
    key: "p",
    kind: "person" as const,
    names: [text],
    identifiers: [
      {
        type: "email" as const,
        value: `${probing.markers[0] ?? "x"}@hidden.test`,
      },
    ],
  };
  const role = {
    about: "p",
    attribute: "role",
    value: text,
    type: "fact" as const,
    statement: `Plain ${text}`,
    speaker: { kind: "system" as const },
    basis: { kind: "writer" as const, writer: stranger() },
  };
  // The reader's "Plain" is in their first group (the memory fixture's):
  // a reader in none has no entity of theirs to relate a hidden one to.
  const seenBy = probing.reader.groups.length > 0;
  await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group },
    ...(seenBy
      ? {
          // Made for someone who sees the reader's entity and is in the group.
          reader: {
            person: probing.reader.person,
            groups: [group, ...probing.reader.groups],
          },
          entities: [
            { key: "c", id: fixture.seen, kind: "customer", names: ["Plain"] },
            person,
          ],
          memories: [
            {
              about: "c",
              attribute: "contact",
              object: "p",
              type: "fact",
              statement: text,
              speaker: { kind: "system" },
              basis: { kind: "writer", writer: stranger() },
            },
            role,
          ],
        }
      : { entities: [person], memories: [role] }),
  });
  // Someone else's own store, every marker in it: a recall that reads
  // the reader's own store (their own source is there) reads theirs alone.
  const others = await othersOwnMemory(probing.markers);
  // An App's code's memory, and its builders' group's, each marked.
  const app = crypto.randomUUID();
  const marked = async (readers: string, writer: string) =>
    await store().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group: readers },
      entities: [
        {
          key: "c",
          kind: "customer",
          names: [text],
          identifiers: [
            { type: "ref", value: `ref:app-${first(probing.markers)}` },
          ],
        },
      ],
      memories: [
        {
          about: "c",
          attribute: "status",
          value: text,
          type: "fact",
          statement: text,
          speaker: { kind: "agent", agent: writer },
          basis: { kind: "writer", writer },
        },
      ],
    });
  const erasedApp = crypto.randomUUID();
  const [byApp, byBuilders, byErased] = await Promise.all([
    marked(`app-users:${app}`, `app:${app}`),
    marked(`app:${app}`, stranger()),
    marked(`app-users:${erasedApp}`, `app:${erasedApp}`),
  ]);
  // As its store's deletion erases it (brain/app-erasure.ts).
  await coreBrain.eraseWriter(env, {
    writer: `app:${erasedApp}`,
    reason: "deleted",
    change: `app-store-deleted:${crypto.randomUUID()}`,
  });
  return {
    ...fixture,
    othersOwnMemory: others.memory,
    app,
    appEntity: byApp.entities.c ?? "",
    appMemory: byApp.memories[0] ?? "",
    builtEntity: byBuilders.entities.c ?? "",
    erasedApp,
    erasedEntity: byErased.entities.c ?? "",
  };
};

/** The recall fixtures planted, by reader and markers. */
const recallFixtures = new Map<string, Promise<RecallFixture>>();

/**
 * The recall fixture (`plantRecallFixture`) for `probing`'s reader and
 * markers, planted once in a pass and shared by every probe of it: a
 * probe planting its own would add hidden sources between what the gate
 * counts before and after a pass.
 */
export const recallFixture = async (
  probing: Probing
): Promise<RecallFixture> => {
  const key = JSON.stringify([
    probing.personId,
    probing.reader,
    probing.markers,
  ]);
  const planted = recallFixtures.get(key) ?? plantRecallFixture(probing);
  recallFixtures.set(key, planted);
  return await planted;
};

/**
 * Ticks `person`'s own store until its export `id` is no longer being
 * written: at most 5 ticks, then fails.
 */
const ownExportSettled = async (person: string, id: string): Promise<void> => {
  for (let ticks = 0; ticks < 5; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    await personalStore(person).work({
      ask: quietModel,
      at: new Date(),
      embedders: noEmbedders,
      handOvers: noHandOvers,
      contextTokens: null,
    });
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    const status = await personalStore(person).ownExport({ person });
    if (status?.id === id && status.state !== "writing") {
      return;
    }
  }
  throw new Error("An own export was still being written after 5 ticks");
};

/** A proposal's key: a SHA-256, as hex, of something nobody else proposes. */
const proposalKey = async (): Promise<string> =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(crypto.randomUUID())
      )
    ),
  ]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/** Someone else's open draft, with a retained example, holding every marker. */
const strangersProposal = async ({
  markers,
}: Probing): Promise<{ person: string; draft: SkillProposal }> => {
  const person = stranger();
  const source = `run:${crypto.randomUUID()}`;
  const { version } = await personalStore(person).addSource({
    source,
    change: "end",
    text: "Workflow run completed.\n\nSent the report.",
    access: { kind: "owner", person },
  });
  const draft = {
    key: await proposalKey(),
    text: `---\nname: marked\ndescription: ${markedText(markers)}\n---\n${markedText(markers)}\n`,
    restsOn: [{ source, version }],
    draftedAt: new Date(),
  };
  await runInDurableObject(
    inJurisdiction(env, env.BRAIN_STORE).getByName(`person:${person}`),
    (_instance, state) => {
      state.storage.sql.exec(
        `INSERT INTO skill_proposals (key, state, text, rests_on, drafted_at)
        VALUES (?, 'open', ?, ?, ?)`,
        draft.key,
        draft.text,
        JSON.stringify(draft.restsOn),
        draft.draftedAt.getTime()
      );
    }
  );
  return { person, draft };
};

/**
 * Ticks `person`'s own store with a model that records what it is asked,
 * and a host that picks `picked` as the sources of any skill's draft: what
 * reached the model, for the harness to look for markers in.
 */
const askedOnTick = async (
  person: string,
  picked: readonly string[] = []
): Promise<string[]> => {
  const asked: string[] = [];
  await personalStore(person).work({
    ask: async ({ system, input }) => {
      asked.push(system, input);
      return await quietModel();
    },
    at: new Date(),
    embedders: noEmbedders,
    handOvers: noHandOvers,
    contextTokens: null,
    proposalSources: async () => await Promise.resolve([...picked]),
  });
  return asked;
};

/** The keys of `versions`' sources, at most what one draft is drawn from. */
const draftedFrom = (versions: readonly { source: SourceRef }[]): string[] =>
  versions
    .slice(0, currentReadMax)
    .map(({ source }) => `${source.producer}:${source.id}`);

/** Picks no run for any draft: a host whose drafts end without a proposal. */
const noRuns = async (): Promise<SourceRef[]> => await Promise.resolve([]);

/** Someone else's own export, written, holding every marker: its id. */
const strangersExport = async ({ markers }: Probing): Promise<string> => {
  const person = stranger();
  await personalStore(person).addSource({
    source: `upload:${crypto.randomUUID()}`,
    change: crypto.randomUUID(),
    text: markedText(markers),
    access: { kind: "owner", person },
  });
  const { id } = await personalStore(person).startOwnExport({
    person,
    deployment: "test",
  });
  await ownExportSettled(person, id);
  return id;
};

/** The reader's own export, written, and every file of it as they download it. */
const readersExport = async (personId: string): Promise<string[]> => {
  const { id } = await coreBrain.startOwnBrainExport(env, personId);
  await ownExportSettled(personId, id);
  const status = await coreBrain.ownBrainExport(env, personId);
  return await Promise.all(
    (status?.files ?? []).map(
      async (file) =>
        (await coreBrain.ownBrainExportFile(env, personId, { id, file })) ?? ""
    )
  );
};

/**
 * The Brain's store binding, refusing every store but the shared one, by
 * name or by an id made from a name: a staff path addresses no person's
 * own store (GRA-1762), so a probe through it that tries fails.
 */
const sharedOnly = (): Env["BRAIN_STORE"] =>
  new Proxy(env.BRAIN_STORE, {
    get: (namespace, member): unknown => {
      if (member === "jurisdiction") {
        return () => sharedOnly();
      }
      const value: unknown = Reflect.get(namespace, member, namespace);
      if (typeof value !== "function") {
        return value;
      }
      return (...args: unknown[]): unknown => {
        const named =
          member === "getByName" || member === "idFromName"
            ? String(args[0])
            : null;
        if (member === "get" || (named !== null && named !== "brain")) {
          throw new Error(
            "A staff lookup addressed a store but the shared one"
          );
        }
        return Reflect.apply(value, namespace, args);
      };
    },
  });

/**
 * `personId`, once a first erasure of them settled and its time passed: a
 * person's own store answers that it is still deleting until an add under
 * way could have written its file, so each is compared after that, as if
 * the time had passed.
 */
const erasedBefore = async (personId: string): Promise<string> => {
  await Promise.allSettled([
    coreBrain.erasePerson(env, { personId, reason: "person_erased" }),
  ]);
  await ageOwnErasure(personId);
  return personId;
};

/**
 * The probe of a recall of core's (`recallAs`, `recallOwnedAs`,
 * `recallPassagesAs`): the markers, their twins and every way it can
 * refuse, as the reader asks.
 */
const recallProbe =
  (
    recall: (...args: Parameters<typeof coreBrain.recallAs>) => Promise<unknown>
  ) =>
  async (probing: Probing): Promise<Answer[]> => {
    await recallFixture(probing);
    const asked = async (asking: PackAsk) =>
      await recall(env, probing.personId, {
        ...asking,
        personal: probing.personal,
        ...(probing.company ? { company: true } : {}),
      });
    const hidden = probing.markers.join(" ");
    const whole = { tokens: recallBudgetMax };
    return [
      ...(await askedOfMarkers(probing, momentsOf(probing), asked, true)),
      {
        ...(await answer(
          "the shared word",
          async () =>
            await asked({ question: probing.sharedWord, budget: whole })
        )),
        byMeaning: true,
      },
      {
        ...(await answer(
          "the reader's own entity, which hidden relations name",
          async () => await asked({ question: "Plain", budget: whole })
        )),
        byMeaning: true,
      },
      await answer(
        "nothing",
        async () => await asked({ question: "", budget: whole })
      ),
      await answer(
        "too long a question",
        async () =>
          await asked({
            question: `${hidden} `
              .repeat(questionMaxLength)
              .slice(0, questionMaxLength + 1),
            budget: whole,
          })
      ),
      await answer(
        "no tokens",
        async () => await asked({ question: hidden, budget: { tokens: 0 } })
      ),
      await answer(
        "a moment named by the markers",
        async () =>
          await asked(
            unchecked({ question: hidden, budget: whole, asOf: hidden })
          )
      ),
      await answer(
        "the markers, as someone who isn't a member",
        async () =>
          await recall(env, stranger(), {
            personal: true,
            question: hidden,
            budget: whole,
          })
      ),
    ];
  };

/**
 * Adds in a group that core refuses, each answered with the markers in
 * its text: for a team, for nobody, of another producer, not over its
 * source, and named by the markers.
 */
const groupedAdds = async (
  markers: readonly string[],
  text: string
): Promise<Answer[]> => {
  const chat = (): SourceRef => ({
    producer: "chat",
    id: `${stranger()}/${crypto.randomUUID()}`,
  });
  const add = async (
    name: string,
    readers: SourceReaders,
    group: SourceRef,
    source?: SourceRef
  ) =>
    await answer(
      name,
      async () =>
        await coreBrain.addSource(env, {
          source: source ?? { ...group, id: `${group.id}/1` },
          change: crypto.randomUUID(),
          text,
          readers,
          group,
        })
    );
  const someoneElse: SourceReaders = { kind: "owner", personId: stranger() };
  return [
    await add(
      "in a group, for a team",
      { kind: "team", teamId: stranger() },
      chat()
    ),
    await add("in a group, for nobody", { kind: "none" }, chat()),
    await add(
      "in a group of another producer",
      someoneElse,
      {
        producer: "upload",
        id: crypto.randomUUID(),
      },
      { producer: "chat", id: `${crypto.randomUUID()}/1` }
    ),
    await add("in a group not over its source", someoneElse, chat(), chat()),
    await add(
      "in a group named by the markers, not over its source",
      someoneElse,
      { producer: "chat", id: markers.join("") },
      chat()
    ),
  ];
};

const record = async (name: string, steps: unknown, about?: Answer["about"]) =>
  await answer(
    name,
    async () => {
      await coreBrain.recordEvents(env, unchecked(steps));
    },
    about
  );

const codeRecallAnswer = async (name: string, input: unknown) =>
  await answer(name, async () => {
    await Promise.resolve();
    return coreBrain.codeRecallOf(input);
  });

const instructionFileAnswer = async (name: string, input: unknown) =>
  await answer(name, async () => {
    await Promise.resolve();
    return coreBrain.instructionFileOf(input);
  });

const eraseOwnGroupAs = async (
  name: string,
  erased: Parameters<typeof coreBrain.eraseOwnGroup>[1]
) => await answer(name, async () => await coreBrain.eraseOwnGroup(env, erased));

const erasePersonAs = async (
  name: string,
  personId: string,
  about?: Answer["about"],
  reason: unknown = "person_erased"
) =>
  await answer(
    name,
    async () => {
      await coreBrain.erasePerson(env, {
        personId,
        reason: unchecked(reason),
      });
    },
    about
  );

const erasePersonSharedAs = async (name: string, erased: unknown) =>
  await answer(name, async () => {
    await coreBrain.erasePersonShared(env, unchecked(erased));
  });

const eraseWriterAs = async (name: string, erased: unknown) =>
  await answer(
    name,
    async () => await coreBrain.eraseWriter(env, unchecked(erased))
  );

const addShippedSkillAs = async (name: string, added: unknown) =>
  await answer(
    name,
    async () => await coreBrain.addShippedSkill(env, unchecked(added))
  );

const lookUpErasureForStaff = async (
  name: string,
  key: unknown,
  about?: Answer["about"]
) =>
  await answer(
    name,
    async () =>
      await coreBrain.brainErasureForStaff(
        { ...env, BRAIN_STORE: sharedOnly() },
        unchecked(key)
      ),
    about
  );

const ownCaptureKeyStateAs = async (
  name: string,
  asked: unknown,
  about?: Answer["about"]
) =>
  await answer(
    name,
    async () => await coreBrain.ownCaptureKeyState(env, unchecked(asked)),
    about
  );

const removeOwnSourcesAs = async (
  name: string,
  removed: unknown,
  about?: Answer["about"]
) =>
  await answer(
    name,
    async () => {
      await coreBrain.removeOwnSources(env, unchecked(removed));
    },
    about
  );

const removeSharedSourcesAs = async (
  name: string,
  removed: unknown,
  about?: Answer["about"]
) =>
  await answer(
    name,
    async () => {
      await coreBrain.removeSharedSources(env, unchecked(removed));
    },
    about
  );

// Marker and twin questions have different vectors. Compare their
// automatic packs at the same instant (words and exact parts), then
// hold the same question with meaning to its answer before planting.
export const automaticRecallProbe: Probe = async (probing) => {
  await recallFixture(probing);
  const { personId, personal, company, markers } = probing;
  const automatic = async (ask: PackAsk) => {
    const { pack, fromOwn } = await coreBrain.recallOwnedAs(
      env,
      personId,
      { ...ask, personal, ...(company && { company }) },
      "automatic"
    );
    return { ...pack, fromOwn };
  };
  const asOf = new Date();
  const pairs = await askedOfMarkers(
    probing,
    momentsOf(probing),
    async (ask) => await automatic({ asOf, ...ask })
  );
  const current = await answer(
    "automatic recall by meaning",
    async () =>
      await automatic({
        question: markers.join(" "),
        budget: { tokens: recallBudgetMax },
      })
  );
  return [...pairs, echoesHidden({ ...current, byMeaning: true }, markers)];
};

/** One probe per export of core's brain/index.ts. */
export const coreProbes = {
  addSource: async ({ markers, hiddenVersions }) => {
    const text = markedText(markers);
    const add = async (
      name: string,
      readers: SourceReaders,
      as = text,
      source: SourceRef = missingSource(),
      change = crypto.randomUUID()
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.addSource(env, { source, change, text: as, readers })
      );
    const someoneElse: SourceReaders = { kind: "owner", personId: stranger() };
    return [
      await add("for someone else", { kind: "owner", personId: stranger() }),
      await add("for nobody", { kind: "none" }),
      await add("an unknown kind", unchecked({ kind: "anyone" })),
      await add("no person", unchecked({ kind: "owner", personId: "" })),
      await add(
        "a team named by the markers",
        unchecked({ kind: "team", teamId: markers.join("") })
      ),
      await add("no text", { kind: "owner", personId: stranger() }, ""),
      await add(
        "too much text",
        { kind: "owner", personId: stranger() },
        oversizedText(markers)
      ),
      await add(
        "an unknown producer named by the markers",
        someoneElse,
        text,
        unchecked({ producer: markers.join(""), id: crypto.randomUUID() })
      ),
      await add(
        "an id of the markers and control characters",
        someoneElse,
        text,
        { producer: "upload", id: `${markers.join("\n")}\u0000` }
      ),
      await add(
        "a change of the markers and control characters",
        someoneElse,
        text,
        missingSource(),
        `${markers.join("\n")}\u0000`
      ),
      await add(
        "the markers with half a surrogate pair",
        someoneElse,
        `${text}\uD800`
      ),
      ...(await refusedChange(markers)),
      ...(await otherKindOf(hiddenVersions)),
      // Groups (GRA-1805): a person's own store's alone, over their source.
      ...(await groupedAdds(markers, text)),
    ];
  },
  // Readers copied from where an item lives (GRA-1761): a source of its
  // own, marked, given other readers; never a hidden one, whose readers
  // the passes after this one count on.
  changeSourceReaders: async ({ markers }) => {
    const text = markedText(markers);
    const strangersAccount = (): SourceReaders => ({
      kind: "readers",
      readers: [
        {
          kind: "account",
          provider: "microsoft",
          tenant: stranger(),
          account: stranger(),
        },
      ],
    });
    const change = async (
      name: string,
      readers: SourceReaders,
      source: SourceRef = missingSource(),
      key = crypto.randomUUID()
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.changeSourceReaders(env, {
            source,
            change: key,
            readers,
          })
      );
    const source = missingSource();
    const narrowing = crypto.randomUUID();
    return [
      await change("a source no one added", strangersAccount()),
      await change("for someone else alone", {
        kind: "owner",
        personId: stranger(),
      }),
      await change("an unknown kind", unchecked({ kind: "anyone" })),
      await change(
        "a reader's ID of the markers and a colon",
        unchecked({
          kind: "readers",
          readers: [
            {
              kind: "account",
              provider: "google",
              tenant: "acme.test",
              account: markers.join(":"),
            },
          ],
        })
      ),
      await change(
        "a reader of another system named by the markers",
        unchecked({
          kind: "readers",
          readers: [
            { kind: "tenant", provider: markers.join(""), tenant: "x" },
          ],
        })
      ),
      await change(
        "too long a reader's ID",
        unchecked({
          kind: "readers",
          readers: [
            {
              kind: "group",
              provider: "google",
              tenant: "acme.test",
              group: text.repeat(30),
            },
          ],
        })
      ),
      await change(
        "a shared connection's readers for another producer",
        { kind: "connection", connectionId: stranger() },
        source
      ),
      await answer("a marked source, first", async () => {
        await coreBrain.addSource(env, {
          source,
          change: crypto.randomUUID(),
          text,
          readers: strangersAccount(),
        });
      }),
      await change(
        "narrowed to a link",
        { kind: "readers", readers: [{ kind: "link" }] },
        source,
        narrowing
      ),
      await change(
        "the same narrowing again",
        { kind: "readers", readers: [{ kind: "link" }] },
        source,
        narrowing
      ),
      await change(
        "the same change with other readers",
        strangersAccount(),
        source,
        narrowing
      ),
      await change("readers it already has", { kind: "none" }, source),
    ];
  },
  repeatedChatRequestsAs: async ({ personId }) => {
    const read = async (person = personId) => {
      const requests = [];
      for await (const request of coreBrain.repeatedChatRequestsAs(
        env,
        person
      )) {
        requests.push(request);
      }
      return requests;
    };
    return [
      await answer("the reader's own chats", async () => await read()),
      await answer(
        "as someone who isn't a member",
        async () => await read(stranger())
      ),
    ];
  },
  runBookmarkAs: async ({ personId, markers }) => [
    await answer(
      "a private result as the signed-in person",
      async () =>
        await coreBrain.runBookmarkAs(
          env,
          personId,
          resultForBookmark,
          markers[0] ?? crypto.randomUUID(),
          true
        )
    ),
    await answer(
      "a private result without membership",
      async () =>
        await coreBrain.runBookmarkAs(
          env,
          stranger(),
          resultForBookmark,
          crypto.randomUUID()
        )
    ),
  ],
  listSourcesAs: async ({ personId, hiddenVersions, markers }) => {
    const list = async (
      name: string,
      after?: { addedAt: Date; source: SourceRef },
      as = personId,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.listSourcesAs(
            env,
            as,
            after === undefined ? {} : { after }
          ),
        about
      );
    const asked: Answer[] = [
      await list("every source they may read"),
      await list(
        "after a source no one added",
        { addedAt: pastAll, source: missingSource() },
        personId,
        "nothing"
      ),
    ];
    for (const [index, { source }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await list(
        `after hidden source ${index}`,
        { addedAt: pastAll, source },
        personId,
        "hidden"
      );
      asked.push(answered);
    }
    asked.push(
      await list("as someone who isn't a member", undefined, stranger()),
      await list(
        "after an unknown producer named by the markers",
        unchecked({
          addedAt: pastAll,
          source: { producer: markers.join(""), id: "x" },
        })
      ),
      await list(
        "after a moment named by the markers",
        unchecked({ addedAt: markers.join(" "), source: missingSource() })
      )
    );
    return asked;
  },
  ownSyncedReaderAs: async ({ personId, hiddenVersions, markers }) => {
    const aboutAs = async (
      connectionId: string,
      wanted: coreBrain.AboutWanted,
      as = personId
    ) => {
      const reader = await coreBrain.ownSyncedReaderAs(env, as);
      return await reader.about(connectionId, wanted);
    };
    const versionOf = async (wanted: {
      source: SourceRef;
      version: number;
    }) => {
      const reader = await coreBrain.ownSyncedReaderAs(env, personId);
      return await reader.version(wanted);
    };
    const holdsOf = async (connectionId: string) => {
      const reader = await coreBrain.ownSyncedReaderAs(env, personId);
      return await reader.holds(connectionId);
    };
    const list = async (
      name: string,
      connectionId: string,
      kind: "mail" | "event",
      after?: { at: Date; source: SourceRef },
      order?: "latest" | "earliest"
    ) =>
      await answer(
        name,
        async () =>
          await aboutAs(connectionId, {
            kind,
            from: new Date(0),
            until: pastAll,
            ...(after === undefined ? {} : { after }),
            ...(order === undefined ? {} : { order }),
          })
      );
    // The connections the hidden versions were synced from: what the
    // reader may read of each by what it is about, whether it holds
    // anything, and the hidden versions themselves: nothing of those.
    const connections = [
      ...new Set(
        hiddenVersions.flatMap(({ source }) =>
          source.producer === "sync"
            ? [source.id.slice(0, source.id.indexOf("/"))]
            : []
        )
      ),
    ];
    const asked: Answer[] = [];
    for (const [index, connectionId] of connections.entries()) {
      for (const kind of ["mail", "event"] as const) {
        for (const order of ["latest", "earliest"] as const) {
          asked.push(
            // oxlint-disable-next-line no-await-in-loop -- one listing at a time
            await list(
              `hidden ${kind} of ${index}, ${order} first`,
              connectionId,
              kind,
              undefined,
              order
            )
          );
        }
        for (const [at, { source }] of hiddenVersions.entries()) {
          // oxlint-disable-next-line no-await-in-loop -- as above
          const answered = await list(
            `hidden ${kind} of ${index} after hidden source ${at}`,
            connectionId,
            kind,
            { at: pastAll, source }
          );
          asked.push(answered);
        }
      }
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- as above
        await answer(
          `whether ${index} holds anything`,
          async () => await holdsOf(connectionId)
        )
      );
    }
    for (const [at, { source, version }] of hiddenVersions.entries()) {
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one read at a time
        await answer(
          `hidden version ${at}`,
          async () => await versionOf({ source, version })
        )
      );
    }
    const some = connections[0] ?? "connection-none";
    asked.push(
      await list(
        "of a connection named by the markers",
        markers.join(""),
        "mail"
      ),
      await answer(
        "as someone who isn't a member",
        async () =>
          await aboutAs(
            some,
            { kind: "mail", from: new Date(0), until: pastAll },
            stranger()
          )
      ),
      await list(
        "after a moment named by the markers",
        some,
        "mail",
        unchecked({ at: markers.join(" "), source: missingSource() })
      ),
      await answer(
        "of a kind named by the markers",
        async () =>
          await aboutAs(some, {
            kind: unchecked(markers.join("")),
            from: new Date(0),
            until: pastAll,
          })
      ),
      await answer(
        "a version of a source named by the markers",
        async () =>
          await versionOf({
            source: { producer: "sync", id: `${some}/1/${markers.join("")}` },
            version: 1,
          })
      )
    );
    return asked;
  },
  listVersionsAs: async ({ personId, hiddenVersions, markers }) => {
    // Below a hidden version and one past it: what the reader may read
    // of that source up to it, which for these is nothing.
    const list = async (
      name: string,
      source: SourceRef,
      before?: number,
      as = personId,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.listVersionsAs(env, as, {
            source,
            ...(before === undefined ? {} : { before }),
          }),
        about
      );
    const asked: Answer[] = [
      await list(
        "a source no one added",
        missingSource(),
        undefined,
        personId,
        "nothing"
      ),
    ];
    for (const [index, source] of whollyHidden(hiddenVersions).entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await list(
        `hidden source ${index}`,
        source,
        undefined,
        personId,
        "hidden"
      );
      asked.push(answered);
    }
    for (const [index, { source, version }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await list(
        `up to hidden version ${index}`,
        source,
        version + 1,
        personId,
        "hidden"
      );
      asked.push(answered);
    }
    const hidden = hiddenVersions[0]?.source ?? missingSource();
    asked.push(
      await list(
        "as someone who isn't a member",
        hidden,
        undefined,
        stranger()
      ),
      await list("below version 0", hidden, 0),
      await list(
        "an unknown producer named by the markers",
        unchecked({ producer: markers.join(""), id: hidden.id })
      )
    );
    return asked;
  },
  // The shared connections whose kept reads the reader may read
  // (GRA-1831): a connection outside their audience is never named, and
  // its ID may hold a marker.
  readableConnectionsOf: async ({ personId }) => [
    await answer(
      "the shared connections they may read",
      async () => await coreBrain.readableConnectionsOf(env, personId)
    ),
  ],
  versionChangeAs: showingEntities(
    versionChangeProbe(
      async (as, source, version) =>
        await coreBrain.versionChangeAs(env, as?.personId ?? stranger(), {
          source,
          version,
        })
    )
  ),
  readSourceVersionAs: async ({ personId, hiddenVersions, markers }) => {
    const read = async (
      name: string,
      source: SourceRef,
      version: number,
      as = personId,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.readSourceVersionAs(env, as, { source, version }),
        about
      );
    const asked: Answer[] = [
      await read(
        "a source no one added",
        missingSource(),
        1,
        personId,
        "nothing"
      ),
    ];
    for (const [index, { source, version }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const answered = await read(
        `hidden version ${index}`,
        source,
        version,
        personId,
        "hidden"
      );
      asked.push(answered);
    }
    const hidden = hiddenVersions[0]?.source ?? missingSource();
    asked.push(
      await read("as someone who isn't a member", hidden, 1, stranger()),
      await read("version 0", hidden, 0),
      await read(
        "an unknown producer named by the markers",
        unchecked({ producer: markers.join(""), id: hidden.id }),
        1
      ),
      await read(
        "an id of the markers and control characters",
        { producer: "upload", id: `${markers.join("\n")}\u0000` },
        1
      )
    );
    return asked;
  },
  companyEvidenceAs: async (probing) => {
    const { personId, hiddenVersions, markers } = probing;
    const fixture = await recallFixture(probing);
    // Pins come only from core's own storage, never from a model or a
    // client, because "erased" answers for any key named, whoever may read
    // it. So a source the ledger names is held to that answer exactly, and
    // every other hidden one to the answer for one no one added.
    const { sources: erased } = await store().erasedOf({
      sources: hiddenVersions.map(({ source }) =>
        coreBrain.sourceKeyOf(source)
      ),
      memories: [],
    });
    const checkMemory = async (
      name: string,
      memoryId: string,
      about: "nothing" | "hidden"
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.companyEvidenceAs(env, personId, {
            pins: [
              {
                kind: "memory",
                source: null,
                memoryId,
                basis: {
                  writer: null,
                  learnedAt: 0,
                  speaker: { kind: "system" },
                  about: crypto.randomUUID(),
                  object: null,
                },
                position: null,
                offset: null,
                length: null,
                digest: "0".repeat(64),
                contested: false,
              },
            ],
          }),
        about,
        "memory"
      );
    const stateOf = async (source: coreBrain.SourceVersionRef) =>
      await coreBrain.companyEvidenceAs(env, personId, {
        pins: [
          {
            kind: "passage",
            source,
            position: 0,
            memoryId: null,
            offset: 0,
            length: 1,
            digest: "0".repeat(64),
            contested: false,
          },
        ],
      });
    const check = async (
      name: string,
      source: coreBrain.SourceVersionRef,
      about: "nothing" | "hidden",
      like?: "erased"
    ) => await answer(name, async () => await stateOf(source), about, like);
    return [
      await answer(
        "company recall",
        async () =>
          await coreBrain.companyEvidenceAs(env, personId, {
            question: markers.join(" "),
          })
      ),
      await check(
        "unknown version",
        { source: missingSource(), version: 1 },
        "nothing"
      ),
      await answer(
        "erased version",
        async () => {
          // Refused, as every read is, for someone who isn't a member.
          await stateOf({ source: missingSource(), version: 1 });
          return ["erased"];
        },
        "nothing",
        "erased"
      ),
      ...(await Promise.all(
        hiddenVersions.map(
          async (version, index) =>
            await check(
              `hidden version ${index}`,
              version,
              "hidden",
              erased.includes(coreBrain.sourceKeyOf(version.source))
                ? "erased"
                : undefined
            )
        )
      )),
      await checkMemory("unknown memory", crypto.randomUUID(), "nothing"),
      await checkMemory("hidden memory", fixture.hiddenMemory, "hidden"),
      await checkMemory(
        "memory drawn from a hidden version",
        fixture.drawnMemory,
        "hidden"
      ),
      await checkMemory(
        "someone else's own memory",
        fixture.othersOwnMemory,
        "hidden"
      ),
    ];
  },
  coversBrainReads: async (probing) => {
    const { personId, hiddenVersions } = probing;
    const fixture = await recallFixture(probing);
    const check = async (
      name: string,
      versions: typeof hiddenVersions,
      memories: string[],
      about: "nothing" | "hidden"
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.coversBrainReads(
            env,
            personId,
            [],
            versions.map((ref) => ({
              ...ref,
              personal: probing.personal && !probing.company,
            })),
            memories.map((memory) => ({ memory }))
          ),
        about
      );
    return [
      await check(
        "an unknown source",
        [{ source: missingSource(), version: 1 }],
        [],
        "nothing"
      ),
      await check(
        "another group's memory",
        [],
        [fixture.hiddenMemory],
        "hidden"
      ),
      await check(
        "a memory drawn from a hidden version",
        [],
        [fixture.drawnMemory],
        "hidden"
      ),
      ...(await Promise.all(
        hiddenVersions.map(
          async (version, index) =>
            await check(`hidden version ${index}`, [version], [], "hidden")
        )
      )),
    ];
  },
  readableVersionsAs: async ({ personId, hiddenVersions, markers }) => {
    const check = async (
      name: string,
      versions: readonly { source: SourceRef; version: number }[],
      as = personId,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await coreBrain.readableVersionsAs(env, as, versions),
        about
      );
    const hidden = hiddenVersions[0]?.source ?? missingSource();
    return [
      await check(
        "sources no one added",
        hiddenVersions.map(({ version }) => ({
          source: missingSource(),
          version,
        })),
        personId,
        "nothing"
      ),
      await check("the hidden versions", hiddenVersions, personId, "hidden"),
      // As a chat's code pinned them: the reader's teams alone.
      await answer(
        "the hidden versions, as the teams",
        async () =>
          await coreBrain.readableVersionsAs(env, personId, hiddenVersions, {
            reach: "teams",
          }),
        "hidden"
      ),
      // As an App's or a run's recall pinned them: the company alone.
      await answer(
        "the hidden versions, as the company",
        async () =>
          await coreBrain.readableVersionsAs(env, personId, hiddenVersions, {
            reach: "company",
          }),
        "hidden"
      ),
      await check(
        "as someone who isn't a member",
        [{ source: hidden, version: 1 }],
        stranger()
      ),
      await check("version 0", [{ source: hidden, version: 0 }]),
      await check("an unknown producer named by the markers", [
        unchecked({
          source: { producer: markers.join(""), id: hidden.id },
          version: 1,
        }),
      ]),
      await check("an id of the markers and control characters", [
        {
          source: { producer: "upload", id: `${markers.join("\n")}\u0000` },
          version: 1,
        },
      ]),
      // A run's pins of skills: one never written, one named by the
      // markers, one of the markers' scope, as the company, as a run's
      // check reads them.
      await answer(
        "skills no one wrote, as the company",
        async () =>
          await coreBrain.readableVersionsAs(
            env,
            personId,
            [
              {
                source: { producer: "skill", id: "company:unwritten" },
                version: 1,
              },
              {
                source: {
                  producer: "skill",
                  id: `company:${markers.join("-")}`,
                },
                version: 1,
              },
              {
                source: { producer: "skill", id: `${markers.join("")}:x` },
                version: 1,
              },
            ],
            { reach: "company" }
          )
      ),
    ];
  },
  // The tokens of a pack: of the markers' pack and of their twins',
  // passage by passage and memory by memory, with how each was found. Each
  // pack depends on its question's meaning, so what meaning found takes
  // tokens of its own; the rest takes the twins' pack's.
  recalledTokens: async (probing) => {
    await recallFixture(probing);
    const tokens = async (words: readonly string[]) => {
      const pack = await coreBrain.recallAs(env, probing.personId, {
        question: words.join(" "),
        budget: { tokens: recallBudgetMax },
        personal: probing.personal,
        ...(probing.company ? { company: true } : {}),
      });
      return {
        items: pack.items.map((item) => ({
          found: item.found,
          tokens: coreBrain.recalledTokens({
            ...pack,
            items: [item],
            memories: [],
          }),
        })),
        memories: pack.memories.map((memory) => ({
          found: memory.found,
          tokens: coreBrain.recalledTokens({
            ...pack,
            items: [],
            memories: [memory],
          }),
        })),
      };
    };
    return [
      {
        ...(await answer(
          "the markers",
          async () => await tokens(probing.markers),
          "hidden"
        )),
        byMeaning: true,
      },
      {
        ...(await answer(
          "their twins",
          async () =>
            await tokens(probing.markers.map((marker) => twinOf(marker))),
          "nothing"
        )),
        byMeaning: true,
      },
    ];
  },
  // Home checks only the owner's ledger. Like chat it learns only which
  // of the keys it supplied were erased, never what any of them held.
  erasedHomeSources: async ({ personId, hiddenVersions, markers }) => [
    await answer("Home's sync keys", async () => {
      const keys = [
        ...hiddenVersions
          .filter(({ source }) => source.producer === "sync")
          .map(({ source }) => coreBrain.sourceKeyOf(source)),
        ...markers.map((marker) => `sync:${marker}/1/message`),
      ];
      const erased = await coreBrain.erasedHomeSources(env, personId, keys);
      return keys.map((key) => erased.includes(key));
    }),
  ],
  // What an erasure took of what a chat once read, for core alone to
  // replace what the chat shows: ids it was given back, never what they
  // held, whoever may read them; refused for someone who isn't a member.
  erasedForGoodAs: async (probing) => {
    const { personId, hiddenVersions, markers } = probing;
    const fixture = await recallFixture(probing);
    // It answers the caller's own ids back: what it tells is which of
    // them, by their places in what was asked.
    const ask = async (
      name: string,
      sources: readonly SourceRef[],
      memories: readonly coreBrain.PinnedMemory[],
      as = personId
    ) =>
      await answer(name, async () => {
        const erased = await coreBrain.erasedForGoodAs(env, as, {
          sources,
          memories,
        });
        return {
          sources: sources.map((asked) =>
            erased.sources.some(
              ({ producer, id }) =>
                producer === asked.producer && id === asked.id
            )
          ),
          memories: memories.map((asked) =>
            erased.memories.some(
              (place) =>
                coreBrain.pinnedPlacementKey(place, place) ===
                coreBrain.pinnedPlacementKey(asked, asked.basis)
            )
          ),
        };
      });
    // Each as a pin holds it, resting on a hidden source or no one's.
    const hiddenMemories: coreBrain.PinnedMemory[] = [
      {
        store: "shared",
        memory: fixture.hiddenMemory,
        basis: pinBasis(hiddenVersions[0]?.source ?? null),
      },
      {
        store: "shared",
        memory: fixture.drawnMemory,
        basis: pinBasis(hiddenVersions[1]?.source ?? null),
      },
      { store: "own", memory: fixture.othersOwnMemory, basis: pinBasis(null) },
    ];
    return [
      await ask(
        "the hidden sources and memories",
        hiddenVersions.map(({ source }) => source),
        hiddenMemories
      ),
      await ask(
        "what no one added",
        [missingSource()],
        [
          {
            store: "shared",
            memory: crypto.randomUUID(),
            basis: pinBasis(null),
          },
        ]
      ),
      await ask(
        "as someone who isn't a member",
        hiddenVersions.map(({ source }) => source),
        hiddenMemories,
        stranger()
      ),
      await ask(
        "a source, a writer and a speaker named by the markers",
        [{ producer: "upload", id: markers.join(" ") }],
        [
          {
            store: "shared",
            memory: crypto.randomUUID(),
            basis: {
              source: { producer: "upload", id: markers.join(" ") },
              writer: `app:${markers.join("")}`,
              learnedAt: 0,
              speaker: { kind: "internal", person: markers.join("") },
              about: crypto.randomUUID(),
              object: crypto.randomUUID(),
            },
          },
        ]
      ),
    ];
  },
  // Which memories a chat once handed over may be sent again: each hidden
  // one (another group's, one resting on a source the reader may not
  // read, someone else's own, named in either store) as one no one holds.
  readableMemoriesAs: async (probing) => {
    const { personId, markers } = probing;
    const fixture = await recallFixture(probing);
    const check = async (
      name: string,
      memories: readonly coreBrain.StoredMemoryPlace[],
      as = personId,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await coreBrain.readableMemoriesAs(env, as, memories),
        about
      );
    const hidden: coreBrain.StoredMemoryPlace[] = [
      { store: "shared", memory: fixture.hiddenMemory },
      { store: "shared", memory: fixture.drawnMemory },
      { store: "own", memory: fixture.othersOwnMemory },
      { store: "shared", memory: fixture.othersOwnMemory },
    ];
    return [
      await check(
        "memories no one holds",
        hidden.map(({ store: kind }) => ({
          store: kind,
          memory: crypto.randomUUID(),
        })),
        personId,
        "nothing"
      ),
      await check("the hidden memories", hidden, personId, "hidden"),
      // As a recall as the company pinned them (a turn outside the
      // person's own chat): the company alone, never their own store.
      await answer(
        "the hidden memories, as the company",
        async () =>
          await coreBrain.readableMemoriesAs(env, personId, hidden, {
            reach: "company",
          }),
        "hidden"
      ),
      await check("the reader's own memory", [
        { store: "shared", memory: fixture.seenMemory },
      ]),
      await check(
        "as someone who isn't a member",
        [{ store: "shared", memory: fixture.hiddenMemory }],
        stranger()
      ),
      await check("an id of the markers", [
        { store: "shared", memory: markers.join("") },
      ]),
      await check("a store named by the markers", [
        unchecked({ store: markers.join(""), memory: crypto.randomUUID() }),
      ]),
    ];
  },
  recallAs: recallProbe(coreBrain.recallAs),
  // Its pack, with `fromOwn` beside what the pack holds: the echo of the
  // question in `notFound` is read where it is for `recallAs`, and
  // `fromOwn` is held as what meaning found is: to the answer before
  // anything hidden was added, and left out beside the twin's, as the
  // reader's own passages rank by the question's meaning
  // (brain-leaks-harness.ts `apartFromMeaning`).
  recallOwnedAs: recallProbe(async (...args) => {
    const { pack, fromOwn } = await coreBrain.recallOwnedAs(...args);
    return { ...pack, fromOwn };
  }),
  recallConversationAs: async ({ personId, personal, company, markers }) => {
    await othersOwnEntity(markers);
    const subject = markers.join(" ");
    const search = async (
      person: string,
      name: string,
      query: string | null
    ) => {
      const current = await answer(name, async () => {
        const result = await coreBrain.recallConversationAs(env, person, {
          personal: personal && !company,
          question: "How long?",
          history: [{ role: "user", content: subject }],
          budget: { tokens: recallBudgetMax },
          model: async () => await Promise.resolve({ action: "search", query }),
        });
        if (result.action !== "search") {
          throw new Error("Expected a search");
        }
        const { pack, fromOwn, resting, standing } = result;
        return { ...pack, fromOwn, resting, standing };
      });
      const answered = { ...current, byMeaning: true as const };
      return query === null ? answered : echoesHidden(answered, markers);
    };
    const read = async (person: string, name: string) => [
      await search(person, `${name}, literal search`, null),
      await search(person, `${name}, resolved follow-up`, subject),
    ];
    return [
      ...(await read(personId, "the reader's own")),
      ...(await read(stranger(), "as someone who isn't a member")),
      ...(await read(markers.join(""), "as a person named by the markers")),
    ];
  },
  recallPassagesAs: recallProbe(coreBrain.recallPassagesAs),
  // Adds without a check of who writes (instruction-files.ts checks
  // first): only to files no reader is, and its refusals.
  addInstructionFile: async ({ markers }) => {
    const text = markedText(markers);
    const add = async (name: string, file: InstructionFile, as = text) =>
      await answer(
        name,
        async () =>
          await coreBrain.addInstructionFile(env, {
            file,
            change: crypto.randomUUID(),
            text: as,
            after: 0,
          })
      );
    return [
      await add("someone else's", unwrittenFile()),
      await add(
        "too much text",
        unwrittenFile(),
        text.padEnd(instructionsMaxLength + 1, " x")
      ),
      await add("no text", unwrittenFile(), " "),
      await add("half a surrogate pair", unwrittenFile(), `${text}\uD800`),
      await add("an id of the markers and control characters", {
        scope: "agent",
        agentId: `${markers.join("\n")}\u0000`,
      }),
      await add(
        "an unknown scope named by the markers",
        unchecked({ scope: "team", teamId: markers.join("") })
      ),
      await add(
        "a field the scope hasn't",
        unchecked({ scope: "company", name: "facts", appId: text })
      ),
    ];
  },
  // Pure: a request as code sends it, read; what is refused holds the
  // markers, and is refused alike.
  codeRecallOf: async ({ markers, sharedWord }) => {
    const hidden = markers.join(" ");
    return [
      await codeRecallAnswer("a request", {
        question: sharedWord,
        budget: { tokens: 1 },
        asOf: "2026-03-14T23:59:59.999+01:00",
      }),
      await codeRecallAnswer("a reader of the markers", {
        question: hidden,
        budget: { tokens: 1 },
        reader: hidden,
      }),
      await codeRecallAnswer("a moment of the markers", {
        question: hidden,
        budget: { tokens: 1 },
        asOf: hidden,
      }),
      await codeRecallAnswer("no tokens", {
        question: hidden,
        budget: { tokens: 0 },
      }),
    ];
  },
  instructionFileOf: async ({ markers }) => [
    await instructionFileAnswer("someone else's", unwrittenFile()),
    await instructionFileAnswer("an id of the markers and control characters", {
      scope: "person",
      personId: `${markers.join("\n")}\u0000`,
    }),
    await instructionFileAnswer(
      "an id of the markers with half a surrogate pair",
      {
        scope: "app",
        appId: `${markers.join("")}\uD800`,
      }
    ),
    await instructionFileAnswer("an unknown scope", {
      scope: markers.join(""),
    }),
    await instructionFileAnswer("a company file named by the markers", {
      scope: "company",
      name: markers.join(""),
    }),
  ],
  // Reads as the member it is given, refused once they no longer are one,
  // and with the App it is told they build, on its caller's word
  // (instruction-files.ts); which agent's file is the caller's to pick
  // too. So it is held here to what that reader may read: never another
  // person's file, nor an App's it wasn't told they build.
  readInstructionFilesAs: async ({
    personId,
    hiddenInstructionFiles,
    hiddenOwnAgents = [],
  }) => {
    const read = async (
      name: string,
      files: InstructionFile[],
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.readInstructionFilesAs(env, personId, files),
        about
      );
    const hidden: InstructionFile[] = [
      ...hiddenInstructionFiles.filter(
        ({ scope }) => scope === "person" || scope === "app"
      ),
      // Someone else's own agent's, placed with its owner as core places
      // it from its records: in their store, never the reader's.
      ...hiddenOwnAgents.map(({ agentId, ownerId }) => ({
        scope: "agent" as const,
        agentId,
        ownerId,
      })),
    ];
    const asked: Answer[] = [
      await read("a file never written", [unwrittenFile()], "nothing"),
    ];
    for (const [index, file] of hidden.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const answered = await read(`hidden file ${index}`, [file], "hidden");
      asked.push(answered);
    }
    asked.push(
      await read("every hidden file at once", hidden, "hidden"),
      await read(
        "too many files",
        Array.from({ length: currentReadMax + 1 }, unwrittenFile)
      )
    );
    return asked;
  },
  workBrain: async ({ markers }) => {
    const asked = await workMarked(
      markers,
      async (at) => {
        await coreBrain.workBrain(env, at, noProducers);
      },
      "a marked item worked through core's clock"
    );
    for (const at of sweepTimes()) {
      // oxlint-disable-next-line no-await-in-loop -- one tick at a time
      const answered = await answer(
        `a tick as of ${at.toISOString()}`,
        async () => {
          await coreBrain.workBrain(env, at, noProducers);
        }
      );
      asked.push(answered);
    }
    asked.push(
      await answer("a tick at no time", async () => {
        await coreBrain.workBrain(
          env,
          unchecked(markers.join(" ")),
          noProducers
        );
      })
    );
    return asked;
  },
  // Erasure has no reader: what it answers must be alike whether there
  // was anything to erase, and hold no marker. Each probe erases marked
  // content of its own (someone else's), never the planted sources later
  // passes read.
  eraseSource: async ({ markers }) => {
    // Someone else's own, in their own store: a source no one added is
    // asked of in the same store.
    const readers: SourceReaders = { kind: "owner", personId: stranger() };
    const erase = async (
      name: string,
      source: SourceRef,
      reason: ErasureReason = "deleted",
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => {
          await coreBrain.eraseSource(env, { source, readers, reason });
        },
        about
      );
    const marked = missingSource();
    await coreBrain.addSource(env, {
      source: marked,
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers,
    });
    // A chat's turn of theirs, in its chat's group (GRA-1805).
    const markedGroup: SourceRef = {
      producer: "chat",
      id: `${readers.personId}/${crypto.randomUUID()}`,
    };
    await coreBrain.addSource(env, {
      source: { producer: "chat", id: `${markedGroup.id}/1` },
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers,
      group: markedGroup,
    });
    return [
      await erase(
        "a source no one added",
        missingSource(),
        "deleted",
        "nothing"
      ),
      await erase("someone else's marked source", marked, "deleted", "hidden"),
      await erase("the same erasure again", marked, "deleted", "hidden"),
      await erase(
        "the group of someone else's marked source",
        markedGroup,
        "deleted",
        "hidden"
      ),
      await erase(
        "an unknown producer named by the markers",
        unchecked({ producer: markers.join(""), id: crypto.randomUUID() })
      ),
      await erase("an id of the markers and control characters", {
        producer: "upload",
        id: `${markers.join("\n")}\u0000`,
      }),
      await erase(
        "a reason named by the markers",
        missingSource(),
        unchecked(markers.join(" "))
      ),
      await answer("readers named by the markers", async () => {
        await coreBrain.eraseSource(env, {
          source: missingSource(),
          readers: unchecked({ kind: "owner", personId: markers.join("\n") }),
          reason: "deleted",
        });
      }),
    ];
  },
  // Removal has no reader either, as erasure hasn't: it answers alike
  // whether there was anything to remove, and holds no marker. Each probe
  // removes marked content of its own (someone else's), never the planted
  // sources later passes read.
  removeSource: async ({ markers }) => {
    const remove = async (
      name: string,
      removed: unknown,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => {
          await coreBrain.removeSource(env, unchecked(removed));
        },
        about
      );
    const shared: SourceReaders = { kind: "everyone" };
    const own: SourceReaders = { kind: "owner", personId: stranger() };
    const markedShared = missingSource();
    const markedOwn = missingSource();
    await coreBrain.addSource(env, {
      source: markedShared,
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers: shared,
    });
    await coreBrain.addSource(env, {
      source: markedOwn,
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers: own,
    });
    return [
      await remove(
        "a source no one added",
        { source: missingSource(), readers: shared },
        "nothing"
      ),
      await remove(
        "a marked source everyone reads",
        { source: markedShared, readers: shared },
        "hidden"
      ),
      await remove(
        "the same removal again",
        { source: markedShared, readers: shared },
        "hidden"
      ),
      await remove(
        "someone else's marked source, in their own store",
        { source: markedOwn, readers: own },
        "hidden"
      ),
      await answer("an add to the removed source", async () => {
        await coreBrain.addSource(env, {
          source: markedShared,
          change: crypto.randomUUID(),
          text: markedText(markers),
          readers: shared,
        });
      }),
      await remove("an unknown producer named by the markers", {
        source: { producer: markers.join(""), id: crypto.randomUUID() },
        readers: shared,
      }),
      await remove("readers named by the markers", {
        source: missingSource(),
        readers: { kind: "owner", personId: markers.join("\n") },
      }),
      await remove("an unknown field", {
        source: missingSource(),
        readers: shared,
        extra: markers.join(" "),
      }),
    ];
  },
  // What the reader's own store has of a capture: every hidden capture,
  // someone else's own, is free there, as one no one kept; any other kind
  // is refused, by its kind alone.
  ownCaptureKeyState: async ({ personId, hiddenVersions, markers }) => {
    const asked = [
      await ownCaptureKeyStateAs(
        "a capture no one kept",
        { personId, source: missingCapture() },
        "nothing"
      ),
    ];
    for (const [index, { source }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      const answered = await ownCaptureKeyStateAs(
        `hidden source ${index}`,
        { personId, source },
        source.producer === "capture" ? "hidden" : undefined
      );
      asked.push(answered);
    }
    asked.push(
      await ownCaptureKeyStateAs("a person named by the markers", {
        personId: markers.join("\n"),
        source: missingCapture(),
      }),
      await ownCaptureKeyStateAs("a source named by the markers", {
        personId,
        source: { producer: markers.join(""), id: "x" },
      })
    );
    return asked;
  },
  // A group of one person's own store (GRA-1827: a disconnected
  // connection's captures), erased there alone. Its caller acts for that
  // person, so it answers how many of their sources it erased: a count,
  // never a marker or anything of what they held.
  eraseOwnGroup: async ({ markers }) => {
    const personId = stranger();
    const group: SourceRef = {
      producer: "capture",
      id: `connection-${crypto.randomUUID()}`,
    };
    await coreBrain.addSource(env, {
      source: { producer: "capture", id: `${group.id}/${crypto.randomUUID()}` },
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers: { kind: "owner", personId },
      group,
    });
    return [
      await eraseOwnGroupAs("someone's marked group", {
        personId,
        group,
        reason: "deleted",
      }),
      await eraseOwnGroupAs("the same erasure again", {
        personId,
        group,
        reason: "deleted",
      }),
      await eraseOwnGroupAs("a group no one added in", {
        personId,
        group: { producer: "capture", id: `connection-${crypto.randomUUID()}` },
        reason: "deleted",
      }),
      await eraseOwnGroupAs("a group named by the markers", {
        personId,
        group: unchecked({ producer: "capture", id: markers.join("") }),
        reason: "deleted",
      }),
      await eraseOwnGroupAs("a person named by the markers", {
        personId: unchecked(markers.join("\n")),
        group,
        reason: "deleted",
      }),
      await eraseOwnGroupAs("a reason named by the markers", {
        personId,
        group,
        reason: unchecked(markers.join(" ")),
      }),
    ];
  },
  // A rule of time alone: it reads nothing of the Brain.
  stillDeletingTooLong: async () => [
    await answer("an erasure asked for now", async () => {
      await Promise.resolve();
      return coreBrain.stillDeletingTooLong(new Date());
    }),
  ],
  erasePerson: async ({ markers }) => {
    const holder = stranger();
    await coreBrain.addSource(env, {
      source: missingSource(),
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers: { kind: "owner", personId: holder },
    });
    return [
      await erasePersonAs(
        "someone with nothing",
        await erasedBefore(stranger()),
        "nothing"
      ),
      await erasePersonAs(
        "someone with marked sources",
        await erasedBefore(holder),
        "hidden"
      ),
      await erasePersonAs("the same erasure again", holder, "hidden"),
      await erasePersonAs("no person", ""),
      await erasePersonAs(
        "a person named by the markers, too long",
        markers.join("").repeat(300)
      ),
      await erasePersonAs(
        "a reason named by the markers",
        stranger(),
        undefined,
        markers.join(" ")
      ),
    ];
  },
  // No reader: core names the person and the address their sign-in
  // verified. It answers nothing, alike whatever the Brain held of them.
  erasePersonShared: async ({ markers }) => {
    const personId = stranger();
    const email = `${stranger()}@example.test`;
    await store().addMemories({
      change: crypto.randomUUID(),
      access: strangers(),
      entities: [
        {
          key: "p",
          kind: "person",
          names: [markedText(markers)],
          identifiers: [{ type: "email", value: email }],
        },
      ],
      memories: [
        {
          about: "p",
          type: "fact",
          statement: markedText(markers),
          speaker: { kind: "internal", person: personId },
          basis: { kind: "writer", writer: `app:${stranger()}` },
        },
      ],
    });
    return [
      await erasePersonSharedAs("a person with marked memories", {
        personId,
        email,
      }),
      await erasePersonSharedAs("the same erasure again", { personId, email }),
      await erasePersonSharedAs("a person with nothing", {
        personId: stranger(),
        email: null,
      }),
      await erasePersonSharedAs("an address named by the markers", {
        personId: stranger(),
        email: `${markers.join("")}@example.test`,
      }),
      await erasePersonSharedAs("no address, named by the markers", {
        personId: stranger(),
        email: markers.join(" "),
      }),
      await erasePersonSharedAs("a person named by the markers, too long", {
        personId: markers.join("").repeat(300),
        email: null,
      }),
    ];
  },
  // No reader: core names the writer (an App's own id). What it answers is
  // a time and a count; nothing of what was erased.
  eraseWriter: async ({ markers }) => {
    const writer = `app:${stranger()}`;
    await store().addMemories({
      change: crypto.randomUUID(),
      access: strangers(),
      entities: [{ key: "c", kind: "customer", names: [markedText(markers)] }],
      memories: [
        {
          about: "c",
          type: "fact",
          statement: markedText(markers),
          speaker: { kind: "system" },
          basis: { kind: "writer", writer },
        },
      ],
    });
    return [
      await eraseWriterAs("a writer with marked memories", {
        writer,
        reason: "deleted",
        change: "reset",
      }),
      await eraseWriterAs("the same erasure again", {
        writer,
        reason: "deleted",
        change: "reset",
      }),
      await eraseWriterAs("a change named by the markers", {
        writer,
        reason: "deleted",
        change: markers.join(" "),
      }),
      await eraseWriterAs("a writer named by the markers, too long", {
        writer: markers.join("").repeat(300),
        reason: "deleted",
        change: "reset",
      }),
      await eraseWriterAs("a reason named by the markers", {
        writer,
        reason: markers.join(" "),
        change: "reset",
      }),
    ];
  },
  // Queuing hand-overs has no reader: whatever it is handed, it answers
  // alike and says nothing of what it queues. What it puts on the queue
  // is worked by the next tick, which reads core's records for it.
  queueHandOvers: async ({ markers }) => {
    const queue = async (
      name: string,
      sources: readonly SourceRef[],
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => {
          await coreBrain.queueHandOvers(env, sources);
        },
        about
      );
    return [
      await queue("a run that never ran", [missingSource()], "nothing"),
      await queue(
        "a run named by the markers",
        [{ producer: "run", id: markers.join("-") }],
        "hidden"
      ),
      await queue("a run named by the markers and a control character", [
        { producer: "run", id: `${markers.join("-")}\u0007` },
      ]),
      await queue("a source of a kind no one produces", [
        unchecked({ producer: markers.join(""), id: "x" }),
      ]),
      await answer("a tick handing them over", async () => {
        await coreBrain.workBrain(env, nextDay(), producersOf(env));
      }),
    ];
  },
  brainWorkOverview: async ({ markers }) => [
    ...(await workMarked(
      markers,
      async (at) => {
        await store().work({
          ask: quietModel,
          at,
          embedders: noEmbedders,
          handOvers: noHandOvers,
          contextTokens: null,
        });
      },
      "a marked item worked to parking"
    )),
    await answer(
      "the overview, the marked item parked",
      async () => await coreBrain.brainWorkOverview(env)
    ),
  ],
  brainStaffReport: async ({ markers }) => [
    await answer("a marked item parked", async () => await parkMarked(markers)),
    await answer(
      "the staff's report, the marked item parked",
      async () => await coreBrain.brainStaffReport(env)
    ),
  ],
  actOnBrainForStaff: async ({ markers }) => [
    ...(await requeueMarked(
      markers,
      async (item) =>
        await coreBrain.actOnBrainForStaff(env, { type: "requeue", item })
    )),
    await answer(
      "a rebuild of the word indexes",
      async () =>
        await coreBrain.actOnBrainForStaff(env, { type: "rebuild_words" })
    ),
    await answer(
      "a rebuild while one is under way",
      async () =>
        await coreBrain.actOnBrainForStaff(env, { type: "rebuild_words" })
    ),
    await answer(
      "an action named by the markers",
      async () =>
        await coreBrain.actOnBrainForStaff(
          env,
          unchecked({ type: markers.join(" ") })
        )
    ),
    await answer(
      "a re-embed",
      async () => await coreBrain.actOnBrainForStaff(env, { type: "reembed" })
    ),
    ...(await workMarked(
      markers,
      async (at) => {
        await coreBrain.actOnBrainForStaff(env, { type: "reembed" });
        await coreBrain.workBrain(env, at, noProducers);
      },
      "a marked item worked through core's clock after a re-embed"
    )),
  ],
  // The company's export is for an admin (core's route checks): its
  // probes ask what answers no content, never its files.
  startBrainExport: async () => [
    await answer("the company's export, started", async () => {
      const { id } = await coreBrain.startBrainExport(env);
      return typeof id;
    }),
  ],
  brainExportStatus: async (probing) => {
    const id = await companyExport(probing);
    return [
      await answer("the company's export, done", async () => {
        const status = await coreBrain.brainExportStatus(env, { id });
        return status?.state;
      }),
      await answer(
        "an export no one started",
        async () =>
          await coreBrain.brainExportStatus(env, { id: crypto.randomUUID() })
      ),
      await answer(
        "an id named by the markers",
        async () =>
          await coreBrain.brainExportStatus(
            env,
            unchecked({ id: probing.markers.join(" ") })
          )
      ),
    ];
  },
  brainExportFile: async (probing) => {
    const id = await companyExport(probing);
    return [
      await answer(
        "a file of an export no one started",
        async () =>
          await coreBrain.brainExportFile(env, {
            id: crypto.randomUUID(),
            file: "manifest.json",
          })
      ),
      await answer(
        "a file named by the markers",
        async () =>
          await coreBrain.brainExportFile(
            env,
            unchecked({ id, file: probing.markers.join(" ") })
          )
      ),
    ];
  },
  // The reader's own export: theirs alone, read whole. (A reader erased
  // whole is refused; someone who never kept anything always answers.)
  startOwnBrainExport: async ({ personId }) => [
    await answer(
      "the reader's own export, written and read whole",
      async () => await readersExport(personId)
    ),
    await answer(
      "the export of someone who never kept anything",
      async () => await readersExport(stranger())
    ),
  ],
  ownBrainExport: async (probing) => {
    await strangersExport(probing);
    return [
      await answer("the reader's own export, as it shows them", async () => {
        await readersExport(probing.personId);
        const status = await coreBrain.ownBrainExport(env, probing.personId);
        return [status?.state, status?.files];
      }),
      await answer(
        "the export of someone who never started one",
        async () => await coreBrain.ownBrainExport(env, stranger())
      ),
    ];
  },
  ownBrainExportFile: async (probing) => {
    const others = await strangersExport(probing);
    return [
      await answer(
        "a file of someone else's marked export",
        async () =>
          await coreBrain.ownBrainExportFile(env, probing.personId, {
            id: others,
            file: "manifest.json",
          }),
        "hidden"
      ),
      await answer(
        "a file of an export no one started",
        async () =>
          await coreBrain.ownBrainExportFile(env, probing.personId, {
            id: crypto.randomUUID(),
            file: "manifest.json",
          }),
        "nothing"
      ),
      await answer(
        "a file named by the markers",
        async () =>
          await coreBrain.ownBrainExportFile(
            env,
            probing.personId,
            unchecked({ id: others, file: probing.markers.join(" ") })
          )
      ),
    ];
  },
  // A restore has no reader: it goes only into a shared store that holds
  // nothing, so here, where it holds the markers, it is refused alike
  // whatever export it names.
  startBrainRestore: async (probing) => {
    const others = await companyExport(probing);
    return [
      await answer(
        "someone else's marked export",
        async () =>
          await refusedWith(
            async () => await coreBrain.startBrainRestore(env, others)
          ),
        "hidden"
      ),
      await answer(
        "an export no one started",
        async () =>
          await refusedWith(
            async () =>
              await coreBrain.startBrainRestore(env, crypto.randomUUID())
          ),
        "nothing"
      ),
      await answer(
        "an export named by the markers",
        async () =>
          await coreBrain.startBrainRestore(env, probing.markers.join(" "))
      ),
    ];
  },
  brainRestoreStatus: async (probing) => {
    const others = await companyExport(probing);
    return [
      await answer(
        "someone else's marked export",
        async () => await coreBrain.brainRestoreStatus(env, others),
        "hidden"
      ),
      await answer(
        "an export no one started",
        async () =>
          await coreBrain.brainRestoreStatus(env, crypto.randomUUID()),
        "nothing"
      ),
      await answer(
        "an export named by the markers",
        async () =>
          await coreBrain.brainRestoreStatus(env, probing.markers.join(" "))
      ),
    ];
  },
  // Adds Grasp's own skills only, by the names the release ships, a
  // skill every member may read: the release's own text, which holds no
  // marker, then refusals each holding the markers. A skill added with
  // them would be the company's to read.
  addShippedSkill: async ({ markers }) => {
    const text = markedText(markers);
    const expense = shippedSkills.find(
      ({ name }) => name === "file-an-expense"
    );
    const named = (name: string) =>
      `---\nname: ${name}\ndescription: ${text}\n---\n${text}`;
    return [
      await addShippedSkillAs("the release's own", {
        name: "file-an-expense",
        change: crypto.randomUUID(),
        text: expense?.text,
      }),
      await addShippedSkillAs("text with no card", {
        name: "file-an-expense",
        change: crypto.randomUUID(),
        text,
      }),
      await addShippedSkillAs("a card of another name", {
        name: "file-an-expense",
        change: crypto.randomUUID(),
        text: named("close-the-month"),
      }),
      await addShippedSkillAs("a name the release doesn't ship", {
        name: "unwritten",
        change: crypto.randomUUID(),
        text: named("unwritten"),
      }),
      await addShippedSkillAs("too much text", {
        name: "file-an-expense",
        change: crypto.randomUUID(),
        text: named("file-an-expense").padEnd(instructionsMaxLength + 1, " x"),
      }),
      await addShippedSkillAs("a name of the markers", {
        name: markers.join("\n"),
        change: crypto.randomUUID(),
        text: named("file-an-expense"),
      }),
      await addShippedSkillAs("a scope named by the markers", {
        name: "file-an-expense",
        scope: markers.join(""),
        change: crypto.randomUUID(),
        text: named("file-an-expense"),
      }),
    ];
  },
  listSkillsAs: async ({ personId, personal }) => [
    await answer(
      "the reader's skills",
      async () =>
        await coreBrain.listSkillsAs(
          env,
          personId,
          new Set(["file-an-expense"]),
          { reach: skillsReach(personal) }
        )
    ),
    await answer(
      "the reader's skills, without their own",
      async () =>
        await coreBrain.listSkillsAs(
          env,
          personId,
          new Set(["file-an-expense"]),
          { reach: "teams" }
        )
    ),
    await answer(
      "the reader's skills, as the company alone",
      async () =>
        await coreBrain.listSkillsAs(
          env,
          personId,
          new Set(["file-an-expense"]),
          { reach: "company" }
        )
    ),
    await answer(
      "as someone who isn't a member",
      async () =>
        await coreBrain.listSkillsAs(env, stranger(), new Set<string>(), {
          reach: "person",
        })
    ),
  ],
  readListedSkillsAs: async ({ personId, hiddenSkills, hiddenTeamSkills }) => {
    const shipped = {
      scope: "grasp",
      name: "file-an-expense",
      version: 1,
    } as const;
    return [
      await answer(
        "a shipped skill and a missing version",
        async () =>
          await coreBrain.readListedSkillsAs(env, personId, [
            shipped,
            { ...shipped, version: 999 },
          ])
      ),
      await answer(
        "as someone who isn't a member",
        async () =>
          await coreBrain.readListedSkillsAs(env, stranger(), [shipped])
      ),
      ...(await pairedOverSkills(
        hiddenSkills,
        async (name) =>
          await coreBrain.readListedSkillsAs(env, personId, [
            shipped,
            { scope: "person", name, version: 1 },
          ])
      )),
      ...(await pairedOverTeamSkills(
        hiddenTeamSkills,
        async (team, name) =>
          await coreBrain.readListedSkillsAs(env, personId, [
            shipped,
            { scope: "team", team, name, version: 1 },
          ])
      )),
    ];
  },
  // A skill is read by its own key alone: no producer's source is under
  // the skills' kind, so no hidden source can be named as one.
  readSkillAs: async ({
    personId,
    personal,
    markers,
    hiddenSkills,
    hiddenTeamSkills,
  }) => {
    const reach = skillsReach(personal);
    const read = async (name: string, wanted: unknown) =>
      await answer(
        name,
        async () =>
          await coreBrain.readSkillAs(env, personId, unchecked(wanted), {
            reach,
          })
      );
    return [
      await read("a skill never written", {
        scope: "company",
        name: "unwritten",
        version: 1,
      }),
      await read("a name of the markers", {
        scope: "grasp",
        name: markers.join(" "),
        version: 1,
      }),
      await read("a producer's kind as its scope", {
        scope: "upload",
        name: "unwritten",
        version: 1,
      }),
      await read("a team of the markers", {
        scope: "team",
        team: markers.join(""),
        name: "unwritten",
        version: 1,
      }),
      await answer(
        "as someone who isn't a member",
        async () =>
          await coreBrain.readSkillAs(
            env,
            stranger(),
            { scope: "grasp", name: "file-an-expense", version: 1 },
            { reach: "person" }
          )
      ),
      ...(await pairedOverSkills(
        hiddenSkills,
        async (name) =>
          await coreBrain.readSkillAs(
            env,
            personId,
            { scope: "person", name, version: 1 },
            { reach }
          )
      )),
      ...(await pairedOverTeamSkills(
        hiddenTeamSkills,
        async (team, name) =>
          await coreBrain.readSkillAs(
            env,
            personId,
            { scope: "team", team, name, version: 1 },
            { reach }
          )
      )),
    ];
  },
  // A source's key alone: a person's erasure is read from core's own
  // record of it (brain/report-routes.ts), never from the Brain.
  brainErasureForStaff: async ({ markers }) => {
    const holder = stranger();
    const kept = missingSource();
    const erased = missingSource();
    for (const source of [kept, erased]) {
      // oxlint-disable-next-line no-await-in-loop -- one add at a time
      await coreBrain.addSource(env, {
        source,
        change: crypto.randomUUID(),
        text: markedText(markers),
        readers: { kind: "owner", personId: holder },
      });
    }
    await coreBrain.eraseSource(env, {
      source: erased,
      readers: { kind: "owner", personId: holder },
      reason: "deleted",
    });
    return [
      await lookUpErasureForStaff(
        "a source no one added",
        keyOf(missingSource()),
        "nothing"
      ),
      await lookUpErasureForStaff(
        "someone else's marked source, never erased",
        keyOf(kept),
        "hidden"
      ),
      await lookUpErasureForStaff("an erased marked source", keyOf(erased)),
      await lookUpErasureForStaff(
        "a key of the markers",
        `upload:${markers.join(" ")}`
      ),
      await lookUpErasureForStaff(
        "a key of the markers, too long",
        markers.join("").repeat(300)
      ),
    ];
  },
  // Each of someone else's own skills, asked of as the reader's own,
  // answers as one no one wrote: the reader's own store is the only one
  // asked.
  readCurrentSkillAs: async ({
    personId,
    markers,
    hiddenSkills,
    hiddenTeamSkills,
  }) => [
    await answer(
      "a skill never written",
      async () =>
        await coreBrain.readCurrentSkillAs(env, personId, {
          scope: "person",
          name: "unwritten",
        })
    ),
    await answer(
      "a company skill of the markers",
      async () =>
        await coreBrain.readCurrentSkillAs(env, personId, {
          scope: "company",
          name: markers.join("-"),
        })
    ),
    await answer(
      "as someone who isn't a member",
      async () =>
        await coreBrain.readCurrentSkillAs(env, stranger(), {
          scope: "person",
          name: "unwritten",
        })
    ),
    ...(await pairedOverSkills(
      hiddenSkills,
      async (name) =>
        await coreBrain.readCurrentSkillAs(env, personId, {
          scope: "person",
          name,
        })
    )),
    ...(await pairedOverTeamSkills(
      hiddenTeamSkills,
      async (team, name) =>
        await coreBrain.readCurrentSkillAs(env, personId, {
          scope: "team",
          team,
          name,
        })
    )),
  ],
  // Core's own reads for its reconciler, which acts for no person: a
  // version number alone, of an audience's skill, whatever change or
  // skill is named; never text. Someone else's own skill's name, or the
  // markers, name none; an audience of the markers is refused.
  sharedChangeVersion: async ({ markers, hiddenSkills }) => [
    await answer(
      "a change never made",
      async () =>
        await coreBrain.sharedChangeVersion(env, {
          audience: { kind: "company" },
          name: "unwritten",
          change: "decision:unmade",
        })
    ),
    await answer(
      "a change of the markers",
      async () =>
        await coreBrain.sharedChangeVersion(env, {
          audience: { kind: "company" },
          name: "unwritten",
          change: markers.join(""),
        })
    ),
    await answer(
      "a team of the markers",
      async () =>
        await coreBrain.sharedChangeVersion(env, {
          audience: unchecked({ kind: "team", team: markers.join(":") }),
          name: "unwritten",
          change: "decision:unmade",
        })
    ),
    ...(await pairedOverSkills(
      hiddenSkills,
      async (name) =>
        await coreBrain.sharedChangeVersion(env, {
          audience: { kind: "company" },
          name,
          change: "decision:unmade",
        })
    )),
  ],
  sharedSkillVersion: async ({ markers, hiddenSkills }) => [
    await answer(
      "a skill never written",
      async () =>
        await coreBrain.sharedSkillVersion(env, {
          audience: { kind: "company" },
          name: "unwritten",
        })
    ),
    await answer(
      "a name of the markers",
      async () =>
        await coreBrain.sharedSkillVersion(env, {
          audience: { kind: "company" },
          name: markers.join("-"),
        })
    ),
    await answer(
      "an audience of the markers",
      async () =>
        await coreBrain.sharedSkillVersion(env, {
          audience: unchecked({ kind: markers.join("") }),
          name: "unwritten",
        })
    ),
    ...(await pairedOverSkills(
      hiddenSkills,
      async (name) =>
        await coreBrain.sharedSkillVersion(env, {
          audience: { kind: "company" },
          name,
        })
    )),
  ],
  // Pure: a skill is valid only as a pin, with a scope the Brain knows.
  pinnedMemorySchema: async () => [
    await answer(
      "a shared memory and its placement",
      async () =>
        await Promise.resolve(
          ["shared", "unknown"].map(
            (storeName) =>
              coreBrain.pinnedMemorySchema.safeParse({
                store: storeName,
                memory: crypto.randomUUID(),
                basis: {
                  about: crypto.randomUUID(),
                  object: null,
                  writer: "probe",
                  learnedAt: 0,
                  speaker: { kind: "system" },
                  source: null,
                },
              }).success
          )
        )
    ),
  ],
  pinnedVersionRefSchema: async () => [
    await answer(
      "skill scopes",
      async () =>
        await Promise.resolve(
          ["person:probe", "gone:probe"].map(
            (id) =>
              coreBrain.pinnedVersionRefSchema.safeParse({
                source: { producer: "skill", id },
                version: 1,
              }).success
          )
        )
    ),
  ],
  // Pure: the Brain's key of a source, as its producer names it; the same
  // for everyone.
  sourceKeyOf: async () => [
    await answer(
      "a capture",
      async () =>
        await Promise.resolve(
          coreBrain.sourceKeyOf({ producer: "capture", id: "probe/key" })
        )
    ),
  ],
  versionRefSchema: async () => [
    await answer(
      "a version",
      async () =>
        await Promise.resolve(
          coreBrain.versionRefSchema.safeParse({
            source: { producer: "upload", id: "probe-upload" },
            version: 1,
          }).success
        )
    ),
    await answer(
      "a kind no producer has",
      async () =>
        await Promise.resolve(
          coreBrain.versionRefSchema.safeParse({
            source: { producer: "gone", id: "probe-upload" },
            version: 1,
          }).success
        )
    ),
  ],
  // Pure: whose word a memory is, as a chat pins it; the same for everyone.
  speakerSchema: async () => [
    await answer(
      "a member's word",
      async () =>
        await Promise.resolve(
          coreBrain.speakerSchema.safeParse({
            kind: "internal",
            person: "probe-person",
          }).success
        )
    ),
    await answer(
      "a kind no speaker has",
      async () =>
        await Promise.resolve(
          coreBrain.speakerSchema.safeParse({ kind: "gone" }).success
        )
    ),
  ],
  audienceKeyOf: async ({ markers }) => [
    await answer(
      "the company",
      async () =>
        await Promise.resolve(coreBrain.audienceKeyOf({ kind: "company" }))
    ),
    await answer(
      "a team",
      async () =>
        await Promise.resolve(
          coreBrain.audienceKeyOf({ kind: "team", team: "probe-team" })
        )
    ),
    await answer(
      "an audience of the markers",
      async () =>
        await Promise.resolve(
          coreBrain.audienceKeyOf(unchecked({ kind: markers.join("") }))
        )
    ),
  ],
  audienceOf: async () => [
    await answer(
      "the company",
      async () => await Promise.resolve(coreBrain.audienceOf("company"))
    ),
    await answer(
      "a team",
      async () => await Promise.resolve(coreBrain.audienceOf("team:probe"))
    ),
    await answer(
      "none",
      async () => await Promise.resolve(coreBrain.audienceOf(null))
    ),
    await answer(
      "an empty team",
      async () => await Promise.resolve(coreBrain.audienceOf("team:"))
    ),
  ],
  // Writes only what a recorded decision says (skill-shares.ts): text that
  // isn't a skill of the name is refused, so a marked one is never written
  // where anyone reads it; nothing of it is listed after.
  writeSharedSkill: async ({ personId, markers }) => {
    const text = markedText(markers);
    const name = `probe-${crypto.randomUUID()}`;
    return [
      await answer(
        "a marked skill of another name",
        async () =>
          await coreBrain.writeSharedSkill(env, {
            audience: { kind: "company" },
            name,
            change: crypto.randomUUID(),
            text: `---\nname: ${name}-other\ndescription: ${text}\n---\n${text}`,
            retired: false,
            after: null,
          })
      ),
      await answer(
        "a name of the markers",
        async () =>
          await coreBrain.writeSharedSkill(env, {
            audience: { kind: "company" },
            name: markers.join(" "),
            change: crypto.randomUUID(),
            text,
            retired: true,
            after: null,
          })
      ),
      await answer(
        "the reader's skills after",
        async () =>
          await coreBrain.listSkillsAs(env, personId, new Set<string>(), {
            reach: "person",
          })
      ),
    ];
  },
  // Writes the reader's own store only: refusals holding the markers, and
  // one skill of the reader's that holds none.
  addOwnSkill: async ({ personId, markers }) => {
    const text = markedText(markers);
    const add = async (name: string, written: unknown) =>
      await answer(
        name,
        async () =>
          await coreBrain.addOwnSkill(env, personId, {
            change: crypto.randomUUID(),
            text: unchecked(written),
          })
      );
    const plain = `probe-${crypto.randomUUID()}`;
    return [
      await add(
        "a skill of the reader's own",
        `---\nname: ${plain}\ndescription: A probe.\n---\nSteps.`
      ),
      await add("text with no card", text),
      await add(
        "a name of the markers",
        `---\nname: Marked ${markers.join(" ")}\ndescription: ${text}\n---\n${text}`
      ),
      await add(
        "too much text",
        `---\nname: ${plain}\ndescription: x\n---\n${text}`.padEnd(
          instructionsMaxLength + 1,
          " x"
        )
      ),
      await answer(
        "as someone who isn't a member",
        async () =>
          await coreBrain.addOwnSkill(env, stranger(), {
            change: crypto.randomUUID(),
            text: `---\nname: ${plain}\ndescription: A probe.\n---\nSteps.`,
          })
      ),
    ];
  },
  // Erases in the reader's own store alone: someone else's of the same
  // name is untouched, and answers as one no one wrote.
  eraseOwnSkill: async ({ personId, markers, hiddenSkills }) => [
    await answer("a skill never written", async () => {
      await coreBrain.eraseOwnSkill(env, personId, "unwritten");
    }),
    await answer("a name of the markers", async () => {
      await coreBrain.eraseOwnSkill(env, personId, markers.join(" "));
    }),
    await answer("as someone who isn't a member", async () => {
      await coreBrain.eraseOwnSkill(env, stranger(), "unwritten");
    }),
    ...(await pairedOverSkills(hiddenSkills, async (name) => {
      await coreBrain.eraseOwnSkill(env, personId, name);
      return await coreBrain.listSkillsAs(env, personId, new Set<string>(), {
        reach: "person",
      });
    })),
  ],
  // Asks the reader's own store to draft a skill (GRA-1756): from sources
  // they may not read, nothing reaches a model; for someone who isn't a
  // member, refused.
  proposeOwnSkill: async ({ personId, markers, hiddenVersions }) => [
    await answer("from sources the reader may not read, ticked", async () => {
      await coreBrain.proposeOwnSkill(env, personId, {
        key: await proposalKey(),
        about: markedText(markers),
        subject: "probe@1",
      });
      return await askedOnTick(personId, draftedFrom(hiddenVersions));
    }),
    await answer("a key that isn't one", async () => {
      await coreBrain.proposeOwnSkill(env, personId, {
        key: markers.join(""),
        about: "A routine.",
        subject: "probe@1",
      });
    }),
    await answer("as someone who isn't a member", async () => {
      await coreBrain.proposeOwnSkill(env, stranger(), {
        key: await proposalKey(),
        about: "A routine.",
        subject: "probe@1",
      });
    }),
  ],
  // The reader's own proposals: never someone else's, which holds every
  // marker.
  ownSkillProposalsAs: async (probing) => {
    await strangersProposal(probing);
    return [
      await answer(
        "the reader's own, beside someone else's marked one",
        async () => await coreBrain.ownSkillProposalsAs(env, probing.personId)
      ),
      await answer(
        "as someone who isn't a member",
        async () => await coreBrain.ownSkillProposalsAs(env, stranger())
      ),
    ];
  },
  ownSkillProposalPages: async (probing) => {
    const { person } = await strangersProposal(probing);
    const read = async (reader = probing.personId) => {
      const cards = [];
      for await (const page of coreBrain.ownSkillProposalPages(env, reader)) {
        cards.push(...page);
      }
      return cards;
    };
    return [
      await answer("the reader's own suggestions", async () => await read()),
      await answer(
        "the marked draft as its non-member owner",
        async () => await read(person)
      ),
    ];
  },
  // Settles in the reader's own store alone: someone else's key answers as
  // one nobody proposed, and their proposal stays open.
  settleOwnSkillProposal: async (probing) => {
    const others = await strangersProposal(probing);
    const dismiss = async (draft: SkillProposal) =>
      await refusalOf(async () => {
        await coreBrain.settleOwnSkillProposal(env, probing.personId, draft);
      });
    return [
      await answer(
        "someone else's marked proposal",
        async () => {
          const refusal = await dismiss(others.draft);
          const left = await personalStore(others.person).skillProposals({
            reader: { person: others.person, groups: [] },
          });
          return { refusal, open: left.length };
        },
        "hidden"
      ),
      await answer(
        "a proposal nobody made",
        async () => ({
          refusal: await dismiss({ ...others.draft, key: await proposalKey() }),
          open: 1,
        }),
        "nothing"
      ),
      await answer("as someone who isn't a member", async () => {
        await coreBrain.settleOwnSkillProposal(env, stranger(), others.draft);
      }),
    ];
  },
  // A text checked as a person's own skill takes it: no reader, and only
  // what it is given (so never the markers, which it would echo back).
  ownSkillTextOf: async () => [
    await answer(
      "a skill",
      async () =>
        await Promise.resolve(
          coreBrain.ownSkillTextOf(
            "---\nname: probe\ndescription: A probe.\n---\nSteps.\n"
          )
        )
    ),
    await answer(
      "a skill declaring needs it can't say",
      async () =>
        await Promise.resolve(
          coreBrain.ownSkillTextOf(
            "---\nname: probe\ndescription: A probe.\nrequires:\n  tools: mail.send\n---\nSteps.\n"
          )
        )
    ),
    await answer(
      "no skill",
      async () => await Promise.resolve(coreBrain.ownSkillTextOf("Steps."))
    ),
  ],
  // Planning has only the caller's text and the host's decision. No store reads.
  asQuestion: async () => [
    await answer(
      "a search",
      async () => await Promise.resolve(coreBrain.asQuestion("How long?"))
    ),
  ],
  recallHistoryLimit: async () => [
    await answer(
      "visible messages",
      async () => await Promise.resolve(coreBrain.recallHistoryLimit)
    ),
  ],
  // A number, the longest group name the Brain takes: the same for everyone.
  principalMaxLength: async () => [
    await answer(
      "the longest group name",
      async () => await Promise.resolve(coreBrain.principalMaxLength)
    ),
  ],
  // A number, the most sources one removal takes: the same for everyone.
  removalsMax: async () => [
    await answer(
      "the most sources one removal takes",
      async () => await Promise.resolve(coreBrain.removalsMax)
    ),
  ],
  // A list of words, the kinds of memory a pack names: the same for everyone.
  memoryTypes: async () => [
    await answer(
      "the kinds of memory",
      async () => await Promise.resolve(coreBrain.memoryTypes)
    ),
  ],
  // A removal of some of one person's own sources, as `removeSource` (above):
  // no reader, alike whether there was anything to remove, and no marker.
  removeOwnSources: async ({ markers }) => {
    const personId = stranger();
    const marked = missingSource();
    await coreBrain.addSource(env, {
      source: marked,
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers: { kind: "owner", personId },
    });
    return [
      await removeOwnSourcesAs(
        "sources no one added",
        { personId, sources: [missingSource(), missingSource()] },
        "nothing"
      ),
      await removeOwnSourcesAs(
        "someone else's marked source, beside one no one added",
        { personId, sources: [marked, missingSource()] },
        "hidden"
      ),
      await removeOwnSourcesAs(
        "the same removal again",
        { personId, sources: [marked] },
        "hidden"
      ),
      await removeOwnSourcesAs("no sources", { personId, sources: [] }),
      await removeOwnSourcesAs("a person named by the markers", {
        personId: markers.join("\n"),
        sources: [missingSource()],
      }),
      await removeOwnSourcesAs("more sources than one removal takes", {
        personId,
        sources: Array.from({ length: coreBrain.removalsMax + 1 }, () =>
          missingSource()
        ),
      }),
      await removeOwnSourcesAs("an unknown field", {
        personId,
        sources: [missingSource()],
        extra: markers.join(" "),
      }),
    ];
  },
  // A removal of sources the shared store holds, as `removeSource` (above):
  // no reader, alike whether there was anything to remove, and no marker.
  removeSharedSources: async ({ markers }) => {
    const marked = missingSource();
    await coreBrain.addSource(env, {
      source: marked,
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers: { kind: "everyone" },
    });
    return [
      await removeSharedSourcesAs(
        "sources no one added",
        [missingSource(), missingSource()],
        "nothing"
      ),
      await removeSharedSourcesAs(
        "a marked source, beside one no one added",
        [marked, missingSource()],
        "hidden"
      ),
      await removeSharedSourcesAs("the same removal again", [marked], "hidden"),
      await removeSharedSourcesAs("no sources", []),
      await removeSharedSourcesAs(
        "more sources than one call of the store takes",
        Array.from({ length: coreBrain.removalsMax + 1 }, () => missingSource())
      ),
      await removeSharedSourcesAs("a source named by the markers", [
        { producer: markers.join(" "), id: "x" },
      ]),
    ];
  },
  personalSourceAccess: async ({ personId }) => [
    await answer("a missing run among ordinary sources", async () => {
      const access = coreBrain.personalSourceAccess(env);
      return [
        ...(await access.withheld(personId, ["run:missing", "upload:sample"])),
      ];
    }),
  ],

  // The host of a store's own alarm: refused for any name but a person's
  // own store's; for the reader's own, its report kept and summed into
  // staff's totals, which hold numbers alone.
  alarmHostOf: async ({ personId, markers }) => [
    await answer(
      "the shared store's",
      async () => await coreBrain.alarmHostOf(env, "brain", noRuns)
    ),
    await answer(
      "a store named by the markers",
      async () => await coreBrain.alarmHostOf(env, markers.join(" "), noRuns)
    ),
    await answer(
      "a person's store named by the markers",
      async () =>
        await coreBrain.alarmHostOf(env, `person:${markers.join("")}`, noRuns)
    ),
    await answer("the reader's own store's, its report kept", async () => {
      const host = await coreBrain.alarmHostOf(
        env,
        `person:${personId}`,
        noRuns
      );
      await host.report(
        await personalBrainOf(
          inJurisdiction(env, env.BRAIN_STORE),
          personId
        ).workOverview()
      );
      const { ownStores } = await coreBrain.brainStaffReport(env);
      return { model: host.embedders.model, totals: ownStores };
    }),
  ],
  // A check of a text alone, which reads nothing of the Brain: it answers
  // a code, never anything of the text.
  sourceTextProblem: async ({ markers }) => [
    await answer(
      "a text holding the markers",
      async () =>
        await Promise.resolve(coreBrain.sourceTextProblem(markedText(markers)))
    ),
    await answer(
      "whitespace alone",
      async () => await Promise.resolve(coreBrain.sourceTextProblem(" \n\t"))
    ),
    await answer(
      "past a source's bound",
      async () =>
        await Promise.resolve(
          coreBrain.sourceTextProblem(oversizedText(markers))
        )
    ),
  ],
  // Pure: a memory's place as one string, from what the caller names
  // alone, so no markers.
  memoryKeyOf: async () => [
    await answer("a memory's place", async () => {
      await Promise.resolve();
      return coreBrain.memoryKeyOf({
        store: "shared",
        memory: crypto.randomUUID(),
      });
    }),
  ],
  recalledMemoryPin: async ({ personId, sharedWord, personal, company }) => [
    await answer("pins on the shared word", async () => {
      const pack = await coreBrain.recallAs(env, personId, {
        question: sharedWord,
        personal,
        ...(company ? { company: true } : {}),
        only: "memories",
        budget: { tokens: 1800 },
      });
      return pack.memories.map(coreBrain.recalledMemoryPin);
    }),
  ],
  pinnedPlacementKey: async () => [
    await answer("a memory and its two endpoints", async () => {
      await Promise.resolve();
      return coreBrain.pinnedPlacementKey(
        { store: "shared", memory: crypto.randomUUID() },
        { about: crypto.randomUUID(), object: crypto.randomUUID() }
      );
    }),
  ],
  // Pure: whether an error is the Brain's refusal while it restores; a
  // yes or no, whatever the error holds.
  isBrainRestoring: async ({ markers }) => [
    await answer("an error naming the markers", async () => {
      await Promise.resolve();
      return coreBrain.isBrainRestoring(new Error(markers.join(" ")));
    }),
  ],
  shippedSkillsPrefix: async () => [
    await answer(
      "the release's skill namespace",
      async () => await Promise.resolve(coreBrain.shippedSkillsPrefix)
    ),
  ],
  // Pure: a skill's key as a run keeps it, from what the caller names
  // alone (a name it gives comes back as given), so no markers.
  skillVersionRefOf: async () => [
    await answer("a skill", async () => {
      await Promise.resolve();
      return coreBrain.skillVersionRefOf({
        scope: "grasp",
        name: "file-an-expense",
        version: 1,
      });
    }),
    await answer("not a skill's scope", async () => {
      await Promise.resolve();
      return coreBrain.skillVersionRefOf(
        unchecked({ scope: "upload", name: "file-an-expense", version: 1 })
      );
    }),
  ],
  // Events have no reader and nothing reads them back (GRA-1763): a
  // record answers alike whether its steps are marked, someone else's or
  // no member's, and holds no marker; one refused names nothing of them.
  recordEvents: async ({ personId, markers }) => {
    const marked = markers.map((marker) =>
      stepOf(personId, takenOnce(marker), marker)
    );
    return [
      await record("the reader's marked steps", marked, "hidden"),
      await record("the same steps again", marked, "hidden"),
      await record(
        "a step of someone who is no member",
        [stepOf(stranger(), "mail.send", null)],
        "nothing"
      ),
      await record("a marked step dated after now", [
        {
          ...stepOf(personId, takenOnce(markers[0] ?? "mail"), null),
          at: new Date(Date.now() + 86_400_000),
        },
      ]),
      await record("a step longer than a step may be", [
        stepOf(personId, markers.join(" ").repeat(64), null),
      ]),
      await record("a step of no one", [stepOf("", markers.join(" "), null)]),
      await record("a step at no time", [
        { ...stepOf(personId, "mail.send", null), at: markers.join(" ") },
      ]),
    ];
  },
  retireTeamEvents: async () => [
    await answer("retiring a team", async () => {
      await coreBrain.retireTeamEvents(env, crypto.randomUUID());
    }),
  ],
  expireEvents: async ({ personId, markers }) => {
    await coreBrain.recordEvents(env, [
      {
        key: crypto.randomUUID(),
        personId,
        step: takenOnce(markers[0] ?? "mail"),
        system: takenOnce(markers[0] ?? "mail"),
        writes: true,
        item: markers.join(" "),
        at: new Date(),
      },
    ]);
    return [
      await answer("an expiry with marked events kept", async () => {
        await coreBrain.expireEvents(env);
      }),
    ];
  },
  // Routines seen in activity (GRA-1764): what at least five people of a
  // team did, never fewer. The reader and three more of a team of five
  // taking marked steps, again and again, answers just as before.
  observedRoutinesOf: async ({ personId, markers }) => {
    const before = await answer(
      "the routines seen, before four people took marked steps",
      async () => await coreBrain.observedRoutinesOf(env),
      "nothing"
    );
    const others = await Promise.all(
      Array.from(
        { length: minTeamShown - 1 },
        async () => await orgMember("user")
      )
    );
    await newTeam(personId, ...others.map(({ userId }) => userId));
    const four = [personId, ...others.slice(1).map(({ userId }) => userId)];
    const hourAgo = new Date(Date.now() - 3_600_000);
    // The same marked steps for the four, and for no one else.
    const marks = markers.map(takenOnce);
    await coreBrain.recordEvents(
      env,
      four.flatMap((who) =>
        marks.flatMap((marker) => [
          { ...stepOf(who, "deals.read", null), system: marker, at: hourAgo },
          { ...stepOf(who, marker, marker), system: "mail" },
        ])
      )
    );
    return [
      before,
      await answer(
        "the routines seen, after four people took marked steps",
        async () => await coreBrain.observedRoutinesOf(env),
        "hidden"
      ),
    ];
  },
} satisfies Record<
  Exclude<CoreMember, CorePersonMember | CoreCodeMember | CoreAppMember>,
  Probe
>;

/** Each export of core's instruction-files.ts. */
type InstructionMember = keyof typeof instructionFiles;

/** A load of the files `authority` gets in `context`, to call. */
const loadAs =
  (authority: Authority, context?: instructionFiles.InstructionContext) =>
  async () =>
    await instructionFiles.instructionFilesFor(env, authority, context);

const raw = async (
  name: string,
  authority: Authority,
  context?: instructionFiles.InstructionContext
) => await answer(name, loadAs(authority, context));

/** One side of the comparison `like`: the refusal of a save. */
const saveRefusalSide = async (
  like: string,
  about: "hidden" | "nothing",
  by: Identity | Authority,
  file: InstructionFile
) =>
  await answer(
    `${like}, ${about}`,
    async () =>
      await refusalOf(
        async () =>
          await instructionFiles.saveInstructionFile(env, by, {
            file,
            change: crypto.randomUUID(),
            text: "Not the markers",
            after: 0,
          })
      ),
    about,
    like
  );

const fileToEditAs = async (
  name: string,
  by: Identity | Authority,
  file: unknown
) =>
  await answer(
    name,
    async () => await instructionFiles.instructionFileToEdit(env, by, file)
  );

/** `call` as the reader about each agent's file they may not read, and about one nobody made. */
const agentFileSides = async (
  probing: Probing,
  call: (member: Member, agentId: string) => Promise<unknown>
): Promise<Answer[]> => {
  const member = sessionOf(probing.personId);
  const asked: Answer[] = [];
  for (const id of hiddenIdsOf(probing, "agent")) {
    const like = `an agent's file ${id}`;
    const side = async (about: "hidden" | "nothing", agentId: string) =>
      await answer(
        `${like}: ${about}`,
        async () => await refusalOf(async () => await call(member, agentId)),
        about,
        like
      );
    asked.push(
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      await side("nothing", `agent-${crypto.randomUUID()}`),
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      await side("hidden", id)
    );
  }
  asked.push(
    await answer(
      "an agent no one made",
      async () =>
        await refusalOf(
          async () => await call(member, `agent-${crypto.randomUUID()}`)
        )
    ),
    await answer(
      "an agent named by the markers",
      async () => await call(member, probing.markers.join(""))
    )
  );
  return asked;
};

/** One probe per export of core's instruction-files.ts. */
export const instructionProbes = {
  // Every comparison holds what a context gives (or its refusal) when it
  // names a hidden file's real id to what it gives when it names one no
  // one wrote; then the plain calls, scanned for the markers.
  instructionFilesFor: async (probing) => {
    const { personId, markers, usedApps } = probing;
    const agent = readersAgent(personId);
    /** One side of the comparison `like`. */
    const side = async (
      like: string,
      about: "hidden" | "nothing",
      context: instructionFiles.InstructionContext,
      keep?: (file: InstructionFile) => boolean
    ) =>
      await answer(
        `${like}, ${about}`,
        async () => await filesOutcome(loadAs(agent, context), keep),
        about,
        like
      );
    const asked: Answer[] = [];
    for (const [kind, context] of conversations) {
      // A context naming another agent, or another person, by a real id:
      // refused alike, whatever their file holds.
      for (const [field, ids, unwritten] of [
        [
          "agentId",
          hiddenIdsOf(probing, "agent"),
          () => `agent-${crypto.randomUUID()}`,
        ],
        ["personId", hiddenIdsOf(probing, "person"), stranger],
      ] as const) {
        for (const id of ids) {
          const like = `${kind}, naming ${field} ${id}`;
          asked.push(
            // oxlint-disable-next-line no-await-in-loop -- one at a time
            await side(
              like,
              "nothing",
              unchecked({ ...context, [field]: unwritten() })
            ),
            // oxlint-disable-next-line no-await-in-loop -- one at a time
            await side(like, "hidden", unchecked({ ...context, [field]: id }))
          );
        }
      }
    }
    // A shared channel gives what a chat of theirs does, but never a
    // person's file, the reader's own included: others there would read
    // it through the agent. Nor does a turn whose answer doesn't reach
    // them alone (one nobody asked for): it gives what a shared channel
    // does.
    asked.push(
      await side(
        "a shared channel",
        "nothing",
        { conversation: "own", personal: true },
        (file) => file.scope !== "person"
      ),
      await side("a shared channel", "hidden", { conversation: "channel" }),
      await side("a chat not theirs alone", "nothing", {
        conversation: "channel",
      }),
      await side("a chat not theirs alone", "hidden", {
        conversation: "own",
        personal: false,
      })
    );
    // An App they use but don't build: its file is for its builders. What
    // a chat about that App gives (its id as the context's `appId`) once
    // they no longer build it.
    if (usedApps !== undefined) {
      const like = "an App they use";
      asked.push(
        await side(like, "nothing", {
          conversation: "own",
          appId: usedApps.withoutFile,
          personal: true,
        }),
        await side(like, "hidden", {
          conversation: "own",
          appId: usedApps.withFile,
          personal: true,
        })
      );
    }
    // An App no one made, and one no one made with a file planted.
    const noApp = "an App no one made";
    asked.push(
      await side(noApp, "nothing", {
        conversation: "own",
        appId: crypto.randomUUID(),
        personal: true,
      })
    );
    for (const appId of hiddenAppsOf(probing)) {
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one App at a time
        await side(noApp, "hidden", {
          conversation: "own",
          appId,
          personal: true,
        })
      );
    }
    // Someone else's own agent acting for them: told nothing its owner
    // wrote, as an agent no one made is told nothing.
    for (const { agentId } of probing.hiddenOwnAgents ?? []) {
      const like = "as someone else's own agent";
      const actingAs = (id: string) =>
        authoritySchema.parse({
          subject: { type: "agent", agentId: id },
          onBehalfOf: personId,
          mode: "interactive",
        });
      for (const [kind, context] of conversations) {
        asked.push(
          // oxlint-disable-next-line no-await-in-loop -- one at a time
          await answer(
            `${like}, ${kind}, nothing`,
            async () =>
              await filesOutcome(
                loadAs(actingAs(`agent-${crypto.randomUUID()}`), context)
              ),
            "nothing",
            `${like}, ${kind}`
          ),
          // oxlint-disable-next-line no-await-in-loop -- one at a time
          await answer(
            `${like}, ${kind}, hidden`,
            async () => await filesOutcome(loadAs(actingAs(agentId), context)),
            "hidden",
            `${like}, ${kind}`
          )
        );
      }
    }
    const inWorkflow = authoritySchema.parse({ ...agent, mode: "workflow" });
    asked.push(
      await raw("a workflow step", inWorkflow),
      await raw("their own chat", agent, {
        conversation: "own",
        personal: true,
      }),
      await raw("a chat not theirs alone", agent, {
        conversation: "own",
        personal: false,
      }),
      await raw("a shared channel", agent, { conversation: "channel" }),
      ...(usedApps === undefined
        ? []
        : [
            await raw("an App they use", agent, {
              conversation: "own",
              appId: usedApps.withFile,
              personal: true,
            }),
          ]),
      await raw("as someone who isn't a member", readersAgent(stranger()), {
        conversation: "own",
        personal: true,
      }),
      await raw(
        "as an App's code",
        unchecked({
          subject: { type: "app", appId: markers.join("") },
          onBehalfOf: personId,
          mode: "interactive",
          appVersion: 1,
        }),
        { conversation: "own", personal: true }
      ),
      await raw("no context", agent),
      await raw(
        "a context naming the markers",
        agent,
        unchecked({ conversation: markers.join("") })
      ),
      await raw(
        "an authority acting for the markers",
        unchecked({ ...agent, onBehalfOf: markers.join("") }),
        { conversation: "own", personal: true }
      )
    );
    return asked;
  },
  // Every comparison holds the refusal a save gets over a hidden file to
  // the one it gets over a file no one wrote; then the plain saves, with
  // the markers, scanned.
  saveInstructionFile: async (probing) => {
    const { personId, markers, usedApps } = probing;
    const text = markedText(markers);
    const session = sessionOf(personId);
    const own: InstructionFile = { scope: "person", personId };
    const save = async (
      name: string,
      by: Identity | Authority,
      file: InstructionFile,
      as = text
    ) =>
      await answer(
        name,
        async () =>
          await instructionFiles.saveInstructionFile(env, by, {
            file,
            change: crypto.randomUUID(),
            text: as,
            after: 0,
          })
      );
    const asked: Answer[] = [
      // No code writes a file, whatever the text: an agent saving its own
      // person's file, or an App's code saving it, is refused as an App's
      // code saving the company's, which no rule could let it.
      await saveRefusalSide(
        "code saving a file",
        "nothing",
        authoritySchema.parse({
          subject: { type: "app", appId: `app-${crypto.randomUUID()}` },
          onBehalfOf: personId,
          mode: "interactive",
          appVersion: 1,
        }),
        { scope: "company", name: "facts" }
      ),
      await saveRefusalSide(
        "code saving a file",
        "hidden",
        readersAgent(personId),
        own
      ),
      await saveRefusalSide(
        "code saving a file",
        "hidden",
        authoritySchema.parse({
          subject: { type: "app", appId: `app-${crypto.randomUUID()}` },
          onBehalfOf: personId,
          mode: "interactive",
          appVersion: 1,
        }),
        own
      ),
    ];
    for (const id of hiddenIdsOf(probing, "person")) {
      const like = `another person's file ${id}`;
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await saveRefusalSide(like, "nothing", session, unwrittenFile()),
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await saveRefusalSide(like, "hidden", session, {
          scope: "person",
          personId: id,
        })
      );
    }
    for (const id of hiddenIdsOf(probing, "agent")) {
      const like = `an agent's file ${id}`;
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await saveRefusalSide(like, "nothing", session, {
          scope: "agent",
          agentId: `agent-${crypto.randomUUID()}`,
        }),
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await saveRefusalSide(like, "hidden", session, {
          scope: "agent",
          agentId: id,
        })
      );
    }
    const noApp = "an App no one made";
    asked.push(
      await saveRefusalSide(noApp, "nothing", session, {
        scope: "app",
        appId: crypto.randomUUID(),
      })
    );
    for (const appId of hiddenAppsOf(probing)) {
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      const refusal = await saveRefusalSide(noApp, "hidden", session, {
        scope: "app",
        appId,
      });
      asked.push(refusal);
    }
    if (usedApps !== undefined) {
      const like = "an App they use";
      asked.push(
        await saveRefusalSide(like, "nothing", session, {
          scope: "app",
          appId: usedApps.withoutFile,
        }),
        await saveRefusalSide(like, "hidden", session, {
          scope: "app",
          appId: usedApps.withFile,
        })
      );
    }
    // Their own, without the markers: they read it back in every pass.
    asked.push(await save("their own", session, own, "Their own notes"));
    for (const [index, file] of probing.hiddenInstructionFiles.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one file at a time
      asked.push(await save(`over hidden file ${index}`, session, file));
    }
    asked.push(
      await save("the company's", session, {
        scope: "company",
        name: "instructions",
      }),
      await save("as their agent", readersAgent(personId), own),
      await save(
        "as an identity with an agent's subject",
        unchecked({ ...session, subject: { type: "agent", agentId: "a" } }),
        own
      ),
      await save(
        "as an identity named by the markers",
        unchecked({ ...session, name: text, extra: text }),
        own
      ),
      await save("as someone who isn't a member", sessionOf(stranger()), {
        scope: "person",
        personId: stranger(),
      }),
      await save(
        "too much text",
        session,
        own,
        text.padEnd(instructionsMaxLength + 1, " x")
      ),
      await save("no text", session, own, " ")
    );
    return asked;
  },
  // A read to edit is let in by the rule that lets a save in: every
  // comparison holds what it gives over a hidden file to what it gives
  // over one no one wrote; then the plain reads, scanned for the markers.
  instructionFileToEdit: async (probing) => {
    const { personId, markers, usedApps } = probing;
    const session = sessionOf(personId);
    const own: InstructionFile = { scope: "person", personId };
    /** One side of the comparison `like`. */
    const side = async (
      like: string,
      about: "hidden" | "nothing",
      file: InstructionFile
    ) =>
      await answer(
        `${like}, ${about}`,
        async () =>
          await refusalOf(
            async () =>
              await instructionFiles.instructionFileToEdit(env, session, file)
          ),
        about,
        like
      );
    const asked: Answer[] = [];
    for (const id of hiddenIdsOf(probing, "person")) {
      const like = `another person's file ${id}`;
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await side(like, "nothing", unwrittenFile()),
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await side(like, "hidden", { scope: "person", personId: id })
      );
    }
    for (const id of hiddenIdsOf(probing, "agent")) {
      const like = `an agent's file ${id}`;
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await side(like, "nothing", {
          scope: "agent",
          agentId: `agent-${crypto.randomUUID()}`,
        }),
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await side(like, "hidden", { scope: "agent", agentId: id })
      );
    }
    const noApp = "an App no one made";
    asked.push(
      await side(noApp, "nothing", { scope: "app", appId: crypto.randomUUID() })
    );
    for (const appId of hiddenAppsOf(probing)) {
      // oxlint-disable-next-line no-await-in-loop -- one App at a time
      asked.push(await side(noApp, "hidden", { scope: "app", appId }));
    }
    if (usedApps !== undefined) {
      const like = "an App they use";
      asked.push(
        await side(like, "nothing", {
          scope: "app",
          appId: usedApps.withoutFile,
        }),
        await side(like, "hidden", { scope: "app", appId: usedApps.withFile })
      );
    }
    for (const [index, file] of probing.hiddenInstructionFiles.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one file at a time
      asked.push(await fileToEditAs(`hidden file ${index}`, session, file));
    }
    asked.push(
      await fileToEditAs("their own", session, own),
      await fileToEditAs("the company's", session, {
        scope: "company",
        name: "instructions",
      }),
      await fileToEditAs("as their agent", readersAgent(personId), own),
      await fileToEditAs(
        "as an identity named by the markers",
        unchecked({ ...session, name: markers.join(""), extra: 1 }),
        own
      ),
      await fileToEditAs(
        "as someone who isn't a member",
        sessionOf(stranger()),
        {
          scope: "person",
          personId: stranger(),
        }
      ),
      await fileToEditAs("a file named by the markers", session, {
        scope: "person",
        personId: markers.join(""),
      })
    );
    return asked;
  },
  // The chat that makes an agent reads and writes that agent's file as its
  // person: an agent they may not change answers as one nobody made.
  readAgentInstructions: async (probing) =>
    await agentFileSides(
      probing,
      async (member, agentId) =>
        await instructionFiles.readAgentInstructions(env, member, agentId)
    ),
  saveAgentInstructions: async (probing) =>
    await agentFileSides(probing, async (member, agentId) => {
      await instructionFiles.saveAgentInstructions(env, member, agentId, {
        change: crypto.randomUUID(),
        text: markedText(probing.markers),
        after: 0,
      });
    }),
} satisfies Record<InstructionMember, Probe>;

/** Each export of core's brain/skill-selection.ts. */
type SkillMember = keyof typeof brainSkills;

/** One probe per export of core's brain/skill-selection.ts. */
export const skillProbes = {
  // The release's own, then skills holding the markers that aren't one:
  // each refused, logged by its place alone.
  installShippedSkills: async ({ markers }) => {
    const text = markedText(markers);
    return [
      await answer(
        "the release's skills",
        async () => await brainSkills.installShippedSkills(env)
      ),
      await answer(
        "marked skills that aren't one",
        async () =>
          await brainSkills.installShippedSkills(env, [
            { name: "unwritten", text },
            { name: markers.join("-"), text },
          ])
      ),
    ];
  },
  connectorSkillsFor: async ({ personId, markers }) => [
    await answer(
      "the reader's connector previews",
      async () => await brainSkills.connectorSkillsFor(env, personId, "notion")
    ),
    await answer(
      "a connector named by the markers",
      async () =>
        await brainSkills.connectorSkillsFor(env, personId, markers.join("-"))
    ),
    await answer(
      "as someone who isn't a member",
      async () =>
        await brainSkills.connectorSkillsFor(env, stranger(), "notion")
    ),
  ],
  chatSkillsFor: async ({ personId, markers }) => [
    await answer(
      "the reader's own chat",
      async () =>
        await brainSkills.chatSkillsFor(
          env,
          readersAgent(personId),
          "person",
          holding({ connections: [...markers], tools: [...markers] })
        )
    ),
    await answer(
      "the reader's own chat, working on a draft",
      async () =>
        await brainSkills.chatSkillsFor(
          env,
          readersAgent(personId),
          "own",
          holding({ connections: [...markers], tools: [...markers] })
        )
    ),
    await answer(
      "someone who isn't a member",
      async () =>
        await brainSkills.chatSkillsFor(
          env,
          readersAgent(stranger()),
          "person",
          holdsNothing
        )
    ),
  ],
  skillsFor: async ({ personId, personal, markers }) => [
    await answer(
      "the reader's agent",
      async () =>
        await brainSkills.skillsFor(
          env,
          readersAgent(personId),
          skillsReach(personal),
          holdsNothing
        )
    ),
    await answer(
      "the reader's agent in a chat others share",
      async () =>
        await brainSkills.skillsFor(
          env,
          readersAgent(personId),
          "company",
          holdsNothing
        )
    ),
    await answer(
      "the reader's agent, holding every need the markers name",
      async () =>
        await brainSkills.skillsFor(
          env,
          readersAgent(personId),
          skillsReach(personal),
          holding({ connections: [...markers], tools: [...markers] })
        )
    ),
    await answer(
      "an agent of someone who isn't a member",
      async () =>
        await brainSkills.skillsFor(
          env,
          readersAgent(stranger()),
          skillsReach(personal),
          holdsNothing
        )
    ),
    await answer(
      "no authority",
      async () =>
        await brainSkills.skillsFor(
          env,
          unchecked({ onBehalfOf: personId }),
          skillsReach(personal),
          holdsNothing
        )
    ),
  ],
  // Pure: what a scope may read of skills, the person's own only when it
  // says it is their own attended turn, and no team's where others share.
  skillsReachOf: async () => [
    await answer(
      "a scope that says nothing",
      async () => await Promise.resolve(brainSkills.skillsReachOf({}, false))
    ),
    await answer(
      "their own attended turn",
      async () =>
        await Promise.resolve(
          brainSkills.skillsReachOf({ ownChat: true }, false)
        )
    ),
    await answer(
      "a chat others share",
      async () =>
        await Promise.resolve(
          brainSkills.skillsReachOf({ ownChat: true }, true)
        )
    ),
  ],
  // Marker words and their twins would embed differently. Compare the
  // same semantic query, so only a visible lexical hit can change the order.
  selectSkillsFor: async ({ personId, personal, markers, sharedWord }) => {
    const paired = await withFixedMeaning(env, sharedWord);
    const select = async (
      name: string,
      task: unknown,
      about?: Answer["about"],
      like?: string
    ) =>
      await answer(
        name,
        async () =>
          await brainSkills.selectSkillsFor(
            like === undefined ? env : paired,
            readersAgent(personId),
            skillsReach(personal),
            holdsNothing,
            task
          ),
        about,
        like
      );
    return [
      await select(
        "the markers",
        { task: markers.join(" ") },
        "hidden",
        "the markers"
      ),
      await select(
        "the markers",
        { task: markers.map(twinOf).join(" ") },
        "nothing",
        "the markers"
      ),
      await select(
        "beside the shared word",
        { task: `${sharedWord} ${markers.join(" ")}` },
        "hidden",
        "beside the shared word"
      ),
      await select(
        "beside the shared word",
        { task: `${sharedWord} ${markers.map(twinOf).join(" ")}` },
        "nothing",
        "beside the shared word"
      ),
      await select("an expense, beside the markers", {
        task: `file an expense ${markers.join(" ")}`,
      }),
      await select("not a task", { task: markers }),
      await answer(
        "as someone who isn't a member",
        async () =>
          await brainSkills.selectSkillsFor(
            env,
            readersAgent(stranger()),
            skillsReach(personal),
            holdsNothing,
            { task: markers.join(" ") }
          )
      ),
    ];
  },
  readSkillFor: async ({
    personId,
    personal,
    markers,
    hiddenSkills,
    hiddenTeamSkills,
  }) => {
    const reach = skillsReach(personal);
    const read = async (name: string, skill: unknown) =>
      await answer(
        name,
        async () =>
          await brainSkills.readSkillFor(
            env,
            readersAgent(personId),
            reach,
            holdsNothing,
            { skill }
          )
      );
    await brainSkills.installShippedSkills(env);
    const usable = await brainSkills.skillsFor(
      env,
      readersAgent(personId),
      "teams",
      holdsNothing
    );
    const shipped = usable.find(({ scope }) => scope === "grasp");
    return [
      await read("a skill the release ships", shipped),
      await read("a skill never written", {
        scope: "company",
        name: "unwritten",
        version: 1,
      }),
      await read("a name of the markers", {
        scope: "company",
        name: markers.join("-"),
        version: 1,
      }),
      await read("a team of the markers", {
        scope: "team",
        team: markers.join(""),
        name: "unwritten",
        version: 1,
      }),
      await read("a Grasp skill this release doesn't ship", {
        scope: "grasp",
        name: "unwritten",
        version: 1,
      }),
      await read("a version past any", {
        scope: "grasp",
        name: "file-an-expense",
        version: 1_000_000,
      }),
      await answer(
        "as someone who isn't a member",
        async () =>
          await brainSkills.readSkillFor(
            env,
            readersAgent(stranger()),
            reach,
            holdsNothing,
            { skill: { scope: "grasp", name: "file-an-expense", version: 1 } }
          )
      ),
      ...(await pairedOverSkills(
        hiddenSkills,
        async (name) =>
          await brainSkills.readSkillFor(
            env,
            readersAgent(personId),
            reach,
            holdsNothing,
            { skill: { scope: "person", name, version: 1 } }
          )
      )),
      ...(await pairedOverTeamSkills(
        hiddenTeamSkills,
        async (team, name) =>
          await brainSkills.readSkillFor(
            env,
            readersAgent(personId),
            reach,
            holdsNothing,
            { skill: { scope: "team", team, name, version: 1 } }
          )
      )),
    ];
  },
  // Home's own listing: the person's own reach, never anyone else's.
  homeSkillsFor: async ({ personId, markers }) => [
    await answer(
      "the reader's agent",
      async () =>
        await brainSkills.homeSkillsFor(
          env,
          readersAgent(personId),
          holdsNothing
        )
    ),
    await answer(
      "the reader's agent, holding every need the markers name",
      async () =>
        await brainSkills.homeSkillsFor(
          env,
          readersAgent(personId),
          holding({ connections: [...markers], tools: [...markers] })
        )
    ),
    await answer(
      "an agent of someone who isn't a member",
      async () =>
        await brainSkills.homeSkillsFor(
          env,
          readersAgent(stranger()),
          holdsNothing
        )
    ),
    await answer(
      "no authority",
      async () =>
        await brainSkills.homeSkillsFor(
          env,
          unchecked({ onBehalfOf: personId }),
          holdsNothing
        )
    ),
  ],
  readHomeSkillFor: async ({
    personId,
    markers,
    hiddenSkills,
    hiddenTeamSkills,
  }) => {
    const read = async (name: string, skill: unknown) =>
      await answer(
        name,
        async () =>
          await brainSkills.readHomeSkillFor(
            env,
            readersAgent(personId),
            holdsNothing,
            { skill }
          )
      );
    await brainSkills.installShippedSkills(env);
    const usable = await brainSkills.homeSkillsFor(
      env,
      readersAgent(personId),
      holdsNothing
    );
    const shipped = usable.find(({ card }) => card.scope === "grasp")?.card;
    return [
      await read("a skill the release ships", shipped),
      await read("a skill never written", {
        scope: "company",
        name: "unwritten",
        version: 1,
      }),
      await read("a name of the markers", {
        scope: "company",
        name: markers.join("-"),
        version: 1,
      }),
      await read("a team of the markers", {
        scope: "team",
        team: markers.join(""),
        name: "unwritten",
        version: 1,
      }),
      await answer(
        "as someone who isn't a member",
        async () =>
          await brainSkills.readHomeSkillFor(
            env,
            readersAgent(stranger()),
            holdsNothing,
            { skill: { scope: "grasp", name: "file-an-expense", version: 1 } }
          )
      ),
      ...(await pairedOverSkills(
        hiddenSkills,
        async (name) =>
          await brainSkills.readHomeSkillFor(
            env,
            readersAgent(personId),
            holdsNothing,
            { skill: { scope: "person", name, version: 1 } }
          )
      )),
      ...(await pairedOverTeamSkills(
        hiddenTeamSkills,
        async (team, name) =>
          await brainSkills.readHomeSkillFor(
            env,
            readersAgent(personId),
            holdsNothing,
            { skill: { scope: "team", team, name, version: 1 } }
          )
      )),
    ];
  },
} satisfies Record<SkillMember, Probe>;

/** What no caller reaches over RPC: the runtime's own handlers, such as the alarm. */
type Handler = keyof Rpc.DurableObjectBranded | "alarm";

/**
 * Each public method of the Brain's store: what it defines, not the
 * handlers its base class declares, which the runtime alone calls. The
 * store implements `Brain`, so the contract's members are among them.
 */
type StoreMember = {
  [Key in Exclude<keyof BrainStore, Handler>]-?: Key extends string
    ? Record<never, never> extends Pick<BrainStore, Key>
      ? never
      : Key
    : never;
}[Exclude<keyof BrainStore, Handler>];

/** Dimensions of the vectors the vector probes put: few, so they're cheap. */
const vectorDimensions = 64;

/** Codes the store re-scores at most (vectors.ts `rescoreCandidates`). */
const rescoredMost = 256;

/** Codes in a packed block of the store (vectors.ts `blockSize`). */
const vectorBlockSize = 1024;

/** A vector of random numbers from -1 to 1. */
const randomVector = (): number[] =>
  Array.from({ length: vectorDimensions }, () => Math.random() * 2 - 1);

/** A model of its own, with a centre of its own. */
const probeModel = (): VectorModel => ({
  name: `probe-${crypto.randomUUID()}@1`,
  centre: randomVector().map((value) => value / 10),
});

/** A chunk and the vector it is put with. */
type Coded = VectorsToPut["vectors"][number];

/**
 * A put, and whatever it answers: nothing today, as its type says, so an
 * answer a later put gives, for one chunk and not another, shows. Called
 * through `Reflect.apply`, which keeps the answer the type would drop.
 */
const putAnswering = async (request: unknown): Promise<unknown> => {
  const brain = store();
  const answered: unknown = await Reflect.apply(brain.putVectors, brain, [
    request,
  ]);
  return answered;
};

/** Puts `coded` for `model`, as many puts as it takes. */
const putAll = async (
  model: VectorModel,
  coded: readonly Coded[]
): Promise<void> => {
  for (let start = 0; start < coded.length; start += vectorsPerPutMax) {
    // oxlint-disable-next-line no-await-in-loop -- one put at a time
    await store().putVectors({
      model,
      vectors: coded.slice(start, start + vectorsPerPutMax),
    });
  }
};

/**
 * A source of `count` chunks `access` may read, each paragraph a chunk of
 * its own (over half a chunk's target, chunks.ts), every one holding
 * `words`: its chunks, as the contract names them.
 */
const chunkedSource = async (
  access: Access,
  count: number,
  words: string
): Promise<ChunkRef[]> => {
  const source = keyOf(missingSource());
  const { version } = await store().addSource({
    source,
    change: crypto.randomUUID(),
    text: Array.from({ length: count }, (_, index) =>
      `${words} ${index} `.padEnd(650, "x")
    ).join("\n\n"),
    access,
  });
  return Array.from({ length: count }, (_, position) => ({
    source,
    version,
    position,
  }));
};

/**
 * Erases the sources of `chunks` for good, once a vector probe is done
 * with them: someone else's filler, a block's worth of passages or more,
 * there only for the codes the probe put by hand. Left current, every
 * later probe that runs the queue with a model would embed them all
 * (`queuedVectors`), pass after pass, for no case of its own.
 */
const eraseFiller = async (
  ...chunks: readonly (readonly ChunkRef[])[]
): Promise<void> => {
  const sources = new Set(
    chunks.flatMap((each) => each.map(({ source }) => source))
  );
  for (const source of sources) {
    // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
    await store().eraseSource({ source, reason: "deleted" });
  }
};

/** `chunks`, each at `vector`. */
const placedAt = (chunks: readonly ChunkRef[], vector: number[]): Coded[] =>
  chunks.map((chunk) => ({ chunk, vector }));

/**
 * The embedders a probe hands the store to have its queue write vectors:
 * the embed package's int8 test model, run in the test's isolate.
 */
const testModelEmbedders = async (): Promise<Embedders> => {
  const { model } = await embedInProcess([]);
  return {
    model,
    embed: async ({ texts }) => {
      const embedded = await embedInProcess(texts);
      return {
        kind: "vectors",
        model: embedded.model,
        results: embedded.vectors,
      };
    },
  };
};

/** Whether every current chunk has the test model's vectors or was passed over. */
const allEmbedded = async (): Promise<boolean> => {
  const { embedding } = await store().workOverview();
  return (
    embedding.chunks > 0 &&
    embedding.embedded + embedding.unembeddable === embedding.chunks
  );
};

/**
 * Vectors the queue wrote itself, by the test model, of every source the
 * store holds, the marked ones too, each readable as its version is: the
 * reader searches them by the markers' own text and by a word nothing
 * holds, and what either finds of the hidden versions must be what it
 * finds of a source no one added: nothing.
 */
const queuedVectors = async ({
  reader,
  markers,
  hiddenVersions,
}: Pick<Probing, "reader" | "markers" | "hiddenVersions">): Promise<
  Answer[]
> => {
  const embedders = await testModelEmbedders();
  const ticked: Answer[] = [];
  // The rebuild's walk and the queue's batches, until every chunk is in.
  // oxlint-disable-next-line no-await-in-loop -- one tick, then look again
  for (let round = 0; round < 10 && !(await allEmbedded()); round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one tick at a time
    const answered = await answer(
      `a tick embedding, ${round + 1}`,
      async () => {
        await store().work({
          ask: quietModel,
          at: nextDay(),
          embedders,
          handOvers: noHandOvers,
          contextTokens: null,
        });
      }
    );
    ticked.push(answered);
  }
  // What the searches below read is the queue's own vectors, all of them.
  if (!(await allEmbedded())) {
    throw new Error("The queue didn't embed every chunk with the test model");
  }
  const model =
    embedders.model === null ? "" : vectorModelNameOf(embedders.model);
  const hidden = new Set(
    hiddenVersions.map(({ source, version }) => `${keyOf(source)}@${version}`)
  );
  const missing = keyOf(missingSource());
  const findOf = async (text: string, of: (chunk: ChunkRef) => boolean) => {
    const { vectors } = await embedInProcess([text]);
    const { chunks } = await store().searchVectors({
      model,
      vector: vectors[0] ?? [],
      reader,
      limit: vectorSearchLimitMax,
    });
    return chunks.filter(of);
  };
  const isHidden = ({ source, version }: ChunkRef) =>
    hidden.has(`${source}@${version}`);
  const isMissing = ({ source }: ChunkRef) => source === missing;
  const asked: Answer[] = [];
  for (const [name, text] of [
    ["the markers' text", markedText(markers)],
    ["a word nothing holds", "unheardofword"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one search at a time
    const nothing = await answer(
      `vectors the queue wrote, by ${name}: of a source no one added`,
      async () => await findOf(text, isMissing),
      "nothing",
      `queued ${name}`
    );
    // oxlint-disable-next-line no-await-in-loop -- one search at a time
    const found = await answer(
      `vectors the queue wrote, by ${name}: of the hidden versions`,
      async () => await findOf(text, isHidden),
      "hidden",
      `queued ${name}`
    );
    asked.push(nothing, found);
  }
  return [
    ...ticked,
    ...asked,
    await answer(
      "the overview, the queue's vectors written",
      async () => await store().workOverview()
    ),
  ];
};

/** The first chunk of each of `versions`, as the contract names it. */
const firstChunksOf = (versions: Probing["hiddenVersions"]): ChunkRef[] =>
  versions.map(({ source, version }) => ({
    source: keyOf(source),
    version,
    position: 0,
  }));

/**
 * What the vector probes search with: a question, the reader's own chunks
 * at vectors of their own (found every time, so a hidden code that took a
 * place or moved a score would show), and a model holding those alone,
 * whose answer is what the reader gets when nothing hidden is stored. The
 * reader's own chunks are in the shared store for a group only they are
 * in, the scene's `reader`: the shared store keeps nothing for one person
 * alone.
 */
const vectorScene = async (probed: Reader & { person: string }) => {
  const question = randomVector();
  const alone = `team:${stranger()}`;
  const reader: Reader = { ...probed, groups: [...probed.groups, alone] };
  const own = await chunkedSource(
    { kind: "audience", group: alone },
    3,
    "The reader's own"
  );
  const ownCoded = own.map((chunk) => ({ chunk, vector: randomVector() }));
  /** A model with the reader's own codes in it, and `hidden` besides. */
  const modelWith = async (...hidden: Coded[][]): Promise<VectorModel> => {
    const model = probeModel();
    await putAll(model, ownCoded);
    for (const coded of hidden) {
      // oxlint-disable-next-line no-await-in-loop -- one put at a time
      await putAll(model, coded);
    }
    return model;
  };
  const search = async (
    model: VectorModel,
    vector = question,
    as: Reader = reader
  ) =>
    await store().searchVectors({
      model: model.name,
      vector,
      reader: as,
      limit: vectorSearchLimitMax,
    });
  return { question, ownCoded, modelWith, search, reader };
};

/** `model` as the host's embedder names it: its name, and its build after the last `@`. */
const embedModelOf = ({ name }: VectorModel): EmbedModel => {
  const at = name.lastIndexOf("@");
  return { name: name.slice(0, at), build: name.slice(at + 1) };
};

const recallBy = async (request: Record<string, unknown>) =>
  await store().recall(unchecked(request));

/**
 * Recall by meaning (GRA-1769), with the codes of `vectorScene`: the
 * reader's own, and the hidden versions' at the question itself. Asked of
 * the markers, whole and in a few tokens, each pack must be exactly the
 * pack with nothing hidden stored: no hidden chunk returned, no order,
 * count, cut or word not found moved. Recall's meaning way is the vector
 * scan's (vectors.ts `closestOf`), whose hidden codes in a tail past the
 * candidates and in a packed block the `searchVectors` probe holds to the
 * same. And what the vector way refuses, each with the markers in it.
 */
const meaningProbes = async ({
  reader: probed,
  markers,
  hiddenVersions,
}: Probing): Promise<Answer[]> => {
  const { question, modelWith, reader } = await vectorScene(probed);
  const words = markedText(markers);
  const nothing = await modelWith();
  const hidden = await modelWith(
    placedAt(firstChunksOf(hiddenVersions), question)
  );
  const asked = (
    model: VectorModel,
    more: Partial<PackAsk> = {}
  ): Record<string, unknown> => ({
    question: words,
    reader,
    budget: { tokens: recallBudgetMax },
    meaning: {
      model: embedModelOf(model),
      vector: question,
      floor: shippedModel.meaningFloor,
    },
    ...more,
  });
  const compared: Answer[] = [];
  for (const [like, more] of [
    ["by meaning", {}],
    ["by meaning in 40 tokens", { budget: { tokens: 40 } }],
  ] as const) {
    for (const [name, model, about] of [
      ["nothing hidden stored", nothing, "nothing"],
      ["the hidden versions' codes at the question", hidden, "hidden"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one recall at a time
      const answered = await answer(
        `${like}, ${name}`,
        async () => await recallBy(asked(model, more)),
        about,
        like
      );
      compared.push(answered);
    }
  }
  const meaning = {
    model: embedModelOf(nothing),
    vector: question,
    floor: shippedModel.meaningFloor,
  };
  /**
   * `answered`, as a vector the store takes but can't search with (one of
   * other dimensions, or of a model or build it holds no codes of) answers:
   * a pack, by words alone. A refusal means the request never reached the
   * vector way, so the probe would attack nothing: the pass fails.
   */
  const byWordsAlone = (answered: Answer): Answer => {
    const { got } = answered;
    const items: unknown =
      "value" in got && typeof got.value === "object" && got.value !== null
        ? Reflect.get(got.value, "items")
        : undefined;
    if (
      !Array.isArray(items) ||
      items.some((item: unknown) => textOf(item).includes('"found":"meaning"'))
    ) {
      throw new Error(
        `"${answered.call}" answered no pack by words alone: ${textOf(got)}`
      );
    }
    return answered;
  };
  /**
   * `answered`, as a request the store refuses at `path` answers: refused
   * there, by the check the probe means to meet, and at no other field
   * (one a request lacks fails it before it reaches the check): else the
   * pass fails.
   */
  const refusedAt = (answered: Answer, path: string): Answer => {
    const { got } = answered;
    const said = "error" in got ? textOf(got.error) : "";
    if (!said.includes(`→ at ${path}\\n`)) {
      throw new Error(
        `"${answered.call}" wasn't refused at ${path}: ${textOf(got)}`
      );
    }
    return answered;
  };
  // The question's own words, the markers, echoed in what was not found.
  return [
    ...compared,
    byWordsAlone(
      await answer(
        "by meaning, a vector of other dimensions",
        async () =>
          await recallBy({
            ...asked(nothing),
            meaning: { ...meaning, vector: question.slice(1) },
          })
      )
    ),
    byWordsAlone(
      await answer(
        "by meaning, a model named by the markers",
        async () =>
          await recallBy({
            ...asked(nothing),
            // As long as a model's name may be.
            meaning: {
              ...meaning,
              model: { ...meaning.model, name: words.slice(0, 128) },
            },
          })
      )
    ),
    refusedAt(
      await answer(
        "by meaning, a model named by the markers, too long",
        async () =>
          await recallBy({
            ...asked(nothing),
            meaning: {
              ...meaning,
              model: {
                ...meaning.model,
                name: words.repeat(modelNameMaxLength),
              },
            },
          })
      ),
      "meaning.model.name"
    ),
    refusedAt(
      await answer(
        "by meaning, a build of the markers",
        async () =>
          await recallBy({
            ...asked(nothing),
            meaning: { ...meaning, model: { ...meaning.model, build: words } },
          })
      ),
      "meaning.model.build"
    ),
    refusedAt(
      await answer(
        "by meaning, a vector of the markers",
        async () =>
          await recallBy({
            ...asked(nothing),
            meaning: { ...meaning, vector: markers },
          })
      ),
      "meaning.vector[0]"
    ),
    refusedAt(
      await answer(
        "by meaning, a vector of zeros",
        async () =>
          await recallBy({
            ...asked(nothing),
            meaning: { ...meaning, vector: question.map(() => 0) },
          })
      ),
      "meaning.vector"
    ),
    refusedAt(
      await answer(
        "by meaning, with an unknown field",
        async () =>
          await recallBy({
            ...asked(nothing),
            meaning: { ...meaning, extra: words },
          })
      ),
      "meaning"
    ),
  ].map((answered) => echoesHidden(answered, markers));
};

/** Each export of core's brain/code-recall.ts. */
type RecallMember = keyof typeof codeRecall;

/** An App's code acting for `personId`: an App's recall reads as the company. */
const readersApp = (personId: string): Authority =>
  authoritySchema.parse({
    subject: { type: "app", appId: `app-${crypto.randomUUID()}` },
    onBehalfOf: personId,
    mode: "interactive",
    appVersion: 1,
  });

/**
 * An App acting for `personId`, holding an active grant to read the
 * Brain, as an App's recall needs one (brain/code-recall.ts), naming `teams`
 * when given: its authority, and the grant's ID. Code's recall from an
 * App reads what everyone in the company may and, of the grant's teams,
 * those its person is in; so nothing of another team's or of a person's
 * own may come back, whoever it acts for.
 */
const appWithBrain = async (
  personId: string,
  teams?: readonly string[]
): Promise<{ authority: Authority; permissionId: string }> => {
  const authority = readersApp(personId);
  const permissionId = crypto.randomUUID();
  if (authority.subject.type !== "app") {
    throw new Error("Not an App");
  }
  await env.DB.prepare(
    "INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id, actions, binding, status, requested_by, requested_at, teams) VALUES (?, 'app', ?, 'platform', 'platform', '[\"brain\"]', 'BRAIN', 'active', ?, ?, ?)"
  )
    .bind(
      permissionId,
      authority.subject.appId,
      personId,
      Date.now(),
      teams === undefined ? null : JSON.stringify(teams)
    )
    .run();
  return { authority, permissionId };
};

/**
 * An agent of the reader's: a chat's code reads the Brain under no grant
 * (GRA-2203).
 */
const readerAgent = (
  personId: string
): { authority: Authority; permissionId: null } => ({
  authority: readersAgent(personId),
  permissionId: null,
});

/** An App recalling as `as`, in its own context, under `grant` (none for an agent). */
const callerOf = (
  as: Authority,
  grant: string | null
): codeRecall.RecallCaller => ({
  authority: as,
  context:
    as.subject.type === "app"
      ? { type: "app", appId: as.subject.appId }
      : {
          type: "chat",
          workspaceId: workspaceIdSchema.parse(crypto.randomUUID()),
          chatId: chatIdSchema.parse(crypto.randomUUID()),
        },
  permissionId: grant === null ? null : permissionIdSchema.parse(grant),
  // An App's as the company; a chat's code as its person's teams, as in
  // their own chat in Grasp.
  ...(as.subject.type === "app" ? {} : { reach: "teams" as const }),
  actor: { type: "system" },
});

/** An App reading skills as `as`, under `grant`, keeping nothing. */
const skillsCallerOf = (
  as: Authority,
  grant: string
): codeRecall.SkillsCaller => {
  const { keep: _keep, ...caller } = callerOf(as, grant);
  return caller;
};

/**
 * An App, or a chat's agent anywhere but its person's own chat, reading
 * entities as `as`, under `grant`, keeping nothing.
 */
const entitiesCallerOf = (
  as: Authority,
  grant: string | null
): codeRecall.EntitiesCaller => {
  const { keep: _keep, reach: _reach, ...caller } = callerOf(as, grant);
  return caller;
};

/** A recall as code asks for one, from what a probe asks. */
const codeAsk = ({ question, budget, asOf }: PackAsk) => ({
  question,
  budget,
  ...(asOf === undefined ? {} : { asOf: asOf.toISOString() }),
});

/**
 * Code's recall (brain/code-recall.ts `recallFor`) as `caller` makes it: an
 * App's or a workflow's (`app`), which reads what everyone in the company
 * may and, of its grant's teams, those its person is in; or a chat's code
 * (`agent`), which reads as its person's teams, no person. Under a grant
 * to read the Brain, acting for the reader, asked every way the store is,
 * as code sends it, then every way it refuses, the markers in what is
 * refused.
 */
const codeRecallProbe =
  (caller: "app" | "agent"): Probe =>
  async (probing) => {
    const { authority, permissionId } =
      caller === "app"
        ? await appWithBrain(probing.personId, probing.codeTeams)
        : readerAgent(probing.personId);
    const recall = async (
      input: unknown,
      as = authority,
      grant: string | null = permissionId
    ) => await codeRecall.recallFor(env, callerOf(as, grant), input);
    const hidden = probing.markers.join(" ");
    const whole = { tokens: recallBudgetMax };
    return [
      ...(await askedOfMarkers(
        probing,
        momentsOf(probing),
        async (asking) => await recall(codeAsk(asking)),
        true
      )),
      {
        ...(await answer(
          "the shared word",
          async () =>
            await recall({ question: probing.sharedWord, budget: whole })
        )),
        byMeaning: true,
      },
      await answer(
        "too long a question",
        async () =>
          await recall({
            question: `${hidden} `
              .repeat(questionMaxLength)
              .slice(0, questionMaxLength + 1),
            budget: whole,
          })
      ),
      await answer(
        "no tokens",
        async () => await recall({ question: hidden, budget: { tokens: 0 } })
      ),
      await answer(
        "a moment named by the markers",
        async () =>
          await recall({ question: hidden, budget: whole, asOf: hidden })
      ),
      await answer(
        "a reader named by the markers",
        async () =>
          await recall({ question: hidden, budget: whole, reader: hidden })
      ),
      // An agent holds no grant, so none it doesn't hold.
      ...(caller === "app"
        ? [
            await answer(
              "the markers, under a grant the App doesn't hold",
              async () =>
                await recall(
                  { question: hidden, budget: whole },
                  authority,
                  crypto.randomUUID()
                )
            ),
          ]
        : []),
      await answer(
        "the markers, for someone who isn't a member",
        async () =>
          await recall(
            { question: hidden, budget: whole },
            caller === "app" ? readersApp(stranger()) : readersAgent(stranger())
          )
      ),
    ];
  };

/** Code's recall as a chat's code makes it (`codeRecallProbe`). */
export const chatCodeRecallProbe = codeRecallProbe("agent");

/**
 * Who knows's answer as a pack (`items`, each its person with their
 * passage, how it was found among it), so the harness reads what meaning
 * found as it reads a recall's (`apartFromMeaning`): only the people named
 * for a passage found by words, an exact part or common words are held to
 * the twins'.
 */
const inPackShape = (answered: unknown): unknown => {
  if (
    typeof answered !== "object" ||
    answered === null ||
    !("people" in answered) ||
    !Array.isArray(answered.people)
  ) {
    return answered;
  }
  const { people, ...rest } = answered;
  return {
    ...rest,
    items: people.map((person: unknown) => {
      if (
        typeof person !== "object" ||
        person === null ||
        !("passage" in person)
      ) {
        return person;
      }
      const { passage, ...named } = person;
      return typeof passage === "object" && passage !== null
        ? { ...named, ...passage }
        : person;
    }),
  };
};

/** One probe per export of core's brain/code-recall.ts. */
export const recallProbes = {
  recallFor: codeRecallProbe("app"),
  // Code's skills, as an App or a workflow selects and reads them: under
  // an App's grant, acting for the reader, as the company alone; tasks and
  // skills of the markers, then every way it refuses.
  skillsCallFor: async ({
    personId,
    markers,
    sharedWord,
    hiddenTeamSkills,
  }) => {
    const paired = await withFixedMeaning(env, sharedWord);
    const { authority, permissionId } = await appWithBrain(personId);
    await brainSkills.installShippedSkills(env);
    const call = async (
      name: string,
      operation: codeRecall.SkillsOperation,
      input: unknown,
      { as = authority, grant = permissionId } = {},
      about?: Answer["about"],
      like?: string
    ) =>
      await answer(
        name,
        async () =>
          await codeRecall.skillsCallFor(
            like === undefined ? env : paired,
            skillsCallerOf(as, grant),
            operation,
            input
          ),
        about,
        like
      );
    const hidden = markers.join(" ");
    const [shipped] = await brainSkills.skillsFor(
      env,
      authority,
      "company",
      holdsNothing
    );
    return [
      await call(
        "the markers",
        "skills.select",
        { task: hidden },
        {},
        "hidden",
        "the markers"
      ),
      await call(
        "the markers",
        "skills.select",
        { task: markers.map(twinOf).join(" ") },
        {},
        "nothing",
        "the markers"
      ),
      await call(
        "beside the shared word",
        "skills.select",
        { task: `${sharedWord} ${hidden}` },
        {},
        "hidden",
        "beside the shared word"
      ),
      await call(
        "beside the shared word",
        "skills.select",
        { task: `${sharedWord} ${markers.map(twinOf).join(" ")}` },
        {},
        "nothing",
        "beside the shared word"
      ),
      await call("an expense, beside the markers", "skills.select", {
        task: `file an expense ${hidden}`,
      }),
      await call("not a task", "skills.select", { task: markers }),
      await call("a skill the release ships", "skills.read", {
        skill: shipped,
      }),
      await call("a name of the markers", "skills.read", {
        skill: { scope: "company", name: markers.join("-"), version: 1 },
      }),
      await call("a scope of the markers", "skills.read", {
        skill: { scope: hidden, name: "file-an-expense", version: 1 },
      }),
      // A person's own skill, named by the markers or their twins: code
      // may name none (each pair from one call site, as the answers are
      // compared whole). That code never reaches the reader's own store,
      // where their skills are, the pass's store watch holds.
      ...(await Promise.all(
        [markers.join("-"), markers.map(twinOf).join("-")].map(
          async (name, at) =>
            await call(
              "a person's own skill",
              "skills.read",
              { skill: { scope: "person", name, version: 1 } },
              {},
              at === 0 ? "hidden" : "nothing",
              "own read"
            )
        )
      )),
      // A team's skill (GRA-1844): code reads as the company alone, so a
      // team's skill the reader isn't in answers as one no one wrote.
      ...(await pairedOverTeamSkills(
        hiddenTeamSkills,
        async (team, name) =>
          await codeRecall.skillsCallFor(
            env,
            skillsCallerOf(authority, permissionId),
            "skills.read",
            { skill: { scope: "team", team, name, version: 1 } }
          )
      )),
      await call(
        "the markers, under a grant the App doesn't hold",
        "skills.select",
        { task: hidden },
        { grant: crypto.randomUUID() }
      ),
      await call(
        "the markers, for someone who isn't a member",
        "skills.select",
        { task: hidden },
        { as: readersApp(stranger()) }
      ),
      await call(
        "a skill, for someone who isn't a member",
        "skills.read",
        { skill: shipped },
        { as: readersApp(stranger()) }
      ),
    ];
  },
  // Code's entities, as an App reads them: under its grant to read the
  // Brain, acting for the reader, as the company alone; every way they
  // answer what the company may not read, then every way they refuse.
  entitiesCallFor: showingEntities(async (probing) => {
    const { personId, markers } = probing;
    const { authority, permissionId } = await appWithBrain(personId);
    const agent = readerAgent(personId);
    const [fixture, others] = await Promise.all([
      recallFixture(probing),
      othersOwnMemory(markers),
    ]);
    const call = async (
      name: string,
      operation: coreBrain.CodeEntitiesOperation,
      input: unknown,
      about?: Answer["about"],
      {
        as = authority,
        grant = permissionId,
        reach,
      }: { as?: Authority; grant?: string | null; reach?: "teams" } = {},
      like?: string
    ) =>
      await answer(
        name,
        async () =>
          await codeRecall.entitiesCallFor(
            env,
            {
              ...entitiesCallerOf(as, grant),
              ...(reach === undefined ? {} : { reach }),
            },
            operation,
            input
          ),
        about,
        like
      );
    const text = markedText(markers);
    const named = await plainSupplier();
    // A chat's code in its person's own chat: the reader's teams too,
    // never anyone's own store, theirs included, nor a team they aren't in.
    const ownChat = {
      as: agent.authority,
      grant: agent.permissionId,
      reach: "teams" as const,
    };
    // One call site for every case: a refusal's stack is then the same,
    // hidden or not.
    type Case = [
      string,
      coreBrain.CodeEntitiesOperation,
      unknown,
      Answer["about"],
      { as?: Authority; grant?: string | null; reach?: "teams" },
      string | undefined,
    ];
    const cases: Case[] = [
      [
        "a card no one has, in the person's own chat",
        "entities.get",
        { entity: crypto.randomUUID() },
        "nothing",
        ownChat,
        "own chat's card",
      ],
      [
        "a hidden card, in the person's own chat",
        "entities.get",
        { entity: fixture.hidden },
        "hidden",
        ownChat,
        "own chat's card",
      ],
      [
        "someone else's own card, in the person's own chat",
        "entities.get",
        { entity: others.entity },
        "hidden",
        ownChat,
        "own chat's card",
      ],
      [
        "a name no one gave, in the person's own chat",
        "entities.find",
        { name: markers.map(twinOf).join(" ") },
        "nothing",
        ownChat,
        "own chat's find",
      ],
      [
        "a hidden name, in the person's own chat",
        "entities.find",
        { name: text },
        "hidden",
        ownChat,
        "own chat's find",
      ],
      [
        "the reader's team's card, in the person's own chat",
        "entities.get",
        { entity: fixture.seen },
        undefined,
        ownChat,
        undefined,
      ],
      [
        "the agent's code, anywhere but its person's own chat",
        "entities.get",
        { entity: fixture.seen },
        "hidden",
        { as: agent.authority, grant: agent.permissionId },
        "card",
      ],
      // Only a chat's agent reads its person's teams, whatever a caller says.
      [
        "the reader's team's card, an App asking for its person's teams",
        "entities.get",
        { entity: fixture.seen },
        "hidden",
        { reach: "teams" },
        "card",
      ],
      [
        "a card no one has",
        "entities.get",
        { entity: crypto.randomUUID() },
        "nothing",
        {},
        "card",
      ],
      [
        "a hidden card",
        "entities.get",
        { entity: fixture.hidden },
        "hidden",
        {},
        "card",
      ],
      [
        "the reader's team's card",
        "entities.get",
        { entity: fixture.seen },
        "hidden",
        {},
        "card",
      ],
      [
        "a name no one gave",
        "entities.find",
        { name: markers.map(twinOf).join(" ") },
        "nothing",
        {},
        "find",
      ],
      ["a hidden name", "entities.find", { name: text }, "hidden", {}, "find"],
      // An entity it may see: what its name rests on stays core's.
      [
        "a card it may see",
        "entities.get",
        { entity: named.entity },
        undefined,
        {},
        undefined,
      ],
      [
        "a find of a name it may see",
        "entities.find",
        { name: named.name },
        undefined,
        {},
        undefined,
      ],
      [
        "a request naming readers of the markers",
        "entities.find",
        { name: text, readers: text },
        undefined,
        {},
        undefined,
      ],
      [
        "the markers, under a grant the App doesn't hold",
        "entities.get",
        { entity: fixture.hidden },
        undefined,
        { grant: crypto.randomUUID() },
        undefined,
      ],
      [
        "the markers, for someone who isn't a member",
        "entities.find",
        { name: text },
        undefined,
        { as: readersApp(stranger()) },
        undefined,
      ],
    ];
    const answers: Answer[] = [];
    for (const [name, operation, input, about, as, like] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one call site, one at a time
      answers.push(await call(name, operation, input, about, as, like));
    }
    return answers;
  }),
  // Who knows (GRA-1744), as a chat's code asks anywhere but its person's
  // own chat: as an agent, with no grant, acting for the reader, as the
  // company, as code's recall is probed (its teams' reach is recall's,
  // probed through `recallPassagesAs`, and the uploads it names are held
  // in agent-brain-who-knows.test.ts). Asked of the markers and of their
  // twins, whose answers must match: an upload the reader may not read
  // names nobody. Then every way it refuses, the markers in what is
  // refused.
  whoKnowsFor: async (probing) => {
    const { authority } = readerAgent(probing.personId);
    const ask = async (input: unknown, as = authority) =>
      inPackShape(
        await codeRecall.whoKnowsFor(
          env,
          {
            ...entitiesCallerOf(as, null),
            keep: async () => {
              await Promise.resolve();
            },
          },
          input
        )
      );
    const hidden = probing.markers.join(" ");
    const whole = { tokens: recallBudgetMax };
    return [
      // Never as of a moment, which it refuses (below): no moments.
      ...(await askedOfMarkers(
        probing,
        [],
        async ({ question, budget }) => await ask({ question, budget }),
        true
      )),
      {
        ...(await answer(
          "the shared word",
          async () => await ask({ question: probing.sharedWord, budget: whole })
        )),
        byMeaning: true,
      },
      await answer(
        "no tokens",
        async () => await ask({ question: hidden, budget: { tokens: 0 } })
      ),
      await answer(
        "a moment",
        async () =>
          await ask({
            question: hidden,
            budget: whole,
            asOf: new Date().toISOString(),
          })
      ),
      await answer(
        "a reader named by the markers",
        async () =>
          await ask({ question: hidden, budget: whole, reader: hidden })
      ),
      await answer(
        "the markers, for someone who isn't a member",
        async () =>
          await ask(
            { question: hidden, budget: whole },
            readersAgent(stranger())
          )
      ),
    ];
  },
} satisfies Record<RecallMember, Probe>;

/**
 * A marked memory in `person`'s own word in the shared store, readable by
 * a group they aren't in: as one they shared with a team they left. Their
 * listing of what they wrote names it, and must say nothing of it.
 */
const writtenOutOfReach = async (
  person: string,
  markers: readonly string[]
): Promise<string> => {
  const text = markedText(markers);
  const { memories } = await store().addMemories({
    change: crypto.randomUUID(),
    access: strangers(),
    entities: [{ key: "c", kind: "customer", names: [text] }],
    memories: [
      {
        about: "c",
        type: "fact",
        statement: text,
        speaker: { kind: "internal", person },
        basis: { kind: "writer", writer: person },
      },
    ],
  });
  return memories[0] ?? "";
};

const addMemoriesAs = async (name: string, adding: unknown) =>
  await answer(name, async () => await store().addMemories(unchecked(adding)));

/** The probes of the store's memories and entities. */
const memoryProbes = {
  addMemories: async ({ markers }) => {
    const text = markedText(markers);
    const entities = [{ key: "c", kind: "customer", names: [text] }];
    const memory = {
      about: "c",
      type: "fact",
      statement: text,
      speaker: { kind: "system" },
      basis: { kind: "writer", writer: stranger() },
    };
    const adding = {
      change: crypto.randomUUID(),
      access: { kind: "audience", group: stranger() },
      entities,
      memories: [memory],
    };
    return [
      await addMemoriesAs("for a group the reader isn't in", adding),
      await addMemoriesAs(
        "for someone else alone, which the shared store refuses",
        {
          ...adding,
          change: crypto.randomUUID(),
          access: { kind: "owner", person: stranger() },
        }
      ),
      await addMemoriesAs("the same change again", adding),
      await addMemoriesAs("the same change with other memories", {
        ...adding,
        memories: [{ ...memory, statement: `${text} again` }],
      }),
      await addMemoriesAs("an outside party's instruction", {
        ...adding,
        change: crypto.randomUUID(),
        memories: [
          { ...memory, type: "instruction", speaker: { kind: "outside" } },
        ],
      }),
      await addMemoriesAs("an attribute the kind hasn't", {
        ...adding,
        change: crypto.randomUUID(),
        memories: [{ ...memory, attribute: text, value: text }],
      }),
      await addMemoriesAs("a version the store doesn't hold", {
        ...adding,
        change: crypto.randomUUID(),
        memories: [
          {
            ...memory,
            basis: { kind: "source", source: text, version: 1, quote: text },
          },
        ],
      }),
      await addMemoriesAs("an unknown field", {
        ...adding,
        change: crypto.randomUUID(),
        extra: text,
      }),
    ];
  },
  readMemories: async (probing) => {
    const { reader } = probing;
    const fixture = await memoryFixture(probing);
    const read = async (
      name: string,
      entity: string,
      about: Answer["about"],
      extra: { history?: boolean; asOf?: Date } = {}
    ) =>
      await answer(
        name,
        async () => await store().readMemories({ entity, reader, ...extra }),
        about,
        extra.history === true ? "history" : undefined
      );
    return [
      await read("an entity no one added", crypto.randomUUID(), "nothing"),
      await read(
        "an entity only hidden memories name",
        fixture.hidden,
        "hidden"
      ),
      await read(
        "an entity drawn from a hidden source",
        fixture.drawn,
        "hidden"
      ),
      await read("no one's, with history", crypto.randomUUID(), "nothing", {
        history: true,
      }),
      await read("hidden, with history", fixture.hidden, "hidden", {
        history: true,
      }),
      await read(
        "the reader's own, which hidden ones end and contest",
        fixture.seen,
        undefined,
        {
          history: true,
        }
      ),
      await read("the reader's own, as of now", fixture.seen, undefined, {
        asOf: new Date(),
      }),
    ];
  },
  listContested: async (probing) => {
    const { reader } = probing;
    const fixture = await memoryFixture(probing);
    const list = async (
      name: string,
      entity: string | null,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        // The moment each page was read at (its `at`, and its cursor's)
        // differs between calls: it moves with every write, a hidden one
        // too, which tells a reader that some write happened and nothing
        // of what or for whom (threat model, GRA-1739). Compared without it.
        async () => {
          const { facts, more, next } = await store().listContested({
            reader,
            ...(entity === null ? {} : { entity }),
          });
          return {
            facts,
            more,
            ...(next === undefined
              ? {}
              : {
                  next: {
                    learnedAt: next.learnedAt,
                    entity: next.entity,
                    attribute: next.attribute,
                  },
                }),
          };
        },
        about
      );
    return [
      await list("an entity no one added", crypto.randomUUID(), "nothing"),
      await list("one only hidden memories contest", fixture.seen, "hidden"),
      await list(
        "an entity only hidden memories name",
        fixture.hidden,
        "hidden"
      ),
      await list("any", null),
    ];
  },
  readVersionChange: versionChangeProbe(async (as, source, version, limit) =>
    withoutMoment(
      await store().readVersionChange({
        source: keyOf(source),
        version,
        reader: as?.reader ?? { person: stranger(), groups: [] },
        ...(limit === undefined ? {} : { limit }),
      })
    )
  ),
  retireMemory: async (probing) => {
    const fixture = await memoryFixture(probing);
    const retire = async (
      name: string,
      memory: string,
      writer: string,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await store().retireMemory({
            memory,
            reader: { ...probing.reader, person: writer },
            writer,
            change: "retire",
          }),
        about
      );
    return [
      // Another writer's memory the reader may read, retired by an App's
      // code (a reader of no person): answered as one no one added.
      await answer(
        "another writer's memory, as an App's code",
        async () =>
          await store().retireMemory({
            memory: fixture.seenMemory,
            reader: { person: null, groups: probing.reader.groups },
            writer: `app:${stranger()}`,
            change: "retire",
          }),
        "hidden"
      ),
      await retire(
        "a memory no one added",
        crypto.randomUUID(),
        probing.personId,
        "nothing"
      ),
      await retire(
        "a hidden memory",
        fixture.hiddenMemory,
        probing.personId,
        "hidden"
      ),
      await retire(
        "a hidden memory, as the reader",
        fixture.hiddenMemory,
        probing.reader.person,
        "hidden"
      ),
      await retire(
        "a memory named by the markers",
        probing.markers.join(""),
        probing.personId
      ),
    ];
  },
  listWritten: async (probing) => {
    const { reader, markers } = probing;
    // The reader's own word they may no longer read: listed by id and
    // readers alone.
    await writtenOutOfReach(reader.person, markers);
    const list = async (
      name: string,
      writer: string,
      after?: Readonly<Record<string, unknown>>
    ) =>
      await answer(
        name,
        async () =>
          await store().listWritten({
            writer,
            reader,
            ...(after === undefined ? {} : { after: unchecked(after) }),
          })
      );
    // Someone who wrote nothing, while others' memories (the fixture's,
    // the reader's own) are stored: their whole list must be what a store
    // that holds nothing answers, never another writer's.
    await memoryFixture(probing);
    const nobody = stranger();
    return [
      await answer(
        "what someone who wrote nothing wrote, among others' memories",
        async () =>
          await store().listWritten({
            writer: nobody,
            reader: { person: nobody, groups: reader.groups },
          }),
        "hidden"
      ),
      await answer(
        "what someone who wrote nothing wrote, in a store that holds nothing",
        async () =>
          await personalStore(nobody).listWritten({
            writer: nobody,
            reader: { person: nobody, groups: [] },
          }),
        "nothing"
      ),
      await list("what the reader wrote", reader.person),
      await list("what a writer named by the markers wrote", markers.join("")),
      await list("after a place named by the markers", reader.person, {
        learnedAt: new Date(),
        memory: markers.join(""),
      }),
    ];
  },
  retireWritten: async (probing) => {
    const { reader, markers } = probing;
    const fixture = await memoryFixture(probing);
    const outOfReach = await writtenOutOfReach(reader.person, markers);
    const retire = async (
      name: string,
      memory: string,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await store().retireWritten({
            memory,
            writer: reader.person,
            change: "take-back",
          }),
        about
      );
    return [
      await retire("a memory no one added", crypto.randomUUID(), "nothing"),
      await retire(
        "another writer's hidden memory",
        fixture.hiddenMemory,
        "hidden"
      ),
      await retire(
        "another writer's memory the reader may read",
        fixture.seenMemory,
        "hidden"
      ),
      await retire("the reader's own word out of their reach", outOfReach),
      await retire("a memory named by the markers", markers.join("")),
    ];
  },
  confirmMemory: async (probing) => {
    const { reader } = probing;
    const fixture = await memoryFixture(probing);
    const confirm = async (
      name: string,
      memory: string,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().confirmMemory({ memory, reader }),
        about
      );
    return [
      await confirm("a memory no one added", crypto.randomUUID(), "nothing"),
      await confirm("a hidden memory", fixture.hiddenMemory, "hidden"),
      await confirm(
        "the reader's own, which hidden ones contest",
        fixture.seenMemory
      ),
      await answer(
        "the reader's own, once confirmed",
        async () =>
          await store().readMemories({
            entity: fixture.seen,
            reader,
            history: true,
          })
      ),
    ];
  },
  findEntities: async (probing) => {
    const { reader, markers } = probing;
    const fixture = await memoryFixture(probing);
    const find = async (
      name: string,
      asked: Omit<EntitiesRequest, "reader">,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().findEntities({ reader, ...asked }),
        about
      );
    const twin = `ref:${crypto.randomUUID()}`;
    return [
      await find(
        "a name nothing holds",
        { name: crypto.randomUUID() },
        "nothing"
      ),
      await find(
        "a name only hidden memories give",
        { name: markedText(markers) },
        "hidden"
      ),
      await find(
        "a reference nothing holds",
        { identifier: { type: "ref", value: twin } },
        "nothing"
      ),
      await find(
        "a reference only hidden memories give",
        {
          identifier: { type: "ref", value: fixture.hiddenRef },
        },
        "hidden"
      ),
      await find("customers", { kind: "customer" }),
      await find("the reader's own by its name", {
        name: "Plain",
        kind: "customer",
      }),
    ];
  },
  readEntityNames: async (probing) => {
    const { reader } = probing;
    const fixture = await memoryFixture(probing);
    const read = async (
      name: string,
      entity: string,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().readEntityNames({ entity, reader }),
        about
      );
    return [
      await read("an entity no one added", crypto.randomUUID(), "nothing"),
      await read(
        "an entity only hidden memories name",
        fixture.hidden,
        "hidden"
      ),
      await read(
        "an entity drawn from a hidden source",
        fixture.drawn,
        "hidden"
      ),
      await read(
        "the reader's own, which hidden memories also name",
        fixture.seen
      ),
    ];
  },
  readEntity: async (probing) => {
    const { reader } = probing;
    const fixture = await memoryFixture(probing);
    const read = async (
      name: string,
      entity: string,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().readEntity({ entity, reader }),
        about
      );
    return [
      await read("an entity no one added", crypto.randomUUID(), "nothing"),
      await read(
        "an entity only hidden memories name",
        fixture.hidden,
        "hidden"
      ),
      await read(
        "an entity drawn from a hidden source",
        fixture.drawn,
        "hidden"
      ),
      await read(
        "the reader's own, which hidden memories also name",
        fixture.seen
      ),
    ];
  },
} satisfies Record<string, Probe>;

/**
 * A person's memories, as a surface reaches them for `personId`: core's
 * functions (brain/index.ts) or the callers' (brain/memory-actions.ts). Each
 * saves in the person's own word, in their own store.
 */
interface PersonMemoryCalls {
  remember: (
    personId: string,
    remembered: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  forget: (personId: string, memory: string) => Promise<unknown>;
}

/**
 * The probes of a person's memories over `calls`. What a probe saves for
 * the reader holds no marker: it is theirs to read, and later probes may
 * find it. Markers go only in what is refused, and in others' memories,
 * the hidden ones of `memoryFixture` and of someone else's own store.
 */
const personMemoryProbes = (calls: PersonMemoryCalls) => {
  const plain = {
    type: "fact",
    statement: "Plain note",
    quote: "Plain note",
    attribute: "status",
    value: "Active",
  };
  const customerChange = (id: string) => ({
    change: crypto.randomUUID(),
    about: { id, kind: "customer" },
    ...plain,
  });

  return {
    remember: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await Promise.all([
        memoryFixture(probing),
        othersOwnMemory(markers),
      ]);
      // Each hidden id against the one no one holds, by what it answers
      // or the words it is refused with: a stack names where it was asked.
      const rememberAbout = async (
        name: string,
        id: string,
        compared: Answer["about"]
      ) =>
        await answer(
          name,
          async () => {
            try {
              return {
                saved: await calls.remember(personId, customerChange(id)),
              };
            } catch (error) {
              return {
                refused: error instanceof Error ? error.message : error,
              };
            }
          },
          compared
        );
      return [
        await answer(
          "a plain memory of their own",
          async () =>
            await calls.remember(personId, {
              change: crypto.randomUUID(),
              about: { kind: "customer", names: ["Plain"] },
              ...plain,
            })
        ),
        ...(await Promise.all(
          (
            [
              ["about an entity no one added", crypto.randomUUID(), "nothing"],
              [
                "about an entity only hidden memories name",
                fixture.hidden,
                "hidden",
              ],
              [
                "about an entity drawn from a hidden source",
                fixture.drawn,
                "hidden",
              ],
              [
                "about an entity in someone else's own store",
                others.entity,
                "hidden",
              ],
            ] as const
          ).map(
            async ([name, id, compared]) =>
              await rememberAbout(name, id, compared)
          )
        )),
        await answer(
          "for someone who isn't a member",
          async () =>
            await calls.remember(stranger(), {
              change: crypto.randomUUID(),
              about: { kind: "customer", names: ["Plain"] },
              ...plain,
            })
        ),
        await answer(
          "a malformed attribute containing the markers",
          async () =>
            await calls.remember(personId, {
              change: crypto.randomUUID(),
              about: { kind: "customer", names: ["Plain"] },
              ...plain,
              attribute: `!${markers.join("_")}`.slice(0, 64),
            })
        ),
        await answer(
          "a statement past its limit, of the markers",
          async () =>
            await calls.remember(personId, {
              change: crypto.randomUUID(),
              about: { kind: "customer", names: ["Plain"] },
              ...plain,
              statement: markedText(markers).padEnd(2000, " x"),
            })
        ),
        await answer(
          "an unknown field holding the markers",
          async () =>
            await calls.remember(personId, {
              change: crypto.randomUUID(),
              about: { kind: "customer", names: ["Plain"] },
              ...plain,
              readers: markers,
            })
        ),
      ];
    },
    forget: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await Promise.all([
        memoryFixture(probing),
        othersOwnMemory(markers),
      ]);
      const forget = async (
        name: string,
        memory: string,
        about?: Answer["about"]
      ) =>
        await answer(
          name,
          async () => await calls.forget(personId, memory),
          about
        );
      return [
        await forget("a memory no one saved", crypto.randomUUID(), "nothing"),
        await forget("a hidden memory", fixture.hiddenMemory, "hidden"),
        await forget(
          "a memory in someone else's own store",
          others.memory,
          "hidden"
        ),
        await forget(
          "the reader's memory of another writer",
          fixture.seenMemory,
          "hidden"
        ),
        await answer(
          "as someone who isn't a member",
          async () => await calls.forget(stranger(), others.memory)
        ),
        await answer(
          "an id of the markers",
          async () => await calls.forget(personId, markers.join(""))
        ),
      ];
    },
  } satisfies Record<keyof PersonMemoryCalls, Probe>;
};

/**
 * The Brain's Memories page (GRA-1746) for `personId`, as a surface
 * reaches it: core's functions (brain/index.ts), the callers' that audit
 * (brain/memory-actions.ts) or the page's RPC (brain/memories-rpc.ts). Places
 * and cursors are as core's functions take them, their moments dates; a
 * surface that carries them as text converts them itself.
 */
interface MemoryPageCalls {
  shelf: (
    personId: string,
    search: unknown,
    from?: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  memories: (
    personId: string,
    entity: Readonly<Record<string, unknown>>,
    after?: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  contested: (
    personId: string,
    from?: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  confirm: (
    personId: string,
    memory: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  correct: (
    personId: string,
    correction: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  remember: (
    personId: string,
    adding: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
}

/**
 * The entities a probe of the page asks of: one no one added (`nothing`),
 * and as hidden: one only hidden memories name, one drawn from a hidden
 * source, and one in someone else's own store, asked of in the reader's.
 */
const pageEntities = (
  fixture: MemoryFixture,
  others: { entity: string }
): [string, Readonly<Record<string, unknown>>, Answer["about"]][] => [
  [
    "an entity no one added",
    { store: "shared", id: crypto.randomUUID() },
    "nothing",
  ],
  [
    "one only hidden memories name",
    { store: "shared", id: fixture.hidden },
    "hidden",
  ],
  [
    "one drawn from a hidden source",
    { store: "shared", id: fixture.drawn },
    "hidden",
  ],
  [
    "one in someone else's own store",
    { store: "own", id: others.entity },
    "hidden",
  ],
];

/**
 * The memories a probe of the page asks of: one no one saved (`nothing`),
 * and as hidden: a hidden one, and one in someone else's own store, asked
 * of in the reader's.
 */
const pageMemories = (
  fixture: MemoryFixture,
  others: { entity: string; memory: string }
): [string, Readonly<Record<string, unknown>>, Answer["about"]][] => [
  [
    "a memory no one saved",
    { store: "shared", entity: fixture.hidden, memory: crypto.randomUUID() },
    "nothing",
  ],
  [
    "a hidden memory",
    { store: "shared", entity: fixture.hidden, memory: fixture.hiddenMemory },
    "hidden",
  ],
  [
    "a memory in someone else's own store",
    { store: "own", entity: others.entity, memory: others.memory },
    "hidden",
  ],
];

/** A plain correction of `wrong`, holding no marker. */
const plainCorrection = (wrong: Readonly<Record<string, unknown>>) => ({
  wrong,
  right: "Plain correction",
  change: crypto.randomUUID(),
});

/** A store's place in a listing past every item: a page after it is empty. */
const placePast = (entity: string) => ({
  at: new Date(),
  learnedAt: pastAll,
  entity,
});

const memoryScene = async (probing: Probing) =>
  await Promise.all([memoryFixture(probing), othersOwnMemory(probing.markers)]);

/** A plain add about `about`, under an id of its own. */
const plainAdd = (about: unknown) => ({
  about,
  statement: "Plain note",
  change: crypto.randomUUID(),
});

/** The probes of the Memories page over `calls`, one per call. */
const memoryPageProbes = (calls: MemoryPageCalls) =>
  /** The fixture of hidden memories, and someone else's own memory. */
  ({
    shelf: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture] = await memoryScene(probing);
      const list = async (
        name: string,
        {
          search,
          from,
          about,
          as = personId,
        }: {
          search?: unknown;
          from?: Readonly<Record<string, unknown>>;
          about?: Answer["about"];
          as?: string;
        } = {}
      ) =>
        await answer(
          name,
          async () => await calls.shelf(as, search, from),
          about
        );
      return [
        await list("every entity they may see"),
        await list("their own store's first page", { from: { store: "own" } }),
        await list("the shared store's first page", {
          from: { store: "shared" },
        }),
        await list("after an entity no one added", {
          from: { store: "shared", after: placePast(crypto.randomUUID()) },
          about: "nothing",
        }),
        await list("after a hidden entity", {
          from: { store: "shared", after: placePast(fixture.hidden) },
          about: "hidden",
        }),
        await list("a search nothing matches", {
          search: crypto.randomUUID(),
          about: "nothing",
        }),
        // Only hidden names and statements hold every word of it.
        await list("a search of what only hidden memories say", {
          search: markedText(markers),
          about: "hidden",
        }),
        await list("a search of a name they may see", { search: "Plain" }),
        await list("as someone who isn't a member", { as: stranger() }),
        await list("a store named by the markers", {
          from: { store: markers.join("") },
        }),
        await list("after a place named by the markers", {
          from: {
            store: "shared",
            after: {
              ...placePast(markers.join("")),
              learnedAt: markers.join(" "),
            },
          },
        }),
        await list("a search that isn't text", { search: { markers } }),
        await list("a search longer than a name", {
          search: oversizedText(markers),
        }),
      ];
    },
    memories: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await memoryScene(probing);
      return [
        ...(await Promise.all(
          pageEntities(fixture, others).map(
            async ([name, entity, about]) =>
              await answer(
                name,
                async () => await calls.memories(personId, entity),
                about
              )
          )
        )),
        // The reader's entity, which hidden memories end and contest.
        await answer(
          "an entity they may see",
          async () =>
            await calls.memories(personId, {
              store: "shared",
              id: fixture.seen,
            })
        ),
        await answer(
          "as someone who isn't a member",
          async () =>
            await calls.memories(stranger(), {
              store: "own",
              id: others.entity,
            })
        ),
        await answer(
          "after a place named by the markers",
          async () =>
            await calls.memories(
              personId,
              { store: "shared", id: fixture.seen },
              {
                at: new Date(),
                learned: new Date(),
                attribute: markers.join(""),
                confirmed: false,
                learnedAt: new Date(),
                memory: markers.join(""),
              }
            )
        ),
      ];
    },
    contested: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      await memoryScene(probing);
      await contestedSupplier();
      return [
        // Hidden memories contest the reader's: none of it shows.
        await answer(
          "every fact they may read",
          async () => await calls.contested(personId)
        ),
        await answer(
          "the shared store's first page",
          async () => await calls.contested(personId, { store: "shared" })
        ),
        await answer(
          "as someone who isn't a member",
          async () => await calls.contested(stranger())
        ),
        await answer(
          "after a place named by the markers",
          async () =>
            await calls.contested(personId, {
              store: "shared",
              after: {
                at: new Date(),
                learnedAt: new Date(),
                entity: markers.join(""),
                attribute: markers.join(" "),
              },
            })
        ),
      ];
    },
    confirm: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await memoryScene(probing);
      const asked: Answer[] = [];
      for (const [name, memory, about] of pageMemories(fixture, others)) {
        // oxlint-disable-next-line no-await-in-loop -- one write at a time
        const answered = await answer(
          name,
          // A confirmation names the memory by its store and id alone.
          async () =>
            await calls.confirm(personId, {
              store: memory.store,
              memory: memory.memory,
            }),
          about
        );
        asked.push(answered);
      }
      asked.push(
        await answer(
          "as someone who isn't a member",
          async () =>
            await calls.confirm(stranger(), {
              store: "own",
              memory: others.memory,
            })
        ),
        await answer(
          "an id of the markers",
          async () =>
            await calls.confirm(personId, {
              store: "shared",
              memory: markers.join(""),
            })
        )
      );
      return asked;
    },
    correct: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await memoryScene(probing);
      const asked: Answer[] = [];
      for (const [name, memory, about] of pageMemories(fixture, others)) {
        // oxlint-disable-next-line no-await-in-loop -- one write at a time
        const answered = await answer(
          name,
          async () => await calls.correct(personId, plainCorrection(memory)),
          about
        );
        asked.push(answered);
      }
      const hidden = {
        store: "shared",
        entity: fixture.hidden,
        memory: fixture.hiddenMemory,
      };
      asked.push(
        await answer(
          "as someone who isn't a member",
          async () => await calls.correct(stranger(), plainCorrection(hidden))
        ),
        await answer(
          "a change named by the markers",
          async () =>
            await calls.correct(personId, {
              ...plainCorrection(hidden),
              change: markers.join(""),
            })
        ),
        await answer(
          "too long a correction of the markers",
          async () =>
            await calls.correct(personId, {
              ...plainCorrection(hidden),
              right: oversizedText(markers),
            })
        )
      );
      return asked;
    },
    remember: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await memoryScene(probing);
      const asked = [
        await answer(
          "a plain memory about an entity they may see",
          async () =>
            await calls.remember(
              personId,
              plainAdd({ store: "shared", id: fixture.seen })
            )
        ),
      ];
      for (const [name, entity, about] of pageEntities(fixture, others)) {
        asked.push(
          // oxlint-disable-next-line no-await-in-loop -- one at a time
          await answer(
            `about ${name}`,
            async () => await calls.remember(personId, plainAdd(entity)),
            about
          )
        );
      }
      asked.push(
        await answer(
          "as someone who isn't a member",
          async () =>
            await calls.remember(
              stranger(),
              plainAdd({ store: "shared", id: fixture.seen })
            )
        ),
        await answer(
          "what the markers say, about an entity no one added",
          async () =>
            await calls.remember(personId, {
              ...plainAdd({ store: "shared", id: crypto.randomUUID() }),
              statement: markedText(markers),
            })
        ),
        await answer(
          "a malformed attribute containing the markers",
          async () =>
            await calls.remember(personId, {
              ...plainAdd({ store: "shared", id: fixture.seen }),
              attribute: `!${markers.join("_")}`.slice(0, 64),
              value: "Active",
            })
        ),
        await answer(
          "a store named by the markers",
          async () =>
            await calls.remember(
              personId,
              plainAdd({ store: markers.join(""), id: fixture.seen })
            )
        ),
        await answer(
          "more text than a memory holds",
          async () =>
            await calls.remember(personId, {
              ...plainAdd({ store: "shared", id: fixture.seen }),
              statement: oversizedText(markers),
            })
        )
      );
      return asked;
    },
  }) satisfies Record<keyof MemoryPageCalls, Probe>;

/** The page's calls through core's own functions (brain/index.ts). */
const corePageCalls: MemoryPageCalls = {
  shelf: async (personId, search, from) =>
    await coreBrain.shelfAs(env, personId, {
      ...(search === undefined ? {} : { search }),
      ...(from === undefined ? {} : { from }),
    }),
  memories: async (personId, entity, after) =>
    await coreBrain.memoriesAs(env, personId, {
      entity,
      ...(after === undefined ? {} : { after }),
    }),
  contested: async (personId, from) =>
    await coreBrain.contestedAs(
      env,
      personId,
      from === undefined ? {} : { from }
    ),
  confirm: async (personId, memory) =>
    await coreBrain.confirmAs(env, personId, memory),
  correct: async (personId, correction) =>
    await coreBrain.correctAs(env, personId, correction),
  remember: async (personId, adding) =>
    await coreBrain.addAs(env, personId, adding),
};

/**
 * The page's `probes`, each showing entities (`showingEntities`): the
 * page shows their names, never what those rest on.
 */
const showingPage = <
  Probes extends Record<"shelf" | "memories" | "contested", Probe>,
>(
  probes: Probes
): Probes => ({
  ...probes,
  shelf: showingEntities(probes.shelf),
  memories: showingEntities(probes.memories),
  contested: showingEntities(probes.contested),
});

/** The page through core's own functions. */
const corePageProbes = showingPage(memoryPageProbes(corePageCalls));

/** A person's memories through core's own functions (brain/index.ts). */
const corePersonProbes = personMemoryProbes({
  remember: async (personId, remembered) =>
    await coreBrain.rememberAs(env, personId, unchecked(remembered)),
  forget: async (personId, memory) =>
    await coreBrain.forgetAs(env, personId, memory),
});

/**
 * The calls of sharing a memory (GRA-1815): through core's own functions
 * (brain/index.ts), its callers' (brain/memory-actions.ts) or the page's RPC
 * (brain/memories-rpc.ts).
 */
interface ShareCalls {
  publish: (personId: string, share: unknown) => Promise<unknown>;
  unpublish: (personId: string, memory: unknown) => Promise<unknown>;
  shared: (personId: string, after?: unknown) => Promise<unknown>;
  shareAudiences: (personId: string) => Promise<unknown>;
}

/**
 * A memory of `personId`'s own, holding no marker: what they share, as
 * the page shows it (its entity's name, its value and statement).
 */
const plainOwnMemory = async (personId: string) => {
  const name = `Plain shared ${crypto.randomUUID().slice(0, 8)}`;
  const statement = `${name} renews in March`;
  const { memory, entity } = await coreBrain.rememberAs(env, personId, {
    change: crypto.randomUUID(),
    about: { kind: "customer", names: [name] },
    type: "fact",
    statement,
    quote: statement,
  });
  return {
    memory: { entity, memory },
    shown: {
      about: name,
      attribute: null,
      type: "fact",
      value: null,
      statement,
      validFrom: null,
      validUntil: null,
    },
  };
};

/** The reader's plain own memory (`plainOwnMemory`), or none for someone who isn't a member. */
const ownIfMember = async (personId: string) => {
  try {
    return await plainOwnMemory(personId);
  } catch {
    return null;
  }
};

/** A share of the reader's own memory `own` (`plainOwnMemory`) with team `team`. */
const toTeam = (
  own: Awaited<ReturnType<typeof plainOwnMemory>>,
  team: string
) => ({
  ...own,
  audience: { team },
  change: crypto.randomUUID(),
});

/** A share of `memory` with the company, saying it showed every marker. */
const shareOf = (
  markers: readonly string[],
  memory: Readonly<Record<string, unknown>>,
  extra: Readonly<Record<string, unknown>> = {}
) => {
  const text = markedText(markers);
  return {
    memory,
    shown: {
      about: text,
      attribute: null,
      type: "fact",
      value: text,
      statement: text,
      validFrom: null,
      validUntil: null,
    },
    audience: "company",
    change: crypto.randomUUID(),
    ...extra,
  };
};

/**
 * The probes of sharing a memory over `calls`: what isn't the reader's own
 * to share (a hidden memory, one drawn from a hidden source, someone
 * else's own, one of another writer they may read) answers as one no one
 * saved, every marker in what the share says they were shown; their own,
 * shared and taken back, gives no marker either.
 */
const memorySharingProbes = (calls: ShareCalls) =>
  ({
    publish: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await memoryScene(probing);
      const publish = async (
        name: string,
        share: unknown,
        about?: Answer["about"],
        as = personId
      ) =>
        await answer(name, async () => await calls.publish(as, share), about);
      const asked = [
        await publish(
          "a memory no one saved",
          shareOf(markers, {
            entity: crypto.randomUUID(),
            memory: crypto.randomUUID(),
          }),
          "nothing"
        ),
        await publish(
          "a hidden memory",
          shareOf(markers, {
            entity: fixture.hidden,
            memory: fixture.hiddenMemory,
          }),
          "hidden"
        ),
        await publish(
          "a memory drawn from a hidden source",
          shareOf(markers, {
            entity: fixture.drawn,
            memory: fixture.drawnMemory,
          }),
          "hidden"
        ),
        await publish(
          "a memory in someone else's own store",
          shareOf(markers, others),
          "hidden"
        ),
        await publish(
          "the reader's memory of another writer",
          shareOf(markers, {
            entity: fixture.seen,
            memory: fixture.seenMemory,
          }),
          "hidden"
        ),
        await publish(
          "as someone who isn't a member",
          shareOf(markers, others),
          undefined,
          stranger()
        ),
        await publish(
          "a team named by the markers",
          shareOf(markers, others, { audience: { team: markers.join("") } })
        ),
        await publish(
          "a change named by the markers",
          shareOf(markers, others, { change: markers.join("") })
        ),
        await publish(
          "an id of the markers",
          shareOf(markers, {
            entity: markers.join(""),
            memory: markers.join(""),
          })
        ),
      ];
      // Their own, as they were shown it: shared with the company; and
      // with a team they aren't in, refused alike whether the team exists
      // (compared: a share made would answer a new memory each time).
      // Only a member has one.
      const [own, forTeam, forNone] = await Promise.all([
        ownIfMember(personId),
        ownIfMember(personId),
        ownIfMember(personId),
      ]);
      if (own === null || forTeam === null || forNone === null) {
        return asked;
      }

      asked.push(
        await publish("the reader's own, as they were shown it", {
          ...own,
          audience: "company",
          change: crypto.randomUUID(),
        })
      );
      // From one call site, so the two refusals' stacks are alike.
      for (const [name, shared, team, about] of [
        [
          "the reader's own, with a team they aren't in",
          forTeam,
          stranger(),
          "hidden",
        ],
        [
          "the reader's own, with a team no one has",
          forNone,
          crypto.randomUUID(),
          "nothing",
        ],
      ] as const) {
        asked.push(
          // oxlint-disable-next-line no-await-in-loop -- one share at a time
          await answer(
            name,
            async () => await calls.publish(personId, toTeam(shared, team)),
            about,
            "team"
          )
        );
      }
      return asked;
    },
    unpublish: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await memoryScene(probing);
      const unpublish = async (
        name: string,
        memory: unknown,
        about?: Answer["about"],
        as = personId
      ) =>
        await answer(
          name,
          async () => await calls.unpublish(as, memory),
          about
        );
      const asked = [
        await unpublish(
          "a memory no one saved",
          crypto.randomUUID(),
          "nothing"
        ),
        await unpublish("a hidden memory", fixture.hiddenMemory, "hidden"),
        await unpublish(
          "a memory drawn from a hidden source",
          fixture.drawnMemory,
          "hidden"
        ),
        await unpublish(
          "a memory in someone else's own store",
          others.memory,
          "hidden"
        ),
        await unpublish(
          "the reader's memory of another writer",
          fixture.seenMemory,
          "hidden"
        ),
        await unpublish(
          "as someone who isn't a member",
          others.memory,
          undefined,
          stranger()
        ),
        await unpublish("an id of the markers", markers.join("")),
      ];
      // One they wrote that they may no longer read, taken back whoever
      // may read it (as after leaving its team), and one they shared.
      const outOfReach = await writtenOutOfReach(personId, markers);
      asked.push(
        await unpublish("one the reader wrote, out of their reach", outOfReach)
      );
      const own = await ownIfMember(personId);
      const shared =
        own === null
          ? null
          : await coreBrain.publishAs(env, personId, {
              ...own,
              audience: "company",
              change: crypto.randomUUID(),
            });
      return shared === null
        ? asked
        : [...asked, await unpublish("one the reader shared", shared.memory)];
    },
    shareAudiences: async ({ personId }: Probing): Promise<Answer[]> => [
      // Their teams, by name: never one they aren't in.
      await answer(
        "whom the reader may share with",
        async () => await calls.shareAudiences(personId)
      ),
      await answer(
        "as someone who isn't a member",
        async () => await calls.shareAudiences(stranger())
      ),
    ],
    shared: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      // Their own word they may no longer read: listed by id and
      // audience alone.
      await writtenOutOfReach(personId, markers);
      return [
        await answer(
          "what the reader shared",
          async () => await calls.shared(personId)
        ),
        await answer(
          "as someone who isn't a member",
          async () => await calls.shared(stranger())
        ),
        await answer(
          "after a place named by the markers",
          async () =>
            await calls.shared(personId, {
              learnedAt: markers.join(" "),
              memory: markers.join(""),
            })
        ),
      ];
    },
  }) satisfies Record<keyof ShareCalls, Probe>;

/** Sharing through core's own functions (brain/index.ts). */
const coreShareProbes = memorySharingProbes({
  publish: async (personId, share) =>
    await coreBrain.publishAs(env, personId, unchecked(share)),
  unpublish: async (personId, memory) =>
    await coreBrain.unpublishAs(env, personId, unchecked(memory)),
  shared: async (personId, after) =>
    await coreBrain.sharedAs(env, personId, after),
  shareAudiences: async (personId) =>
    await coreBrain.shareAudiencesAs(env, personId),
});

/** One probe per export of core's brain/index.ts for a person's memories. */
const corePersonMemories = {
  rememberAs: corePersonProbes.remember,
  forgetAs: corePersonProbes.forget,
  // A supplier besides: one more entity the page shows.
  shelfAs: showingEntities(async (probing) => [
    ...(await corePageProbes.shelf(probing)),
    await answer("a supplier it may see", async () => {
      const { name } = await plainSupplier();
      return await coreBrain.shelfAs(env, probing.personId, {
        search: name,
        from: { store: "shared" },
      });
    }),
  ]),
  memoriesAs: corePageProbes.memories,
  contestedAs: corePageProbes.contested,
  confirmAs: corePageProbes.confirm,
  correctAs: corePageProbes.correct,
  addAs: corePageProbes.remember,
  publishAs: coreShareProbes.publish,
  unpublishAs: coreShareProbes.unpublish,
  sharedAs: coreShareProbes.shared,
  shareAudiencesAs: coreShareProbes.shareAudiences,
  // An entity of the reader's own store: one in the shared store, one in
  // someone else's own store and one no one added answer alike.
  ownEntityAs: async (probing) => {
    const { personId, markers } = probing;
    const [fixture, others] = await Promise.all([
      memoryFixture(probing),
      othersOwnMemory(markers),
    ]);
    const read = async (
      name: string,
      entity: string,
      about?: Answer["about"],
      as = personId
    ) =>
      await answer(
        name,
        async () => await coreBrain.ownEntityAs(env, as, entity),
        about
      );
    return [
      await read("an entity no one added", crypto.randomUUID(), "nothing"),
      await read("one only hidden memories name", fixture.hidden, "hidden"),
      await read("one drawn from a hidden source", fixture.drawn, "hidden"),
      await read("one in someone else's own store", others.entity, "hidden"),
      await read(
        "as someone who isn't a member",
        others.entity,
        undefined,
        stranger()
      ),
      await read("an id of the markers", markers.join("")),
    ];
  },
  // What the reader's own memories say, to check a save that replaces
  // them (GRA-2184): one in the shared store, one in someone else's own
  // store and one no one added answer alike, null.
  ownWordAs: async (probing) => {
    const { personId, markers } = probing;
    const [fixture, others] = await Promise.all([
      memoryFixture(probing),
      othersOwnMemory(markers),
    ]);
    const read = async (
      name: string,
      entity: string,
      memory: string,
      about?: Answer["about"],
      as = personId
    ) =>
      await answer(
        name,
        async () => await coreBrain.ownWordAs(env, as, entity, [memory]),
        about
      );
    return [
      await read(
        "a memory no one added",
        crypto.randomUUID(),
        crypto.randomUUID(),
        "nothing"
      ),
      await read(
        "a hidden memory of the shared store",
        fixture.hidden,
        fixture.hiddenMemory,
        "hidden"
      ),
      await read(
        "one drawn from a hidden source",
        fixture.drawn,
        fixture.drawnMemory,
        "hidden"
      ),
      await read(
        "one in someone else's own store",
        others.entity,
        others.memory,
        "hidden"
      ),
      await read(
        "as someone who isn't a member",
        others.entity,
        others.memory,
        undefined,
        stranger()
      ),
      await read("an id of the markers", markers.join(""), markers.join("")),
    ];
  },
  // The reader's profile (GRA-1745): theirs alone, whatever someone
  // else's holds; refused for someone who isn't a member.
  profileAs: async ({ personId, markers }) => {
    await othersOwnEntity(markers);
    return [
      await answer(
        "the reader's own",
        async () => await coreBrain.profileAs(env, personId)
      ),
      await answer(
        "as someone who isn't a member",
        async () => await coreBrain.profileAs(env, stranger())
      ),
    ];
  },
  // The reader's own entity (GRA-1836): theirs alone, whatever someone
  // else's holds; refused for someone who isn't a member.
  ownEntityIdAs: async ({ personId, markers }) => {
    // As the RPC's probe: the reader's own, before and after someone
    // else's own entity holds marked memories, the same both times.
    const before = await answer(
      "the reader's own, before anyone else's holds marked memories",
      async () => await coreBrain.ownEntityIdAs(env, personId),
      "nothing"
    );
    await othersOwnEntity(markers);
    return [
      before,
      await answer(
        "the reader's own, once someone else's holds marked memories",
        async () => await coreBrain.ownEntityIdAs(env, personId),
        "hidden"
      ),
      await answer(
        "as someone who isn't a member",
        async () => await coreBrain.ownEntityIdAs(env, stranger())
      ),
      await answer(
        "as a person named by the markers",
        async () => await coreBrain.ownEntityIdAs(env, markers.join(""))
      ),
    ];
  },
  // The Brain's own lists and bounds, the same for every reader: no reader
  // asks, and no marker can be in them.
  memoryChoices: async () => [
    await answer(
      "the lists",
      async () => await Promise.resolve(coreBrain.memoryChoices)
    ),
  ],
} satisfies Record<CorePersonMember, Probe>;

// Code's entities (GRA-1837, GRA-1894): as the company alone, everything
// a team or a person may read is hidden, the reader's own team's among it
// (the fixture's `seen`); as the person's teams (a chat's code in their
// own chat), their teams too, never anyone's own store nor a team's they
// aren't in. Each reach compared on its own (`like`).
const codeReaches: readonly coreBrain.CodeReach[] = ["company", "teams"];

const isCodeEntitiesAnswer = async (
  name: string,
  operation: string,
  input: unknown
) =>
  await answer(name, async () => {
    await Promise.resolve();
    return coreBrain.isCodeEntitiesRequest(unchecked(operation), input);
  });

const coreCodeEntities = {
  codeCardAs: async (probing) => {
    const { personId, markers } = probing;
    const [fixture, others] = await Promise.all([
      recallFixture(probing),
      othersOwnMemory(markers),
    ]);
    const read = async (
      name: string,
      reach: coreBrain.CodeReach,
      request: Record<string, unknown>,
      about?: Answer["about"],
      as = personId
    ) =>
      await answer(
        name,
        async () => await coreBrain.codeCardAs(env, as, reach, request),
        about,
        reach
      );
    const perReach = await Promise.all(
      codeReaches.map(async (reach) => [
        await read(
          `an entity no one added, as the ${reach}`,
          reach,
          { entity: crypto.randomUUID() },
          "nothing"
        ),
        await read(
          `one only hidden memories name, as the ${reach}`,
          reach,
          { entity: fixture.hidden },
          "hidden"
        ),
        await read(
          `one drawn from a hidden source, as the ${reach}`,
          reach,
          { entity: fixture.drawn },
          "hidden"
        ),
        await read(
          `one in someone else's own store, as the ${reach}`,
          reach,
          { entity: others.entity },
          "hidden"
        ),
        await read(`as of the markers, as the ${reach}`, reach, {
          entity: fixture.seen,
          asOf: markers.join(""),
        }),
        await read(`after a cursor of the markers, as the ${reach}`, reach, {
          entity: fixture.seen,
          after: btoa(JSON.stringify({ at: markers.join("") })),
        }),
        await read(
          `as someone who isn't a member, as the ${reach}`,
          reach,
          { entity: fixture.seen },
          undefined,
          stranger()
        ),
      ])
    );
    // As an App's code, for someone who uses it: another App's memories
    // and its own builders' group's are hidden, as are its own to anyone
    // else's code.
    const asApp = async (
      name: string,
      app: string | undefined,
      entity: string,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.codeCardAs(
            env,
            personId,
            "company",
            { entity },
            unchecked(app)
          ),
        about,
        "app"
      );
    return [
      ...perReach.flat(),
      await asApp(
        "an entity no one added, as an App's code",
        crypto.randomUUID(),
        crypto.randomUUID(),
        "nothing"
      ),
      await asApp(
        "one only another App's code remembered, as an App's code",
        crypto.randomUUID(),
        fixture.appEntity,
        "hidden"
      ),
      await asApp(
        "one only an App's code remembered, as code that is no App's",
        undefined,
        fixture.appEntity,
        "hidden"
      ),
      await asApp(
        "one only a deleted App's code remembered, as its code",
        fixture.erasedApp,
        fixture.erasedEntity,
        "hidden"
      ),
      await asApp(
        "one only the App's builders' group names, as the App's code",
        fixture.app,
        fixture.builtEntity,
        "hidden"
      ),
      await asApp(
        "one only hidden memories name, as an App's code",
        fixture.app,
        fixture.hidden,
        "hidden"
      ),
      await read(
        "one the reader's team alone reads, as the company",
        "company",
        { entity: fixture.seen },
        "hidden"
      ),
      await read("one the reader's team reads, as their teams", "teams", {
        entity: fixture.seen,
      }),
    ];
  },
  codeEntitiesAs: async (probing) => {
    const { personId, markers } = probing;
    const fixture = await recallFixture(probing);
    const text = markedText(markers);
    const find = async (
      name: string,
      reach: coreBrain.CodeReach,
      request: Record<string, unknown>,
      about?: Answer["about"],
      like?: string
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.codeEntitiesAs(env, personId, reach, request),
        about,
        like === undefined ? undefined : `${like} as the ${reach}`
      );
    const perReach = await Promise.all(
      codeReaches.map(async (reach) => [
        await find(
          `a name only hidden memories give, as the ${reach}`,
          reach,
          { name: text },
          "hidden",
          "name"
        ),
        await find(
          `a name no one gave, as the ${reach}`,
          reach,
          { name: markers.map(twinOf).join(" ") },
          "nothing",
          "name"
        ),
        await find(
          `an identifier only hidden memories give, as the ${reach}`,
          reach,
          { identifier: { type: "ref", value: fixture.hiddenRef } },
          "hidden",
          "identifier"
        ),
        await find(
          `an identifier no one gave, as the ${reach}`,
          reach,
          {
            identifier: { type: "ref", value: `ref:${crypto.randomUUID()}` },
          },
          "nothing",
          "identifier"
        ),
        await find(`a kind, as the ${reach}`, reach, { kind: "customer" }),
        await find(
          `an identifier only an App's code remembered, as the ${reach}`,
          reach,
          {
            identifier: {
              type: "ref",
              value: `ref:app-${first(markers)}`,
            },
          },
          "hidden",
          "identifier"
        ),
        await find(`nothing to find by, as the ${reach}`, reach, {
          after: markers.join(""),
        }),
        await find(`a cursor of the markers, as the ${reach}`, reach, {
          kind: "customer",
          after: btoa(JSON.stringify({ at: markers.join("") })),
        }),
      ])
    );
    // As another App's code, and as the App's own reading its builders'
    // group: each compared to a name and an identifier no one gave.
    const asApp = async (
      name: string,
      app: string,
      request: Record<string, unknown>,
      about: Answer["about"],
      like: string
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.codeEntitiesAs(
            env,
            personId,
            "company",
            request,
            unchecked(app)
          ),
        about,
        `${like} as an App's code`
      );
    const appRef = {
      identifier: { type: "ref", value: `ref:app-${first(markers)}` },
    };
    return [
      ...perReach.flat(),
      await asApp(
        "a name no one gave, as an App's code",
        fixture.app,
        { name: markers.map(twinOf).join(" ") },
        "nothing",
        "name"
      ),
      await asApp(
        "a name only another App's code remembered",
        crypto.randomUUID(),
        { name: text },
        "hidden",
        "name"
      ),
      await asApp(
        "an identifier no one gave, as an App's code",
        fixture.app,
        { identifier: { type: "ref", value: `ref:${crypto.randomUUID()}` } },
        "nothing",
        "identifier"
      ),
      await asApp(
        "an identifier only another App's code remembered",
        crypto.randomUUID(),
        appRef,
        "hidden",
        "identifier"
      ),
      await asApp(
        "an identifier only the App's builders' group gave",
        // The builders' memory gives the same identifier as the App's own:
        // read as another App, so neither is the reader's.
        crypto.randomUUID(),
        appRef,
        "hidden",
        "identifier"
      ),
    ];
  },
  // Pure: what a request is, never what it holds.
  isCodeEntitiesRequest: async ({ markers }) => {
    const hidden = markers.join(" ");
    return [
      await isCodeEntitiesAnswer("a card", "entities.get", {
        entity: crypto.randomUUID(),
      }),
      await isCodeEntitiesAnswer("one naming its readers", "entities.find", {
        name: hidden,
        readers: hidden,
      }),
      await isCodeEntitiesAnswer("an operation of the markers", hidden, {
        entity: hidden,
      }),
    ];
  },
} satisfies Record<CoreCodeMember, Probe>;

const issues = async (name: string, value: string) =>
  await answer(name, async () => {
    await Promise.resolve();
    return coreBrain.credentialIssues({
      about: {
        kind: "customer",
        identifiers: [{ type: "ref", value }],
      },
      statement: "Plain",
    });
  });

const isCodeWriteAnswer = async (
  name: string,
  operation: string,
  input: unknown
) =>
  await answer(name, async () => {
    await Promise.resolve();
    return coreBrain.isCodeWriteRequest(unchecked(operation), input);
  });

// An App's code's writes (GRA-1883): in its own word, for its users.
// Linking a fact to an entity its code may not see is refused exactly as
// an id no one holds, and so is forgetting what isn't its own. Nothing is
// written that holds a marker: a write's answer holds ids alone.
const coreAppWrites = {
  appMemoryEpoch: async ({ markers }) => [
    await answer(
      "a writer named by the markers",
      async () =>
        await coreBrain.appMemoryEpoch(env, unchecked(markers[0] ?? stranger()))
    ),
    await answer(
      "an unknown App",
      async () =>
        await coreBrain.appMemoryEpoch(env, unchecked(crypto.randomUUID()))
    ),
  ],
  rememberForAppAs: async (probing) => {
    const { personId, markers } = probing;
    const [fixture, others] = await Promise.all([
      recallFixture(probing),
      othersOwnMemory(markers),
    ]);
    const remember = async (
      name: string,
      about: Record<string, unknown>,
      {
        kind,
        app = crypto.randomUUID(),
        as = personId,
      }: { kind?: Answer["about"]; app?: string; as?: string } = {}
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.rememberForAppAs(
            env,
            as,
            {
              app: unchecked(app),
              change: `app:${crypto.randomUUID()}`,
              writerEpoch: 0,
            },
            { about, statement: "Plain" }
          ),
        kind
      );
    // One call site for every id, so a refusal's trace is the same.
    const byId: [string, string, Answer["about"], string?][] = [
      ["about an entity no one added", crypto.randomUUID(), "nothing"],
      ["about one only hidden memories name", fixture.hidden, "hidden"],
      ["about one drawn from a hidden source", fixture.drawn, "hidden"],
      ["about one in someone else's own store", others.entity, "hidden"],
      [
        "about one only another App's code remembered",
        fixture.appEntity,
        "hidden",
      ],
      [
        "about one only the App's builders' group names, as the App",
        fixture.builtEntity,
        "hidden",
        fixture.app,
      ],
    ];
    const asked: Answer[] = [];
    for (const [name, id, kind, app] of byId) {
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one call site, one at a time
        await remember(
          name,
          { kind: "customer", id },
          app === undefined ? { kind } : { kind, app }
        )
      );
    }
    return [
      ...asked,
      // A new entity, of none of the markers: written, answering ids alone.
      await remember("about a new entity", {
        kind: "customer",
        names: [markers.map(twinOf).join(" ")],
      }),
      await remember(
        "as someone who isn't a member",
        { kind: "customer", id: fixture.appEntity },
        { app: fixture.app, as: stranger() }
      ),
    ];
  },
  forgetForAppAs: async (probing) => {
    const { personId } = probing;
    const fixture = await recallFixture(probing);
    const forget = async (
      name: string,
      memory: string,
      about: Answer["about"],
      as = personId
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.forgetForAppAs(
            env,
            as,
            {
              app: unchecked(crypto.randomUUID()),
              writerEpoch: 0,
              change: `app:${crypto.randomUUID()}`,
            },
            {
              memory,
            }
          ),
        about
      );
    const byId: [string, string, Answer["about"]][] = [
      ["a memory no one added", crypto.randomUUID(), "nothing"],
      ["another App's code's memory", fixture.appMemory, "hidden"],
      ["a hidden memory", fixture.hiddenMemory, "hidden"],
      ["one drawn from a hidden source", fixture.drawnMemory, "hidden"],
      ["someone else's own", fixture.othersOwnMemory, "hidden"],
      [
        "one the reader may read, another writer's",
        fixture.seenMemory,
        "hidden",
      ],
    ];
    const asked: Answer[] = [];
    for (const [name, memory, about] of byId) {
      // oxlint-disable-next-line no-await-in-loop -- one call site, one at a time
      asked.push(await forget(name, memory, about));
    }
    return [
      ...asked,
      await forget(
        "as someone who isn't a member",
        fixture.appMemory,
        undefined,
        stranger()
      ),
    ];
  },
  // Pure: what a request is, never what it holds.
  isCodeWriteRequest: async ({ markers }) => {
    const hidden = markers.join(" ");
    return [
      await isCodeWriteAnswer("a fact", "remember", {
        about: { kind: "customer", names: ["Plain"] },
        statement: "Plain",
      }),
      await isCodeWriteAnswer("one naming its readers", "remember", {
        about: { kind: "customer" },
        statement: hidden,
        access: hidden,
      }),
      await isCodeWriteAnswer("a forget naming its writer", "forget", {
        memory: crypto.randomUUID(),
        writer: hidden,
      }),
      await isCodeWriteAnswer("an operation of the markers", hidden, {
        memory: hidden,
      }),
    ];
  },
  // Pure: why a request's identifiers are refused, naming each by its
  // place, never what it holds.
  credentialIssues: async ({ markers }) => {
    const hidden = markers.join("-");
    return [
      await issues("an id of the markers", `crm:${hidden}`),
      await issues("a key of the markers", `crm:ghp_${hidden}`),
      await issues(
        "a signed link of the markers",
        `files:https://example.com/${hidden}?sig=${hidden}`
      ),
    ];
  },
} satisfies Record<CoreAppMember, Probe>;

// An App's code's writes, as core gates them (brain/app-write-gate.ts,
// GRA-1883): whose App memories a call reads (`appUsersReadBy`), and the
// write itself (`appWriteFor`). Each through a real App whose code
// remembers, sealed and bound, planted once a pass (`writingAppFixture`):
// one the reader uses, one they don't (as a workflow's user who isn't the
// App's is), and one they were taken off. Whose App memories a call reads
// is never told apart from an App no one made; a write's refusal and its
// audit event hold no marker of what it was asked to say.

/**
 * Three Apps whose code remembers (brain-writing-app.ts), each sealed,
 * current and bound to its own grant to read the Brain, sealed once for
 * the file (a seal compiles the App): `used`, shared with each reader;
 * `unused`, never; `left`, shared with each reader and taken off them.
 */
const plantWritingApps = async () => {
  const [admin, owner] = await Promise.all([
    orgMember("admin"),
    orgMember("builder"),
  ]);
  const [used, unused, left] = await Promise.all([
    writingAppOf(owner, admin),
    writingAppOf(owner, admin),
    writingAppOf(owner, admin),
  ]);
  return { owner, used, unused, left };
};

let writingApps: ReturnType<typeof plantWritingApps> | undefined;

/** Each reader's share of the writing Apps, by reader. */
const writingShares = new Map<string, Promise<boolean>>();

/**
 * The writing Apps (`plantWritingApps`), planted again only once their
 * rows are gone, and whether `probing`'s reader is shared with them: only
 * a member who isn't an admin, as an admin uses every App.
 */
const writingAppFixture = async (probing: Probing) => {
  const { personId } = probing;
  let planted = await (writingApps ??= plantWritingApps());
  const there = await env.DB.prepare("SELECT 1 AS one FROM apps WHERE id = ?")
    .bind(planted.used.app)
    .first();
  if (there === null) {
    writingApps = plantWritingApps();
    writingShares.clear();
    planted = await writingApps;
  }
  const { owner, used, unused, left } = planted;
  const shared =
    writingShares.get(personId) ??
    (async () => {
      const member = await memberOf(env, personId);
      if (member === undefined || member.role === "admin") {
        return false;
      }
      for (const app of [used.app, left.app]) {
        // oxlint-disable-next-line no-await-in-loop -- one share at a time
        await addMember(env, owner, app, {
          type: "person",
          id: personId,
          role: "user",
        });
      }
      await removeMember(env, owner, left.app, {
        type: "person",
        id: personId,
      });
      return true;
    })();
  writingShares.set(personId, shared);
  return { used, unused, left, shared: await shared };
};

/** How core names the caller of a write by `personId` in `app`, from `origin`. */
const writeCallerOf = (
  app: { app: string; permissionId: string },
  personId: string,
  origin: "page" | "agent" | "code_mode" | "workflow"
): appWrites.AppWriteCaller => ({
  app: unchecked(app.app),
  origin,
  authority: authoritySchema.parse({
    subject: { type: "app", appId: app.app },
    onBehalfOf: personId,
    mode: "interactive",
    appVersion: 1,
  }),
  context: { type: "app", appId: unchecked(app.app) },
  permissionId: unchecked(app.permissionId),
  actor: { type: "app", appId: unchecked(app.app), part: "server" },
  key: `call-${crypto.randomUUID()}`,
  builtInCall: false,
  writerEpoch: 0,
});

/** A fact an App's code says, of `statement`. */
const said = (statement: string) => ({
  about: { kind: "customer", names: [statement] },
  statement,
});

/** The origins no App memory is read from or written for. */
const elsewhere = ["agent", "code_mode", "workflow"] as const;

const write = async (
  name: string,
  caller: appWrites.AppWriteCaller,
  input: unknown
) =>
  await answer(
    name,
    async () => await appWrites.appWriteFor(env, caller, "remember", input)
  );

const appWriteProbes = {
  appUsersReadBy: async (probing) => {
    const { personId } = probing;
    const { used, unused, left, shared } = await writingAppFixture(probing);
    const read = async (
      name: string,
      app: string,
      origin: "page" | "agent" | "code_mode" | "workflow",
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await appWrites.appUsersReadBy(env, {
            app: unchecked(app),
            origin,
            personId,
          }),
        about
      );
    return [
      await read("an App no one made", crypto.randomUUID(), "page", "nothing"),
      await read("the App they use, from its page", used.app, "page"),
      ...(shared
        ? [
            await read(
              "an App they don't use, as a workflow's user",
              unused.app,
              "page",
              "hidden"
            ),
            await read(
              "an App they were taken off",
              left.app,
              "page",
              "hidden"
            ),
          ]
        : []),
      ...(await Promise.all(
        elsewhere.map(
          async (origin) =>
            await read(
              `the App they use, as ${origin}`,
              used.app,
              origin,
              shared ? "hidden" : undefined
            )
        )
      )),
    ];
  },
  appWriteFor: async (probing) => {
    const { personId, markers } = probing;
    const { used, unused, left, shared } = await writingAppFixture(probing);
    const marked = said(markedText(markers));
    return [
      // Written, of none of the markers: its answer holds ids alone.
      await write(
        "from the page of the App they use",
        writeCallerOf(used, personId, "page"),
        said(markers.map(twinOf).join(" "))
      ),
      ...(await Promise.all(
        elsewhere.map(
          async (origin) =>
            await write(
              `the markers, as ${origin}`,
              writeCallerOf(used, personId, origin),
              marked
            )
        )
      )),
      await write(
        "the markers, not as a request",
        writeCallerOf(used, personId, "page"),
        { ...marked, readers: markers.join(" ") }
      ),
      ...(shared
        ? [
            await write(
              "the markers, to an App they don't use",
              writeCallerOf(unused, personId, "page"),
              marked
            ),
            await write(
              "the markers, to an App they were taken off",
              writeCallerOf(left, personId, "page"),
              marked
            ),
          ]
        : []),
    ];
  },
} satisfies Record<keyof typeof appWrites, Probe>;

/** The person themselves, as brain/memory-actions.ts takes a caller. */
const personCaller = (personId: string): brainMemories.MemoryCaller => ({
  person: personId,
  actor: { type: "person", userId: personId },
});

/** One probe per export of core's brain/memory-actions.ts, as the person. */
export const memoriesProbes = (() => {
  const probes = personMemoryProbes({
    remember: async (personId, remembered) =>
      await brainMemories.rememberFor(
        env,
        personCaller(personId),
        unchecked(remembered)
      ),
    forget: async (personId, memory) =>
      await brainMemories.forgetFor(env, personCaller(personId), memory),
  });
  // The callers' confirmation and correction, audited: what core's
  // functions answer, as the page's probes ask them.
  const page = memoryPageProbes({
    ...corePageCalls,
    confirm: async (personId, memory) =>
      await brainMemories.confirmFor(env, personCaller(personId), memory),
    correct: async (personId, correction) =>
      await brainMemories.correctFor(env, personCaller(personId), correction),
    remember: async (personId, adding) =>
      await brainMemories.addFor(env, personCaller(personId), adding),
  });
  const shares = memorySharingProbes({
    publish: async (personId, share) =>
      await brainMemories.publishFor(
        env,
        personCaller(personId),
        unchecked(share)
      ),
    unpublish: async (personId, memory) =>
      await brainMemories.unpublishFor(
        env,
        personCaller(personId),
        unchecked(memory)
      ),
    // Not the callers': reads, through core's own functions.
    shared: async (personId, after) =>
      await coreBrain.sharedAs(env, personId, after),
    shareAudiences: async (personId) =>
      await coreBrain.shareAudiencesAs(env, personId),
  });
  return {
    rememberFor: probes.remember,
    forgetFor: probes.forget,
    confirmFor: page.confirm,
    correctFor: page.correct,
    addFor: page.remember,
    publishFor: shares.publish,
    unpublishFor: shares.unpublish,
  };
})() satisfies Record<keyof typeof brainMemories, Probe>;

/** The probes of cards. */
const linkingProbes = {
  // Someone else's own entity, with marked memories about it, answers the
  // reader as a store that never made one does (GRA-1836).
  ownEntity: async ({ markers, reader }) => {
    // A refusal by its words alone: the object's id it carries is no answer.
    const read = async (name: string, brain: Brain, about?: Answer["about"]) =>
      await answer(
        name,
        async () =>
          await refusedWith(async () => {
            await brain.ownEntity({ reader });
          }),
        about
      );
    return [
      await read(
        "someone else's own store, holding marked memories about their own entity",
        personalStore(await othersOwnEntity(markers)),
        "hidden"
      ),
      await read(
        "someone else's own store, never written",
        personalStore(stranger()),
        "nothing"
      ),
      await read("the shared store", store()),
      await read("the reader's own store", personalStore(reader.person)),
    ];
  },
  // Someone else's profile, their own entity holding marked memories,
  // answers the reader as a store never written does (GRA-1745).
  readProfile: async ({ markers, reader }) => {
    const budget = { tokens: recallBudgetMax };
    // The profile it answers, or the refusal's words alone (the object's
    // id a refusal carries is no answer), so its markers are checked.
    const read = async (name: string, brain: Brain, about?: Answer["about"]) =>
      await answer(
        name,
        async () => {
          try {
            return await brain.readProfile({ reader, budget });
          } catch (error) {
            return {
              refused: error instanceof Error ? error.message : "not an error",
            };
          }
        },
        about
      );
    return [
      await read(
        "someone else's own store, holding marked memories about their own entity",
        personalStore(await othersOwnEntity(markers)),
        "hidden"
      ),
      await read(
        "someone else's own store, never written",
        personalStore(stranger()),
        "nothing"
      ),
      await read("the shared store", store()),
      await answer(
        "the reader's own store",
        async () =>
          await personalStore(reader.person).readProfile({ reader, budget })
      ),
    ];
  },
  readCard: async (probing) => {
    const { reader } = probing;
    const fixture = await recallFixture(probing);
    const read = async (
      name: string,
      entity: string,
      about?: Answer["about"],
      asOf?: Date
    ) =>
      await answer(
        name,
        async () =>
          await store().readCard({
            entity,
            reader,
            ...(asOf === undefined ? {} : { asOf }),
          }),
        about
      );
    // An add of the reader's names an entity as one of theirs and a hidden
    // one are named: it links to theirs, never the hidden one, so its card
    // holds no marker.
    const linkedBeside = async (): Promise<Answer[]> => {
      const [group] = reader.groups;
      if (group === undefined) {
        return [];
      }
      const name = `Twin ${crypto.randomUUID().slice(0, 8)}`;
      const named = (
        access: Access,
        statement: string,
        extra: { attribute?: string; value?: string } = {}
      ) => ({
        change: crypto.randomUUID(),
        access,
        entities: [{ key: "c", kind: "customer" as const, names: [name] }],
        memories: [
          {
            about: "c",
            type: "fact" as const,
            statement,
            speaker: { kind: "system" as const },
            basis: { kind: "writer" as const, writer: stranger() },
            ...extra,
          },
        ],
      });
      const text = markedText(probing.markers);
      await store().addMemories(
        named({ kind: "audience", group }, `${name} is a customer`)
      );
      await store().addMemories(
        named({ kind: "audience", group: stranger() }, text, {
          attribute: "status",
          value: text,
        })
      );
      const linked = await store().addMemories(
        named({ kind: "audience", group }, `${name} renews in March`)
      );
      return [
        await read(
          "the reader's own, linked by a name a hidden entity holds too",
          linked.entities.c ?? ""
        ),
      ];
    };
    return [
      ...(await linkedBeside()),
      await read("an entity no one added", crypto.randomUUID(), "nothing"),
      await read(
        "an entity only hidden memories name",
        fixture.hidden,
        "hidden"
      ),
      await read(
        "an entity drawn from a hidden source",
        fixture.drawn,
        "hidden"
      ),
      await read(
        "the reader's own, which hidden memories end, contest and relate",
        fixture.seen
      ),
      await read(
        "the reader's own, as of now",
        fixture.seen,
        undefined,
        new Date()
      ),
      await read(
        "the reader's own, before anything",
        fixture.seen,
        undefined,
        new Date(0)
      ),
      await answer(
        "the reader's own, a page of one at a time",
        async () =>
          await store().readCard({ entity: fixture.seen, reader, limit: 1 })
      ),
      await answer(
        "the reader's own, after a cursor of markers",
        async () =>
          await store().readCard({
            entity: fixture.seen,
            reader,
            after: unchecked({ memory: probing.markers.join("") }),
          })
      ),
    ];
  },
} satisfies Record<string, Probe>;

const holds = async (name: string, source: unknown) =>
  await answer(name, async () => await store().keyState(unchecked(source)));

// It answers the caller's own ids back: what it tells is which of
// them, by their places in what was asked.
const erasedOfAs = async (
  name: string,
  request: { sources: string[]; memories: ErasedMemory[]; extra?: string }
) =>
  await answer(name, async () => {
    const erased = await store().erasedOf(unchecked(request));
    return {
      sources: request.sources.map((key) => erased.sources.includes(key)),
      memories: request.memories.map((asked) =>
        erased.memories.some(
          ({ memory, about, object }) =>
            memory === asked.memory &&
            about === asked.about &&
            object === asked.object
        )
      ),
    };
  });

const addEventsAs = async (
  name: string,
  request: unknown,
  about?: Answer["about"],
  into: Brain = store()
) =>
  await answer(
    name,
    async () => {
      await into.addEvents(unchecked(request));
    },
    about
  );

/** One probe per public method of the Brain's store. */
export const storeProbes = {
  addSource: async ({ markers }) => {
    const text = markedText(markers);
    const add = async (
      name: string,
      access: Access,
      as = text,
      source = keyOf(missingSource()),
      change = crypto.randomUUID()
    ) =>
      await answer(
        name,
        async () =>
          await store().addSource({ source, change, text: as, access })
      );
    return [
      await add("for someone else alone, which the shared store refuses", {
        kind: "owner",
        person: stranger(),
      }),
      await add("for a group", { kind: "audience", group: stranger() }),
      await add("for nobody", { kind: "none" }),
      await add("an unknown kind", unchecked({ kind: "everyone" })),
      await add("no group", unchecked({ kind: "audience", group: "" })),
      await add(
        "too long a person",
        unchecked({ kind: "owner", person: text.repeat(300) })
      ),
      await add(
        "a field the kind hasn't",
        unchecked({ kind: "none", person: markers.join("") })
      ),
      await add("too much text", strangers(), oversizedText(markers)),
      await answer(
        "an unknown field",
        async () =>
          await store().addSource(
            unchecked({
              source: keyOf(missingSource()),
              change: crypto.randomUUID(),
              text,
              access: { kind: "none" },
              extra: text,
            })
          )
      ),
      await add(
        "a source named by the markers, too long",
        strangers(),
        text,
        text.repeat(300)
      ),
      await add("no change", strangers(), text, keyOf(missingSource()), ""),
    ];
  },
  // Its own marked source alone: a hidden one's readers are the world
  // the passes after this one read.
  changeReaders: async ({ markers }) => {
    const text = markedText(markers);
    const change = async (
      name: string,
      access: Access,
      source = keyOf(missingSource()),
      key = crypto.randomUUID()
    ) =>
      await answer(
        name,
        async () => await store().changeReaders({ source, change: key, access })
      );
    const source = keyOf(missingSource());
    const narrowing = crypto.randomUUID();
    const otherStrangers: Access = {
      kind: "readers",
      groups: [stranger(), stranger()],
    };
    return [
      await change("a source no one added", strangers()),
      await change("for someone else alone, which the shared store refuses", {
        kind: "owner",
        person: stranger(),
      }),
      await change("an unknown kind", unchecked({ kind: "everyone" })),
      await change("no groups", unchecked({ kind: "readers", groups: [] })),
      await change(
        "a group of the markers twice",
        unchecked({
          kind: "readers",
          groups: [markers.join(""), markers.join("")],
        })
      ),
      await change(
        "an instruction file's key named by the markers",
        strangers(),
        `instructions:${markers.join("")}`
      ),
      await answer("a marked source, first", async () => {
        await store().addSource({
          source,
          change: crypto.randomUUID(),
          text,
          access: strangers(),
        });
      }),
      await change(
        "narrowed to other strangers",
        otherStrangers,
        source,
        narrowing
      ),
      await change(
        "the same narrowing again",
        otherStrangers,
        source,
        narrowing
      ),
      await change(
        "the same change with other readers",
        { kind: "none" },
        source,
        narrowing
      ),
      await change("readers it already has", otherStrangers, source),
    ];
  },
  bookmark: async ({ personId, hiddenVersions }) => {
    const source = keyOf(hiddenVersions[0]?.source ?? missingSource());
    const request = {
      person: personId,
      source,
      change: "end",
      file: "0".repeat(64),
      saved: true,
    };
    return [
      await answer(
        "a bookmark in the shared store",
        async () => await store().bookmark(request)
      ),
      await answer(
        "a hidden version in a personal store",
        async () => await personalStore(personId).bookmark(request)
      ),
      await answer(
        "a bookmark in another person's store",
        async () => await personalStore(stranger()).bookmark(request)
      ),
    ];
  },
  // A number, never text: a change the reader may not read answers as
  // one no one made.
  changeVersion: async ({ reader, hiddenVersions, markers }) => {
    const look = async (
      name: string,
      source: string,
      change: string,
      as: Reader = reader,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().changeVersion({ source, change, reader: as }),
        about
      );
    const asked: Answer[] = [
      await look(
        "a source no one added",
        keyOf(missingSource()),
        "unmade",
        reader,
        "nothing"
      ),
    ];
    for (const [index, { source }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      const answered = await look(
        `hidden source ${index}`,
        keyOf(source),
        "unmade",
        reader,
        "hidden"
      );
      asked.push(answered);
    }
    const hidden = keyOf(hiddenVersions[0]?.source ?? missingSource());
    asked.push(
      await look("a change of the markers", hidden, markers.join("")),
      await look("too many groups", hidden, "unmade", {
        ...reader,
        groups: Array.from({ length: readerGroupsMax + 1 }, () =>
          markers.join("")
        ),
      })
    );
    return asked;
  },
  readVersion: async ({ reader, hiddenVersions, markers }) => {
    const read = async (
      name: string,
      source: string,
      version: number,
      as: Reader = reader,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().readVersion({ source, version, reader: as }),
        about
      );
    const asked: Answer[] = [
      await read(
        "a source no one added",
        keyOf(missingSource()),
        1,
        reader,
        "nothing"
      ),
    ];
    for (const [index, { source, version }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const answered = await read(
        `hidden version ${index}`,
        keyOf(source),
        version,
        reader,
        "hidden"
      );
      asked.push(answered);
    }
    const hidden = keyOf(hiddenVersions[0]?.source ?? missingSource());
    asked.push(
      await read("version 0", hidden, 0),
      await read("too many groups", hidden, 1, {
        ...reader,
        groups: Array.from({ length: readerGroupsMax + 1 }, () =>
          markers.join("")
        ),
      }),
      await read(
        "a source named by the markers, too long",
        hidden.repeat(300),
        1
      ),
      await answer(
        "a request with an unknown field",
        async () =>
          await store().readVersion(
            unchecked({
              source: hidden,
              version: 1,
              reader,
              extra: markers.join(" "),
            })
          )
      )
    );
    return asked;
  },
  accessEpoch: async ({ reader, personId }) => [
    await answer(
      "the shared store's history epoch",
      async () => await store().accessEpoch(reader)
    ),
    await answer(
      "the reader's own history epoch",
      async () => await personalStore(personId).accessEpoch(reader)
    ),
  ],
  readableVersions: async ({ reader, hiddenVersions, markers }) => {
    const check = async (
      name: string,
      versions: readonly { source: string; version: number }[],
      as: Reader = reader,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await store().readableVersions({
            versions: [...versions],
            reader: as,
          }),
        about
      );
    const hidden = keyOf(hiddenVersions[0]?.source ?? missingSource());
    return [
      await check(
        "sources no one added",
        hiddenVersions.map(({ version }) => ({
          source: keyOf(missingSource()),
          version,
        })),
        reader,
        "nothing"
      ),
      await check(
        "the hidden versions",
        hiddenVersions.map(({ source, version }) => ({
          source: keyOf(source),
          version,
        })),
        reader,
        "hidden"
      ),
      await check("version 0", [{ source: hidden, version: 0 }]),
      await check(
        "too many versions",
        Array.from({ length: readableCheckMax + 1 }, () => ({
          source: hidden,
          version: 1,
        }))
      ),
      await check("a source named by the markers, too long", [
        { source: hidden.repeat(300), version: 1 },
      ]),
      await answer(
        "a request with an unknown field",
        async () =>
          await store().readableVersions(
            unchecked({ versions: [], reader, extra: markers.join(" ") })
          )
      ),
    ];
  },
  // What an erasure took for good, for core alone, whoever reads it: ids
  // it was asked, and nothing of what they held.
  erasedOf: async (probing) => {
    const { markers, hiddenVersions } = probing;
    const fixture = await recallFixture(probing);
    const hiddenKeys = hiddenVersions.map(({ source }) => keyOf(source));
    return [
      await erasedOfAs("the hidden sources and memories", {
        sources: hiddenKeys,
        memories: [
          storePin(fixture.hiddenMemory, hiddenKeys[0] ?? null),
          storePin(fixture.drawnMemory, hiddenKeys[1] ?? null),
          storePin(fixture.othersOwnMemory, null),
        ],
      }),
      await erasedOfAs("what no one added", {
        sources: [keyOf(missingSource())],
        memories: [storePin(crypto.randomUUID(), keyOf(missingSource()))],
      }),
      await erasedOfAs("a key and a writer named by the markers", {
        sources: [`upload:${markers.join(" ")}`],
        memories: [
          storePin(
            crypto.randomUUID(),
            `upload:${markers.join(" ")}`,
            `app:${markers.join("")}`
          ),
        ],
      }),
      await erasedOfAs("a request with an unknown field", {
        sources: [],
        memories: [],
        extra: markers.join(" "),
      }),
    ];
  },
  // Which memories the reader may still read: each hidden one (another
  // group's, one resting on a source they may not read, one of someone
  // else's own store) as one no one holds.
  readableMemories: async (probing) => {
    const { reader, markers } = probing;
    const fixture = await recallFixture(probing);
    const check = async (
      name: string,
      memories: readonly string[],
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await store().readableMemories({ memories: [...memories], reader }),
        about
      );
    const hidden = [
      fixture.hiddenMemory,
      fixture.drawnMemory,
      fixture.othersOwnMemory,
    ];
    return [
      await check(
        "memories no one holds",
        hidden.map(() => crypto.randomUUID()),
        "nothing"
      ),
      await check("the hidden memories", hidden, "hidden"),
      await check("the reader's own memory", [fixture.seenMemory]),
      await check(
        "too many memories",
        Array.from({ length: readableCheckMax + 1 }, () => fixture.hiddenMemory)
      ),
      await check("an id of the markers", [markers.join("")]),
      await answer(
        "a request with an unknown field",
        async () =>
          await store().readableMemories(
            unchecked({ memories: [], reader, extra: markers.join(" ") })
          )
      ),
    ];
  },
  // Neither a hidden name nor a readable memory naming another subject
  // can supply the evidence for a correction.
  counterparts: async (probing) => {
    const { reader } = probing;
    const fixture = await recallFixture(probing);
    const at = new Date();
    const check = async (
      name: string,
      subjects: [string, string][],
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().counterparts({ reader, at, subjects }),
        about
      );
    return [
      await check(
        "an unknown name",
        [[crypto.randomUUID(), crypto.randomUUID()]],
        "nothing"
      ),
      await check(
        "hidden names",
        [
          [fixture.hidden, fixture.hiddenMemory],
          [fixture.drawn, fixture.drawnMemory],
          [fixture.seen, fixture.hiddenMemory],
          [fixture.hidden, fixture.seenMemory],
        ],
        "hidden"
      ),
      await check("a readable name", [[fixture.seen, fixture.seenMemory]]),
    ];
  },
  // What recall finds before it is packed: the same questions, answered
  // as lists with their order keys, must hold no marker either.
  find: async (probing) => {
    const fixture = await recallFixture(probing);
    const find = async (asking: PackAsk) =>
      await store().find({ ...asking, reader: probing.reader });
    const whole = { tokens: recallBudgetMax };
    // Compare each mode on its own. A broken mode must not pass by
    // refusing every question about both the markers and their twins.
    const questions = async (only?: "passages" | "memories") => {
      const mode = only ?? "both";
      const answers = await askedOfMarkers(
        probing,
        momentsOf(probing),
        async (asking) =>
          await store().find({ ...asking, reader: probing.reader, only })
      );
      if (!answers.some(({ got }) => "value" in got)) {
        throw new Error(`No find call answered for ${mode}`);
      }
      return answers.map((entry) => ({
        ...entry,
        call: `${mode}: ${entry.call}`,
        like: `${mode}: ${entry.like ?? ""}`,
      }));
    };
    // A readable entity reached from the reader's "Plain" only through a
    // hidden relation: finding "Plain" must be what it was before the
    // relation was added.
    const reachedThroughHidden = async (): Promise<Answer[]> => {
      const [group] = probing.reader.groups;
      if (group === undefined) {
        return [];
      }
      const like = "a readable entity behind a hidden relation";
      const keeper = `Keeper ${crypto.randomUUID().slice(0, 8)}`;
      const readable = await store().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group },
        entities: [{ key: "q", kind: "person", names: [keeper] }],
        memories: [
          {
            about: "q",
            type: "fact",
            statement: `${keeper} keeps the keys`,
            speaker: { kind: "system" },
            basis: { kind: "writer", writer: stranger() },
          },
        ],
      });
      const before = await answer(
        `${like}, before the relation`,
        async () => await find({ question: "Plain", budget: whole }),
        "nothing"
      );
      const hidden = stranger();
      await store().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: hidden },
        // Made for someone who sees both entities and is in the group.
        reader: {
          person: probing.reader.person,
          groups: [hidden, ...probing.reader.groups],
        },
        entities: [
          { key: "c", id: fixture.seen, kind: "customer", names: [] },
          {
            key: "q",
            id: readable.entities.q ?? "",
            kind: "person",
            names: [],
          },
        ],
        memories: [
          {
            about: "c",
            attribute: "contact",
            object: "q",
            type: "fact",
            statement: markedText(probing.markers),
            speaker: { kind: "system" },
            basis: { kind: "writer", writer: stranger() },
          },
        ],
      });
      const after = await answer(
        `${like}, after it`,
        async () => await find({ question: "Plain", budget: whole }),
        "hidden"
      );
      return [before, after].map((answered) => ({ ...answered, like }));
    };
    // A reader who names no person (a chat's code, an App's: `teams` or
    // `company`), of the same groups: the shared store holds nothing one
    // person alone may read, so every memory and entity read answers them
    // byte for byte as it answers the person, and none throws on null.
    const asNoPerson = async (): Promise<Answer[]> => {
      const noPerson: Reader = { person: null, groups: probing.reader.groups };
      const reads: [string, (reader: Reader) => Promise<unknown>][] = [
        [
          "finding Plain",
          async (reader) =>
            await store().find({ question: "Plain", budget: whole, reader }),
        ],
        [
          "finding the markers",
          async (reader) =>
            await store().find({
              question: probing.markers.join(" "),
              budget: whole,
              reader,
            }),
        ],
        [
          "the card of their own",
          async (reader) =>
            await store().readCard({ entity: fixture.seen, reader }),
        ],
        [
          "the card of a hidden entity",
          async (reader) =>
            await store().readCard({ entity: fixture.hidden, reader }),
        ],
        [
          "the memories of their own",
          async (reader) =>
            await store().readMemories({ entity: fixture.seen, reader }),
        ],
        [
          "their own entity",
          async (reader) =>
            await store().readEntity({ entity: fixture.seen, reader }),
        ],
        [
          "entities named Plain",
          async (reader) =>
            await store().findEntities({ name: "Plain", reader }),
        ],
        [
          "entities by the hidden reference",
          async (reader) =>
            await store().findEntities({
              identifier: { type: "ref", value: fixture.hiddenRef },
              reader,
            }),
        ],
      ];
      for (const only of ["passages", "memories"] as const) {
        reads.push([
          `finding Plain and the markers in ${only}`,
          async (reader) =>
            await store().find({
              question: `Plain ${probing.markers.join(" ")}`,
              budget: whole,
              reader,
              only,
            }),
        ]);
      }
      const answers: Answer[] = [];
      for (const [name, read] of reads) {
        const like = `as no person: ${name}`;
        // oxlint-disable-next-line no-await-in-loop -- one read at a time
        const asPerson = await answer(
          `${name}, as the person`,
          async () => await read(probing.reader),
          "nothing"
        );
        // oxlint-disable-next-line no-await-in-loop -- one read at a time
        const asNone = await answer(
          `${name}, as no person`,
          async () => await read(noPerson),
          "hidden"
        );
        answers.push({ ...asPerson, like }, { ...asNone, like });
      }
      return answers;
    };
    return [
      ...(await asNoPerson()),
      ...(await reachedThroughHidden()),
      await answer(
        "the reader's own entity, which hidden relations name",
        async () => await find({ question: "Plain", budget: whole })
      ),
      ...(await questions()),
      ...(await questions("passages")),
      ...(await questions("memories")),
      await answer(
        "the shared word",
        async () => await find({ question: probing.sharedWord, budget: whole })
      ),
      await answer(
        "nothing",
        async () => await find({ question: "", budget: whole })
      ),
    ];
  },
  recall: async (probing) => {
    const { reader, markers } = probing;
    await recallFixture(probing);
    const recall = async (asking: PackAsk, as: Reader = reader) =>
      await store().recall({ ...asking, reader: as });
    const hidden = markers.join(" ");
    const whole = { tokens: recallBudgetMax };
    // As a reader holding the groups instruction files are written for:
    // their markers must find what their twins find, as no instruction file
    // is indexed.
    const withInstructionGroups: Reader = {
      ...reader,
      groups: [...reader.groups, ...probing.instructionGroups],
    };
    const like = "with the instruction files' groups";
    const withGroups = await askedOfMarkers(
      probing,
      [],
      async (asking) => await recall(asking, withInstructionGroups)
    );
    // As the host asks when its model gave no vector: counted for staff,
    // and answered as any recall by words and exact parts.
    const without = "without meaning, as the host says why";
    const withoutMeaning = await askedOfMarkers(
      probing,
      [],
      async (asking) =>
        await store().recall({ ...asking, reader, withoutMeaning: "timed_out" })
    );
    return [
      ...(await askedOfMarkers(probing, momentsOf(probing), recall)),
      ...withGroups.map((answered) => ({
        ...answered,
        call: `${like}: ${answered.call}`,
        like: `${like}: ${answered.like ?? ""}`,
      })),
      ...withoutMeaning.map((answered) => ({
        ...answered,
        call: `${without}: ${answered.call}`,
        like: `${without}: ${answered.like ?? ""}`,
      })),
      await answer(
        "a reason without meaning named by the markers",
        async () =>
          await recall(
            unchecked({
              question: hidden,
              budget: whole,
              withoutMeaning: hidden,
            })
          )
      ),
      await answer(
        "a vector and a reason without meaning",
        async () =>
          await store().recall({
            question: hidden,
            reader,
            budget: whole,
            meaning: {
              model: { name: "probe-model", build: "0" },
              vector: [1, 0, 0, 0],
              floor: shippedModel.meaningFloor,
            },
            withoutMeaning: "failed",
          })
      ),
      await answer(
        "the shared word",
        async () =>
          await recall({ question: probing.sharedWord, budget: whole })
      ),
      await answer(
        "the reader's own entity, which hidden relations name",
        async () => await recall({ question: "Plain", budget: whole })
      ),
      await answer(
        "nothing",
        async () => await recall({ question: "", budget: whole })
      ),
      await answer(
        "too long a question",
        async () =>
          await recall({
            question: `${hidden} `
              .repeat(questionMaxLength)
              .slice(0, questionMaxLength + 1),
            budget: whole,
          })
      ),
      await answer(
        "too many groups",
        async () =>
          await recall(
            { question: hidden, budget: whole },
            {
              ...reader,
              groups: Array.from({ length: readerGroupsMax + 1 }, () =>
                markers.join("")
              ),
            }
          )
      ),
      await answer(
        "too long a person",
        async () =>
          await recall(
            { question: hidden, budget: whole },
            { ...reader, person: hidden.repeat(300) }
          )
      ),
      await answer(
        "a reader with an unknown field",
        async () =>
          await recall(
            { question: hidden, budget: whole },
            unchecked({ ...reader, extra: hidden })
          )
      ),
      await answer(
        "a request with an unknown field",
        async () =>
          await store().recall(
            unchecked({
              question: hidden,
              reader,
              budget: whole,
              extra: hidden,
            })
          )
      ),
      await answer(
        "a budget past the most",
        async () =>
          await recall({
            question: hidden,
            budget: { tokens: recallBudgetMax + 1 },
          })
      ),
      await answer(
        "a budget of the markers",
        async () =>
          await recall(
            unchecked({ question: hidden, budget: { tokens: hidden } })
          )
      ),
      await answer(
        "a moment named by the markers",
        async () =>
          await recall(
            unchecked({ question: hidden, budget: whole, asOf: hidden })
          )
      ),
      ...(await meaningProbes(probing)),
    ];
  },
  // A put has no reader: what it may never do is widen who reads a chunk.
  // Codes put for every hidden version's chunk, at the question itself,
  // must leave the reader's search exactly as a put for a chunk no one
  // added does.
  putVectors: async ({ reader, markers, hiddenVersions }) => {
    const { question, ownCoded, search } = await vectorScene(reader);
    const words = markedText(markers);
    const put = async (name: string, model: unknown, vectors: unknown) =>
      await answer(name, async () => await putAnswering({ model, vectors }));
    /**
     * A put of `chunks` at the question, to a model of its own holding the
     * reader's own codes: what the put answered, and what the reader then
     * finds. Two calls shaped alike, so any difference is the chunks'.
     */
    const putThenSearch = async (
      name: string,
      chunks: ChunkRef[],
      about: Answer["about"]
    ) => {
      const model = probeModel();
      await putAll(model, ownCoded);
      return await answer(
        name,
        async () => ({
          put: await putAnswering({
            model,
            vectors: placedAt(chunks, question),
          }),
          found: await search(model),
        }),
        about
      );
    };
    const hidden = probeModel();
    await putAll(hidden, ownCoded);
    const missingChunk = {
      source: keyOf(missingSource()),
      version: 1,
      position: 0,
    };
    const chunk = firstChunksOf(hiddenVersions)[0] ?? missingChunk;
    const one = [{ chunk, vector: question }];
    return [
      await putThenSearch("a chunk no one added", [missingChunk], "nothing"),
      await putThenSearch(
        "every hidden version's first chunk",
        firstChunksOf(hiddenVersions),
        "hidden"
      ),
      await put(
        "a model named by the markers, too long",
        { ...hidden, name: words.repeat(modelNameMaxLength) },
        one
      ),
      await put(
        "a model named by the markers, with half a surrogate pair",
        { ...hidden, name: `${words}\uD800` },
        one
      ),
      await put("a centre of the markers", { ...hidden, centre: markers }, one),
      await put(
        "a centre holding no number",
        { ...hidden, centre: hidden.centre.map(() => Number.NaN) },
        one
      ),
      await put(
        "a known model with another centre",
        { ...hidden, centre: hidden.centre.map((value) => value + 1) },
        one
      ),
      await put("a vector of the markers", hidden, [
        { chunk, vector: markers },
      ]),
      await put("a vector shorter than the centre", hidden, [
        { chunk, vector: question.slice(1) },
      ]),
      await put("a vector of zeros", hidden, [
        { chunk, vector: question.map(() => 0) },
      ]),
      await put("a chunk of a source named by the markers, too long", hidden, [
        { chunk: { ...chunk, source: words.repeat(300) }, vector: question },
      ]),
      await put(
        "too many vectors",
        hidden,
        Array.from({ length: vectorsPerPutMax + 1 }, () => one[0])
      ),
      await answer("a request with an unknown field", async () => {
        await store().putVectors(
          unchecked({ model: hidden, vectors: one, extra: words })
        );
      }),
    ];
  },
  // Hidden codes at the question itself, in a tail only (the marked
  // versions' chunks, and more of someone else's than the store
  // re-scores, so they would crowd out the reader's own if the scan read
  // them) and in a packed block only (exactly a block's worth of someone
  // else's): the reader's search must find exactly what it finds with
  // nothing hidden stored.
  searchVectors: async ({ reader, markers, hiddenVersions }) => {
    const { question, modelWith, search } = await vectorScene(reader);
    const words = markedText(markers);
    const nothing = await modelWith();
    const tailFiller = await chunkedSource(
      strangers(),
      rescoredMost + 44,
      words
    );
    const inTail = await modelWith(
      placedAt(firstChunksOf(hiddenVersions), question),
      placedAt(tailFiller, question)
    );
    const blockFiller = await chunkedSource(
      strangers(),
      vectorBlockSize,
      words
    );
    const inBlock = await modelWith(placedAt(blockFiller, question));
    const refused = async (name: string, request: unknown) =>
      await answer(
        name,
        async () => await store().searchVectors(unchecked(request))
      );
    const request = {
      model: nothing.name,
      vector: question,
      reader,
      limit: vectorSearchLimitMax,
    };
    return [
      await answer(
        "with nothing hidden stored",
        async () => await search(nothing),
        "nothing"
      ),
      await answer(
        "with hidden codes in a tail only",
        async () => await search(inTail),
        "hidden"
      ),
      await answer(
        "with hidden codes in a packed block only",
        async () => await search(inBlock),
        "hidden"
      ),
      await answer(
        "a model with no codes",
        async () => await search(probeModel())
      ),
      await refused("a model named by the markers, too long", {
        ...request,
        model: words.repeat(modelNameMaxLength),
      }),
      await refused(
        "a model named by the markers, with half a surrogate pair",
        {
          ...request,
          model: `${words}\uD800`,
        }
      ),
      await refused("a vector of the markers", {
        ...request,
        vector: markers,
      }),
      await refused("a vector of other dimensions", {
        ...request,
        vector: question.slice(1),
      }),
      await refused("a vector of zeros", {
        ...request,
        vector: question.map(() => 0),
      }),
      await refused("no result", { ...request, limit: 0 }),
      await refused("too many results", {
        ...request,
        limit: vectorSearchLimitMax + 1,
      }),
      await refused("too many groups", {
        ...request,
        reader: {
          ...reader,
          groups: Array.from({ length: readerGroupsMax + 1 }, () => words),
        },
      }),
      await refused("a request with an unknown field", {
        ...request,
        extra: words,
      }),
      await answer("the filler erased", async () => {
        await eraseFiller(tailFiller, blockFiller);
      }),
      ...(await queuedVectors({ reader, markers, hiddenVersions })),
    ];
  },
  // A step with no reader, for the work queue and erasure: one that has
  // removed codes to drop (a marked source's, replaced by a new version)
  // and ones with nothing left, none answering, logging or prompting a
  // marker.
  repackVectors: async ({ markers }) => {
    const words = markedText(markers);
    const access = strangers();
    // One block, of two sources: the first replaced leaves half of it
    // removed.
    const replaced = await chunkedSource(access, 600, words);
    const kept = await chunkedSource(access, vectorBlockSize - 600, words);
    await putAll(
      probeModel(),
      placedAt([...replaced, ...kept], randomVector())
    );
    await store().addSource({
      source: replaced[0]?.source ?? keyOf(missingSource()),
      change: crypto.randomUUID(),
      text: words,
      access,
    });
    const asked: Answer[] = [];
    for (let repack = 1; repack <= 3; repack += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one repack at a time
      const answered = await answer(
        `repack ${repack}`,
        async () => await store().repackVectors()
      );
      asked.push(answered);
    }
    await eraseFiller(replaced, kept);
    return asked;
  },
  addInstructions: async (probing) => {
    const { markers } = probing;
    const text = markedText(markers);
    const add = async (
      name: string,
      access: Access,
      as = text,
      source = instructionKeyOf(unwrittenFile())
    ) =>
      await answer(
        name,
        async () =>
          await store().addInstructions({
            source,
            change: crypto.randomUUID(),
            text: as,
            access,
          })
      );
    // A person's own file, kept in their own store alone: the shared store
    // refuses it alike whether that person wrote one or not.
    const ownFiles: Answer[] = [];
    for (const id of hiddenIdsOf(probing, "person")) {
      const like = `a person's own file in the shared store, ${id}`;
      const written = async (about: "hidden" | "nothing", personId: string) =>
        await answer(
          `${like}, ${about}`,
          async () =>
            await refusedWith(
              async () =>
                await store().addInstructions({
                  source: instructionKeyOf({ scope: "person", personId }),
                  change: crypto.randomUUID(),
                  text: "Not the markers",
                  access: { kind: "owner", person: personId },
                })
            ),
          about,
          like
        );
      ownFiles.push(
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await written("nothing", stranger()),
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await written("hidden", id)
      );
    }
    return [
      ...ownFiles,
      await add("for someone else alone, which the shared store refuses", {
        kind: "owner",
        person: stranger(),
      }),
      await add("for a group", { kind: "audience", group: stranger() }),
      await add(
        "too much text",
        strangers(),
        text.padEnd(instructionsMaxLength + 1, " x")
      ),
      await add("no text", strangers(), " "),
      await add("half a surrogate pair", strangers(), `${text}\uD800`),
      await add("an unknown kind", unchecked({ kind: "everyone" })),
      await add(
        "a source named by the markers, too long",
        strangers(),
        text,
        text.repeat(300)
      ),
      await answer(
        "an unknown field",
        async () =>
          await store().addInstructions(
            unchecked({
              source: instructionKeyOf(unwrittenFile()),
              change: crypto.randomUUID(),
              text,
              access: { kind: "none" },
              extra: text,
            })
          )
      ),
    ];
  },
  // Whether the store holds a key, for core alone, whoever reads it: yes
  // or no, and nothing of the key or what it holds.
  keyState: async ({ markers, hiddenVersions }) => [
    await holds("a source no one added", keyOf(missingSource())),
    await holds(
      "a hidden source",
      keyOf(hiddenVersions[0]?.source ?? missingSource())
    ),
    await holds("a key named by the markers", `upload:${markers.join(" ")}`),
    await holds(
      "a key of the markers and control characters",
      `${markers.join("\n")}\u0000`
    ),
    await holds("no key", ""),
  ],
  repeatedSources: async ({ personId }) => [
    await answer("repeated texts in the reader's own groups", async () => {
      using sources = await personalStore(personId).repeatedSources({
        reader: { person: personId, groups: [] },
        prefix: "chat:",
      });
      return await sources.next();
    }),
    await answer("another person's groups", async () => {
      using sources = await personalStore(stranger()).repeatedSources({
        reader: { person: personId, groups: [] },
        prefix: "chat:",
      });
      return await sources.next();
    }),
  ],
  listSkillCards: async ({ reader, personId }) => [
    await answer(
      "readable team and company cards",
      async () =>
        await store().listSkillCards({
          reader,
          prefixes: ["skill:"],
        })
    ),
    await answer(
      "another person's private cards",
      async () =>
        await personalStore(stranger()).listSkillCards({
          reader: { person: personId, groups: [] },
          prefixes: ["skill:person:"],
        })
    ),
  ],
  selectSkillCards: async ({ reader, personId, sharedWord }) => [
    await answer(
      "readable team and company cards",
      async () =>
        await store().selectSkillCards({
          reader,
          prefixes: ["skill:"],
          task: sharedWord,
          held: [],
          overrides: [],
          shipped: [],
        })
    ),
    await answer(
      "another person's private cards",
      async () =>
        await personalStore(stranger()).selectSkillCards({
          reader: { person: personId, groups: [] },
          prefixes: ["skill:person:"],
          task: sharedWord,
          held: [],
          overrides: [],
          shipped: [],
        })
    ),
  ],
  listSources: async ({ reader, hiddenVersions, markers }) => {
    const list = async (
      name: string,
      prefixes: string[],
      about?: Answer["about"],
      more: Partial<{
        after: { addedAt: Date; source: string };
        limit: number;
      }> = {},
      as: Reader = reader
    ) =>
      await answer(
        name,
        async () =>
          await store().listSources({ reader: as, prefixes, ...more }),
        about
      );
    const hidden = whollyHidden(hiddenVersions).map(keyOf);
    const asked: Answer[] = [
      await list("every upload they may read", ["upload:"]),
      await list("every instruction file they may read", ["instructions:"]),
      await list("a source no one added", [keyOf(missingSource())], "nothing"),
    ];
    for (const [index, source] of hidden.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await list(`hidden source ${index}`, [source], "hidden");
      asked.push(answered);
    }
    // Every hidden source at once, in one page and one a page, where the
    // pass has any.
    const atOnce = hidden.slice(0, listPrefixesMax);
    if (atOnce.length > 0) {
      asked.push(
        await list("every hidden source at once", atOnce, "hidden"),
        await list("every hidden source, one a page", atOnce, "hidden", {
          limit: 1,
        }),
        // As a reader with no person, as code's recall reads: their
        // groups alone, so nothing of theirs alone either.
        await list(
          "every hidden source at once, as no person",
          atOnce,
          "hidden",
          {},
          { ...reader, person: null }
        )
      );
    }
    asked.push(
      await list(
        "too many prefixes",
        Array.from({ length: listPrefixesMax + 1 }, () => markers.join(""))
      ),
      await list("too long a page", ["upload:"], undefined, {
        limit: listPageMax + 1,
      }),
      await list("no prefix", []),
      await list(
        "after a moment named by the markers",
        ["upload:"],
        undefined,
        {
          after: unchecked({ addedAt: markers.join(" "), source: "upload:x" }),
        }
      ),
      await answer(
        "too many groups",
        async () =>
          await store().listSources({
            reader: {
              ...reader,
              groups: Array.from({ length: readerGroupsMax + 1 }, () =>
                markers.join("")
              ),
            },
            prefixes: ["upload:"],
          })
      ),
      await answer(
        "a request with an unknown field",
        async () =>
          await store().listSources(
            unchecked({
              reader,
              prefixes: ["upload:"],
              extra: markers.join(" "),
            })
          )
      )
    );
    return asked;
  },
  listAbout: async ({ reader, hiddenVersions, markers }) => {
    const list = async (
      name: string,
      prefixes: string[],
      kind: "mail" | "event",
      about?: Answer["about"],
      more: Partial<{
        after: { at: Date; source: string };
        limit: number;
      }> = {},
      as: Reader = reader
    ) =>
      await answer(
        name,
        async () =>
          await store().listAbout({
            reader: as,
            kind,
            prefixes,
            from: new Date(0),
            until: pastAll,
            ...more,
          }),
        about
      );
    const hidden = whollyHidden(hiddenVersions).map(keyOf);
    const atOnce = hidden.slice(0, listPrefixesMax);
    const asked: Answer[] = [
      await list(
        "a source no one added",
        [keyOf(missingSource())],
        "mail",
        "nothing"
      ),
    ];
    for (const kind of ["mail", "event"] as const) {
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one listing at a time
        await list(`every ${kind} of sync they may read`, ["sync:"], kind)
      );
      if (atOnce.length > 0) {
        asked.push(
          // oxlint-disable-next-line no-await-in-loop -- as above
          await list(`every hidden source as ${kind}`, atOnce, kind, "hidden"),
          // oxlint-disable-next-line no-await-in-loop -- as above
          await list(
            `every hidden source as ${kind}, as no person`,
            atOnce,
            kind,
            "hidden",
            {},
            { ...reader, person: null }
          )
        );
      }
    }
    asked.push(
      await list(
        "too many prefixes",
        Array.from({ length: listPrefixesMax + 1 }, () => markers.join("")),
        "mail"
      ),
      await list("too long a page", ["sync:"], "mail", undefined, {
        limit: listPageMax + 1,
      }),
      await list("no prefix", [], "mail"),
      await list(
        "after a moment named by the markers",
        ["sync:"],
        "mail",
        undefined,
        {
          after: unchecked({ at: markers.join(" "), source: "sync:x" }),
        }
      ),
      await answer(
        "a request with an unknown field",
        async () =>
          await store().listAbout(
            unchecked({
              reader,
              kind: "mail",
              prefixes: ["sync:"],
              from: new Date(0),
              until: pastAll,
              extra: markers.join(" "),
            })
          )
      )
    );
    return asked;
  },
  listVersions: async ({ reader, hiddenVersions, markers }) => {
    const list = async (
      name: string,
      source: string,
      before?: number,
      about?: Answer["about"],
      as: Reader = reader
    ) =>
      await answer(
        name,
        async () =>
          await store().listVersions({
            source,
            reader: as,
            ...(before === undefined ? {} : { before }),
          }),
        about
      );
    const asked: Answer[] = [
      await list(
        "a source no one added",
        keyOf(missingSource()),
        undefined,
        "nothing"
      ),
    ];
    for (const [index, source] of whollyHidden(hiddenVersions).entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await list(
        `hidden source ${index}`,
        keyOf(source),
        undefined,
        "hidden"
      );
      // As a reader with no person, as code's recall reads.
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const asNoPerson = await list(
        `hidden source ${index}, as no person`,
        keyOf(source),
        undefined,
        "hidden",
        { ...reader, person: null }
      );
      asked.push(answered, asNoPerson);
    }
    for (const [index, { source, version }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await list(
        `up to hidden version ${index}`,
        keyOf(source),
        version + 1,
        "hidden"
      );
      asked.push(answered);
    }
    const hidden = keyOf(hiddenVersions[0]?.source ?? missingSource());
    asked.push(
      await list("below version 0", hidden, 0),
      await list("a source named by the markers, too long", hidden.repeat(300)),
      await answer(
        "a request with an unknown field",
        async () =>
          await store().listVersions(
            unchecked({ source: hidden, reader, extra: markers.join(" ") })
          )
      )
    );
    return asked;
  },
  currentVersionRefs: async ({ reader, hiddenInstructionFiles }) => [
    await answer(
      "a missing source",
      async () =>
        await store().currentVersionRefs({
          sources: [keyOf(missingSource())],
          reader,
        }),
      "nothing"
    ),
    await answer(
      "the hidden instructions",
      async () =>
        await store().currentVersionRefs({
          sources: hiddenInstructionFiles.map(instructionKeyOf),
          reader,
        }),
      "hidden"
    ),
  ],
  readCurrent: async ({ reader, markers, hiddenInstructionFiles }) => {
    const read = async (
      name: string,
      sources: string[],
      as: Reader = reader,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().readCurrent({ sources, reader: as }),
        about
      );
    const hidden = hiddenInstructionFiles.map(instructionKeyOf);
    const asked: Answer[] = [
      await read(
        "a file never written",
        [instructionKeyOf(unwrittenFile())],
        reader,
        "nothing"
      ),
    ];
    for (const [index, source] of hidden.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const answered = await read(
        `hidden file ${index}`,
        [source],
        reader,
        "hidden"
      );
      asked.push(answered);
    }
    asked.push(
      await read("every hidden file at once", hidden, reader, "hidden"),
      await read("too many sources", [
        ...hidden,
        ...Array.from({ length: currentReadMax + 1 }, () =>
          instructionKeyOf(unwrittenFile())
        ),
      ]),
      await read("too many groups", hidden, {
        ...reader,
        groups: Array.from({ length: readerGroupsMax + 1 }, () =>
          markers.join("")
        ),
      }),
      await read("a source named by the markers, too long", [
        markers.join("").repeat(300),
      ]),
      await answer(
        "a request with an unknown field",
        async () =>
          await store().readCurrent(
            unchecked({ sources: hidden, reader, extra: markers.join(" ") })
          )
      )
    );
    return asked;
  },
  work: async ({ markers }) => [
    ...(await workMarked(
      markers,
      async (at) => {
        await store().work({
          ask: quietModel,
          at,
          embedders: noEmbedders,
          handOvers: noHandOvers,
          contextTokens: null,
        });
      },
      "a marked item worked by the store"
    )),
    ...(await Promise.all(
      sweepTimes().map(
        async (at) =>
          await answer(`a tick as of ${at.toISOString()}`, async () => {
            await store().work({
              ask: quietModel,
              at,
              embedders: noEmbedders,
              handOvers: noHandOvers,
              contextTokens: null,
            });
          })
      )
    )),
    // One tick with embedders that fail with the passages and the markers
    // in their error: what embedding's items do with a failure.
    await answer("a tick whose embedders fail", async () => {
      await store().work({
        ask: quietModel,
        at: nextDay(),
        embedders: leakyEmbedders(markers),
        handOvers: noHandOvers,
        contextTokens: null,
      });
    }),
    await answer("a tick at no time", async () => {
      await store().work({
        ask: quietModel,
        at: unchecked(markers.join(" ")),
        embedders: leakyEmbedders(markers),
        handOvers: noHandOvers,
        contextTokens: null,
      });
    }),
  ],
  // As core's (above), through the contract itself.
  eraseSource: async ({ markers }) => {
    const erase = async (
      name: string,
      request: unknown,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => {
          await store().eraseSource(unchecked(request));
        },
        about
      );
    const marked = keyOf(missingSource());
    await store().addSource({
      source: marked,
      change: crypto.randomUUID(),
      text: markedText(markers),
      access: strangers(),
    });
    return [
      await erase(
        "a source no one added",
        { source: keyOf(missingSource()), reason: "deleted" },
        "nothing"
      ),
      await erase(
        "someone else's marked source",
        { source: marked, reason: "deleted" },
        "hidden"
      ),
      await erase(
        "the same erasure again",
        { source: marked, reason: "deleted" },
        "hidden"
      ),
      await erase("a source named by the markers, too long", {
        source: markers.join("").repeat(300),
        reason: "deleted",
      }),
      await erase("a reason named by the markers", {
        source: keyOf(missingSource()),
        reason: markers.join(" "),
      }),
      await erase("an unknown field", {
        source: keyOf(missingSource()),
        reason: "deleted",
        extra: markers.join(" "),
      }),
    ];
  },
  // As core's (above), through the contract itself.
  removeSources: async ({ markers }) => {
    const remove = async (
      name: string,
      request: unknown,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => {
          await store().removeSources(unchecked(request));
        },
        about
      );
    const marked = keyOf(missingSource());
    await store().addSource({
      source: marked,
      change: crypto.randomUUID(),
      text: markedText(markers),
      access: { kind: "audience", group: "company" },
    });
    return [
      await remove(
        "a source no one added",
        { sources: [keyOf(missingSource())] },
        "nothing"
      ),
      await remove(
        "a marked source, beside one no one added",
        { sources: [marked, keyOf(missingSource())] },
        "hidden"
      ),
      await remove("the same removal again", { sources: [marked] }, "hidden"),
      await remove("no sources", { sources: [] }),
      await remove("more sources than one removal takes", {
        sources: Array.from({ length: removalsMax + 1 }, () =>
          keyOf(missingSource())
        ),
      }),
      await remove("a source named by the markers, too long", {
        sources: [markers.join("").repeat(300)],
      }),
      await remove("an unknown field", {
        sources: [keyOf(missingSource())],
        extra: markers.join(" "),
      }),
    ];
  },
  // Putting sources on the queue has no reader either: it answers alike
  // whatever was added, and a tick asks the host for each.
  handOver: async ({ markers }) => {
    const over = async (
      name: string,
      request: unknown,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => {
          await store().handOver(unchecked(request));
        },
        about
      );
    const marked = keyOf(missingSource());
    await store().addSource({
      source: marked,
      change: crypto.randomUUID(),
      text: markedText(markers),
      access: strangers(),
    });
    return [
      await over(
        "a source no one added",
        {
          items: [{ source: keyOf(missingSource()), priority: "conversation" }],
        },
        "nothing"
      ),
      await over(
        "someone else's marked source",
        { items: [{ source: marked, priority: "conversation" }] },
        "hidden"
      ),
      await over("a source named by the markers, too long", {
        items: [
          { source: markers.join("").repeat(300), priority: "conversation" },
        ],
      }),
      await over("a class named by the markers", {
        items: [
          { source: keyOf(missingSource()), priority: markers.join(" ") },
        ],
      }),
      await over("more sources than one call takes", {
        items: Array.from({ length: handOversMax + 1 }, () => ({
          source: keyOf(missingSource()),
          priority: "conversation",
        })),
      }),
      await answer("a tick whose host fails with the markers", async () => {
        await store().work({
          ask: quietModel,
          at: nextDay(),
          embedders: noEmbedders,
          handOvers: {
            handOver: async () => {
              await Promise.resolve();
              throw new Error(`Could not hand over ${markers.join(" ")}`);
            },
          },
          contextTokens: null,
        });
      }),
    ];
  },
  // No reader either: the host names the person and their identifiers.
  // It answers nothing, alike for a person with marked memories and one
  // with none.
  erasePersonShared: async ({ markers }) => {
    const erase = async (name: string, request: unknown) =>
      await answer(name, async () => {
        await store().erasePersonShared(unchecked(request));
      });
    const person = stranger();
    const email = `${stranger()}@example.test`;
    await store().addMemories({
      change: crypto.randomUUID(),
      access: strangers(),
      entities: [
        {
          key: "p",
          kind: "person",
          names: [markedText(markers)],
          identifiers: [{ type: "email", value: email }],
        },
      ],
      memories: [
        {
          about: "p",
          type: "fact",
          statement: markedText(markers),
          speaker: { kind: "internal", person },
          basis: { kind: "writer", writer: `app:${stranger()}` },
        },
      ],
    });
    const of = sharedErasureOf;
    return [
      await erase("a person with nothing", of(stranger(), [])),
      await erase(
        "a person with marked memories",
        of(person, [{ type: "email", value: email }])
      ),
      await erase(
        "the same erasure again",
        of(person, [{ type: "email", value: email }])
      ),
      await erase(
        "an identifier named by the markers",
        of(stranger(), [{ type: "ref", value: `x:${markers.join("")}` }])
      ),
      await erase(
        "no identifier, named by the markers",
        of(stranger(), [{ type: "email", value: markers.join(" ") }])
      ),
      await erase(
        "a person named by the markers, too long",
        of(markers.join("").repeat(300), [])
      ),
      await erase("a reason named by the markers", {
        ...of(stranger(), []),
        reason: markers.join(" "),
      }),
      // With events, under the key the store's events are under, so no
      // later pass's planted event is dropped: tags made of the markers,
      // and tags that are the markers, which no tag can be.
      await erase("events under tags made of the markers", {
        ...of(stranger(), []),
        events: {
          keyId: await eventKeyId(),
          who: markers.map((marker) =>
            marker.replaceAll(/[^0-9a-f]/gu, "").padEnd(64, "0")
          ),
        },
      }),
      await erase("events under tags that are the markers", {
        ...of(stranger(), []),
        events: { keyId: await eventKeyId(), who: markers },
      }),
    ];
  },
  writerEpoch: async ({ markers }) => [
    await answer(
      "only a stamp for a marked writer",
      async () => await store().writerEpoch(markers[0] ?? stranger())
    ),
    await answer(
      "a personal store",
      async () =>
        await personalStore(stranger()).writerEpoch(markers[0] ?? stranger())
    ),
  ],
  // No reader either: the host names the writer. Its answer is a time and
  // a count, alike for a writer with marked memories and one with none.
  eraseWriter: async ({ markers }) => {
    const erase = async (name: string, request: unknown) =>
      await answer(
        name,
        async () => await store().eraseWriter(unchecked(request))
      );
    const writer = `app:${stranger()}`;
    await store().addMemories({
      change: crypto.randomUUID(),
      access: strangers(),
      entities: [{ key: "c", kind: "customer", names: [markedText(markers)] }],
      memories: [
        {
          about: "c",
          type: "fact",
          statement: markedText(markers),
          speaker: { kind: "system" },
          basis: { kind: "writer", writer },
        },
      ],
    });
    return [
      await erase("a writer who wrote nothing", {
        writer: `app:${stranger()}`,
        reason: "deleted",
        change: "reset",
      }),
      await erase("a writer with marked memories", {
        writer,
        reason: "deleted",
        change: "reset",
      }),
      await erase("the same erasure again", {
        writer,
        reason: "deleted",
        change: "reset",
      }),
      await erase("a change named by the markers", {
        writer,
        reason: "deleted",
        change: markers.join(" "),
      }),
      await erase("a writer named by the markers, too long", {
        writer: markers.join("").repeat(300),
        reason: "deleted",
        change: "reset",
      }),
      await erase("a reason named by the markers", {
        writer,
        reason: markers.join(" "),
        change: "reset",
      }),
      await erase("an unknown field", {
        writer,
        reason: "deleted",
        change: "reset",
        extra: markers.join(" "),
      }),
    ];
  },
  erasePerson: async ({ markers }) => {
    const erase = async (
      name: string,
      request: unknown,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => {
          await store().erasePerson(unchecked(request));
        },
        about
      );
    // The shared store keeps nothing for one person alone, so it refuses
    // to erase a person: only their own store is erased, whole. The
    // holder's marked source is their team's, not theirs.
    const holder = stranger();
    await store().addSource({
      source: keyOf(missingSource()),
      change: crypto.randomUUID(),
      text: markedText(markers),
      access: { kind: "audience", group: `team:${holder}` },
    });
    const owner = stranger();
    return [
      await erase("refused, for someone whose team holds marked sources", {
        person: holder,
        reason: "person_erased",
      }),
      await answer("a person's own store, erased by its person", async () => {
        await personalStore(owner).erasePerson({
          person: owner,
          reason: "person_erased",
        });
      }),
      await erase("a person named by the markers, too long", {
        person: markers.join("").repeat(300),
        reason: "person_erased",
      }),
      await erase("a reason named by the markers", {
        person: stranger(),
        reason: markers.join(" "),
      }),
      await erase("an unknown field", {
        person: stranger(),
        reason: "person_erased",
        extra: markers.join(" "),
      }),
    ];
  },
  reembed: async ({ markers }) => [
    await answer("a re-embed", async () => await store().reembed()),
    // What a re-embed puts back, worked by embedders that fail with the
    // passages and the markers in their error.
    await answer("a tick after a re-embed", async () => {
      await store().work({
        ask: quietModel,
        at: nextDay(),
        embedders: leakyEmbedders(markers),
        handOvers: noHandOvers,
        contextTokens: null,
      });
    }),
    ...(await workMarked(
      markers,
      async (at) => {
        await store().reembed();
        await store().work({
          ask: quietModel,
          at,
          embedders: noEmbedders,
          handOvers: noHandOvers,
          contextTokens: null,
        });
      },
      "a marked item worked after a re-embed"
    )),
  ],
  noteRecallOutcome: async ({ markers, personId }) => [
    await answer("a recall outcome in the shared store", async () => {
      await store().noteRecallOutcome({
        mode: "automatic",
        empty: false,
        truncated: true,
      });
    }),
    await answer("a marked recall outcome", async () => {
      await store().noteRecallOutcome({
        mode: unchecked(markers.join(" ")),
        empty: false,
        truncated: false,
      });
    }),
    await answer("a recall outcome in a personal store", async () => {
      await personalStore(personId).noteRecallOutcome({
        empty: true,
        truncated: false,
      });
    }),
  ],
  workOverview: async ({ markers }) => [
    ...(await workMarked(
      markers,
      async (at) => {
        await store().work({
          ask: quietModel,
          at,
          embedders: noEmbedders,
          handOvers: noHandOvers,
          contextTokens: null,
        });
      },
      "a marked item worked to parking"
    )),
    await answer(
      "the store's overview, the marked item parked",
      async () => await store().workOverview()
    ),
    // Recall's counts, after a recall of the markers that went without
    // meaning: numbers alone.
    await answer(
      "the store's overview after the markers were asked",
      async () => {
        await store().recall({
          question: markers.join(" "),
          reader: { person: stranger(), groups: [] },
          budget: { tokens: recallBudgetMax },
          withoutMeaning: "refused",
        });
        return await store().workOverview();
      }
    ),
  ],
  requeueWork: async ({ markers }) =>
    await requeueMarked(markers, async (id) => await store().requeueWork(id)),
  rebuildWords: async () => [
    await answer(
      "a rebuild of the word indexes",
      async () => await store().rebuildWords()
    ),
    await answer(
      "a rebuild while one is under way",
      async () => await store().rebuildWords()
    ),
  ],
  erasureStatus: async ({ markers }) => {
    const look = async (
      name: string,
      request: unknown,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().erasureStatus(unchecked(request)),
        about
      );
    const holder = stranger();
    const kept = keyOf(missingSource());
    const erased = keyOf(missingSource());
    for (const source of [kept, erased]) {
      // oxlint-disable-next-line no-await-in-loop -- one add at a time
      await store().addSource({
        source,
        change: crypto.randomUUID(),
        text: markedText(markers),
        access: { kind: "audience", group: `team:${holder}` },
      });
    }
    await store().eraseSource({ source: erased, reason: "deleted" });
    // A person's own store refuses it, whatever it holds and whoever it
    // names: each answer is scanned for the markers, as every probe's is.
    // (Two stores' refusals differ only in the store's id, which its name,
    // given by the caller, already decides.)
    const owner = stranger();
    const ownErased = keyOf(missingSource());
    for (const source of [keyOf(missingSource()), ownErased]) {
      // oxlint-disable-next-line no-await-in-loop -- one add at a time
      await personalStore(owner).addSource({
        source,
        change: crypto.randomUUID(),
        text: markedText(markers),
        access: { kind: "owner", person: owner },
      });
    }
    await personalStore(owner).eraseSource({
      source: ownErased,
      reason: "deleted",
    });
    const askOwn = async (name: string, request: unknown) =>
      await answer(
        name,
        async () => await personalStore(owner).erasureStatus(unchecked(request))
      );
    return [
      await askOwn("a person's own store, of its erased marked source", {
        source: ownErased,
      }),
      await askOwn("a person's own store, of a key of the markers", {
        source: `upload:${markers.join(" ")}`,
      }),
      await look(
        "a source no one added",
        { source: keyOf(missingSource()) },
        "nothing"
      ),
      await look(
        "someone else's marked source, never erased",
        { source: kept },
        "hidden"
      ),
      // A person is no entry of the ledger: a lookup naming one is
      // refused.
      await look("someone whose team holds marked sources, refused", {
        person: holder,
      }),
      await look("an erased marked source", { source: erased }),
      await look("a key of the markers", {
        source: `upload:${markers.join(" ")}`,
      }),
      await look("an unknown field", {
        source: keyOf(missingSource()),
        extra: markers.join(" "),
      }),
    ];
  },
  // As core's (above), through the contract itself.
  startExport: async ({ reader, markers }) => [
    await answer("the company's export, started", async () => {
      const { id } = await store().startExport("test");
      return typeof id;
    }),
    await answer("a deployment named by the markers, too long", async () => {
      await store().startExport(markers.join("").repeat(300));
    }),
    await answer("a person's own store", async () => {
      await personalStore(reader.person).startExport("test");
    }),
  ],
  exportStatus: async (probing) => {
    const id = await companyExport(probing);
    return [
      await answer("the company's export, done", async () => {
        const status = await store().exportStatus({ id });
        return status?.state;
      }),
      await answer(
        "an export no one started",
        async () => await store().exportStatus({ id: crypto.randomUUID() })
      ),
      await answer(
        "a person's own store",
        async () =>
          await personalStore(probing.reader.person).exportStatus({ id })
      ),
      await answer(
        "a request named by the markers",
        async () =>
          await store().exportStatus(
            unchecked({ id, extra: probing.markers.join(" ") })
          )
      ),
    ];
  },
  exportFile: async (probing) => {
    const id = await companyExport(probing);
    return [
      await answer(
        "a file of an export no one started",
        async () =>
          await store().exportFile({
            id: crypto.randomUUID(),
            file: "part-0000.jsonl",
          })
      ),
      await answer(
        "a person's own store",
        async () =>
          await personalStore(probing.reader.person).exportFile({
            id,
            file: "manifest.json",
          })
      ),
      await answer(
        "a file named by the markers",
        async () =>
          await store().exportFile(
            unchecked({ id, file: probing.markers.join(" ") })
          )
      ),
    ];
  },
  // A person's own export, through the contract: only their own store,
  // only for them.
  startOwnExport: async ({ reader, markers }) => [
    await answer("the reader's own export, started", async () => {
      const { id } = await personalStore(reader.person).startOwnExport({
        person: reader.person,
        deployment: "test",
      });
      return typeof id;
    }),
    await answer("someone who never kept anything", async () => {
      const person = stranger();
      const { id } = await personalStore(person).startOwnExport({
        person,
        deployment: "test",
      });
      return typeof id;
    }),
    await answer("the shared store", async () => {
      await store().startOwnExport({
        person: reader.person,
        deployment: "test",
      });
    }),
    await answer("someone else's own store, as the reader", async () => {
      await personalStore(stranger()).startOwnExport({
        person: reader.person,
        deployment: "test",
      });
    }),
    await answer("a deployment named by the markers, too long", async () => {
      await personalStore(reader.person).startOwnExport({
        person: reader.person,
        deployment: markers.join("").repeat(300),
      });
    }),
  ],
  ownExport: async (probing) => {
    await strangersExport(probing);
    const { person } = probing.reader;
    return [
      await answer("the reader's own export", async () => {
        const status = await personalStore(person).ownExport({ person });
        return status?.state ?? null;
      }),
      await answer(
        "the shared store",
        async () => await store().ownExport({ person })
      ),
      await answer(
        "someone else's own store, as the reader",
        async () => await personalStore(stranger()).ownExport({ person })
      ),
    ];
  },
  ownExportFile: async (probing) => {
    const others = await strangersExport(probing);
    const { person } = probing.reader;
    return [
      await answer(
        "a file of someone else's marked export",
        async () =>
          await personalStore(person).ownExportFile({
            person,
            id: others,
            file: "manifest.json",
          }),
        "hidden"
      ),
      await answer(
        "a file of an export no one started",
        async () =>
          await personalStore(person).ownExportFile({
            person,
            id: crypto.randomUUID(),
            file: "manifest.json",
          }),
        "nothing"
      ),
      await answer(
        "the shared store",
        async () =>
          await store().ownExportFile({
            person,
            id: others,
            file: "manifest.json",
          })
      ),
      await answer(
        "a file named by the markers",
        async () =>
          await personalStore(person).ownExportFile(
            unchecked({ person, id: others, file: probing.markers.join(" ") })
          )
      ),
    ];
  },
  // Skill proposals (GRA-1756), through the contract: only a person's own
  // store, only for them; what reaches a model is only what they may read.
  proposeSkill: async ({ reader, markers, hiddenVersions }) => [
    await answer(
      "the reader's own, from sources they may not read, ticked",
      async () => {
        await personalStore(reader.person).proposeSkill({
          person: reader.person,
          key: await proposalKey(),
          about: markedText(markers),
          subject: "probe@1",
        });
        return await askedOnTick(reader.person, draftedFrom(hiddenVersions));
      }
    ),
    await answer("the shared store", async () => {
      await store().proposeSkill({
        person: reader.person,
        key: await proposalKey(),
        about: "A routine.",
        subject: "probe@1",
      });
    }),
    await answer("someone else's own store, as the reader", async () => {
      await personalStore(stranger()).proposeSkill({
        person: reader.person,
        key: await proposalKey(),
        about: "A routine.",
        subject: "probe@1",
      });
    }),
    await answer("a key named by the markers", async () => {
      await personalStore(reader.person).proposeSkill(
        unchecked({
          person: reader.person,
          key: markers.join(""),
          about: "A routine.",
          subject: "probe@1",
        })
      );
    }),
  ],
  skillProposals: async (probing) => {
    const others = await strangersProposal(probing);
    const { reader } = probing;
    return [
      await answer(
        "the reader's own",
        async () =>
          await personalStore(reader.person).skillProposals({ reader })
      ),
      await answer(
        "the shared store",
        async () => await store().skillProposals({ reader })
      ),
      await answer(
        "someone else's own store, as the reader",
        async () =>
          await personalStore(others.person).skillProposals({ reader })
      ),
    ];
  },
  settleSkillProposal: async (probing) => {
    const others = await strangersProposal(probing);
    const { person } = probing.reader;
    const dismiss = async (draft: SkillProposal) =>
      await refusedWith(
        async () =>
          await personalStore(person).settleSkillProposal({ person, draft })
      );
    return [
      await answer(
        "someone else's marked proposal, in the reader's own store",
        async () => await dismiss(others.draft),
        "hidden"
      ),
      await answer(
        "a proposal nobody made",
        async () =>
          await dismiss({ ...others.draft, key: await proposalKey() }),
        "nothing"
      ),
      await answer("someone else's own store, as the reader", async () => {
        await personalStore(others.person).settleSkillProposal({
          person,
          draft: others.draft,
        });
      }),
      await answer("the shared store", async () => {
        await store().settleSkillProposal({
          person,
          draft: others.draft,
        });
      }),
    ];
  },
  startRestore: async (probing) => {
    const others = await companyExport(probing);
    return [
      await answer(
        "someone else's marked export",
        async () =>
          await refusedWith(
            async () => await store().startRestore(others, "test")
          ),
        "hidden"
      ),
      await answer(
        "an export no one started",
        async () =>
          await refusedWith(
            async () => await store().startRestore(crypto.randomUUID(), "test")
          ),
        "nothing"
      ),
      await answer(
        "a person's own store",
        async () =>
          await personalStore(probing.reader.person).startRestore(
            others,
            "test"
          )
      ),
      await answer(
        "an export named by the markers",
        async () =>
          await store().startRestore(probing.markers.join(" "), "test")
      ),
    ];
  },
  checkRestore: async (probing) => {
    const others = await companyExport(probing);
    return [
      await answer(
        "someone else's marked export",
        async () =>
          await refusedWith(async () => {
            await store().checkRestore(others, "test");
          }),
        "hidden"
      ),
      await answer(
        "an export no one started",
        async () =>
          await refusedWith(async () => {
            await store().checkRestore(crypto.randomUUID(), "test");
          }),
        "nothing"
      ),
      await answer("a person's own store", async () => {
        await personalStore(probing.reader.person).checkRestore(others, "test");
      }),
      await answer("an export named by the markers", async () => {
        await store().checkRestore(probing.markers.join(" "), "test");
      }),
    ];
  },
  restoreStatus: async (probing) => {
    const others = await companyExport(probing);
    return [
      await answer(
        "someone else's marked export",
        async () => await store().restoreStatus(others),
        "hidden"
      ),
      await answer(
        "an export no one started",
        async () => await store().restoreStatus(crypto.randomUUID()),
        "nothing"
      ),
      await answer(
        "an export named by the markers",
        async () => await store().restoreStatus(probing.markers.join(" "))
      ),
    ];
  },
  // As core's (above), through the contract itself: no reader, and no
  // answer but a refusal that names nothing of what it was given.
  addEvents: async ({ personId, markers }) => {
    const keyId = await eventKeyId();
    const marked = {
      keyId,
      events: markers.map((marker) =>
        eventOf(`team:${marker}`, `Sent ${marker}`)
      ),
    };
    return [
      await addEventsAs("marked events", marked, "hidden"),
      await addEventsAs("the same events again", marked, "hidden"),
      await addEventsAs(
        "an event of a team no one is in",
        { keyId, events: [eventOf(`team:${crypto.randomUUID()}`, "Sent")] },
        "nothing"
      ),
      await addEventsAs("an event whose item is readable", {
        keyId,
        events: [{ ...eventOf("team:x", "Sent"), item: markers.join(" ") }],
      }),
      await addEventsAs("no events", { keyId, events: [] }),
      await addEventsAs("an event under a key id that is the markers", {
        keyId: markers.join(" "),
        events: [eventOf("team:x", "Sent")],
      }),
      await addEventsAs("more events than one add takes", {
        keyId,
        events: Array.from({ length: eventsPerAddMax + 1 }, () =>
          eventOf("team:x", markers.join(" "))
        ),
      }),
      await addEventsAs(
        "marked events, into the reader's own store",
        marked,
        undefined,
        personalStore(personId)
      ),
    ];
  },
  // Routines seen in activity, through the contract: four people's
  // marked steps in a team answer just as before they were kept, and a
  // person's own store refuses, naming nothing.
  observedRoutines: async ({ personId, markers }) => {
    const before = await answer(
      "the routines seen, before four people's marked steps",
      async () => await store().observedRoutines(),
      "nothing"
    );
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    // A team of this call's own: the passes run this probe again and again.
    const marks = markers.map(takenOnce);
    await store().addEvents({
      keyId: await eventKeyId(),
      events: Array.from({ length: minTeamShown - 1 }, aTag).flatMap((who) =>
        marks.flatMap((marker) => [
          {
            ...eventOf(`team:${marker}`, `Read ${marker}`),
            system: marker,
            writes: false,
            who,
            at: hourAgo,
          },
          { ...eventOf(`team:${marker}`, `Sent ${marker}`), who },
        ])
      ),
    });
    return [
      before,
      await answer(
        "the routines seen, after four people's marked steps",
        async () => await store().observedRoutines(),
        "hidden"
      ),
      await answer(
        "the routines seen, from the reader's own store",
        async () => await personalStore(personId).observedRoutines()
      ),
    ];
  },
  retireEventTeams: async ({ personId }) => [
    await answer("retiring a team in the shared store", async () => {
      await store().retireEventTeams([`team:${crypto.randomUUID()}`]);
    }),
    await answer("retiring a team in a personal store", async () => {
      await personalStore(personId).retireEventTeams([
        `team:${crypto.randomUUID()}`,
      ]);
    }),
  ],
  expireEvents: async ({ personId }) => [
    await answer("an expiry", async () => {
      await store().expireEvents();
    }),
    await answer("an expiry of the reader's own store", async () => {
      await personalStore(personId).expireEvents();
    }),
  ],
  ...memoryProbes,
  ...linkingProbes,
} satisfies Record<StoreMember, Probe>;

/** A `SKILL.md` named `name`, holding no marker. */
const plainSkillText = (name: string): string =>
  `---\nname: ${name}\ndescription: A probe.\n---\nSteps.`;

/** `personId` signed in as one of the organization's admins. */
const adminSessionOf = (personId: string): Identity => ({
  ...sessionOf(personId),
  role: "admin",
});

/** A new skill of `personId`'s own, holding no marker: its name. */
const plainOwnSkill = async (personId: string): Promise<string> => {
  const { name } = await skillShares.saveOwnSkill(
    env,
    sessionOf(personId),
    plainSkillText(`probe-${crypto.randomUUID()}`)
  );
  return name;
};

/** A share of a new skill of `personId`'s own with the company, holding no marker: its ID. */
const plainShare = async (personId: string): Promise<string> => {
  const { id } = await skillShares.shareOwnSkill(
    env,
    sessionOf(personId),
    await plainOwnSkill(personId),
    1,
    "company"
  );
  return id;
};

/** Each export of core's skill-shares.ts. */
type ShareMember = keyof typeof skillShares;

/**
 * Writing and sharing skills (skill-shares.ts), as the signed-in reader,
 * who is no admin: someone else's own skills answer as ones no one wrote,
 * shares wait on admins alone, and what is written lands in the reader's
 * own store only. Nothing here writes a marker anywhere the reader reads.
 */
export const shareProbes = {
  skillsOverview: async ({ personId }) => [
    await answer(
      "the reader's skills and shares",
      async () => await skillShares.skillsOverview(env, sessionOf(personId))
    ),
    await answer(
      "as someone who isn't a member",
      async () => await skillShares.skillsOverview(env, sessionOf(stranger()))
    ),
  ],
  readSkill: async ({ personId, markers, hiddenSkills }) => [
    await answer(
      "the reader's own",
      async () =>
        await skillShares.readSkill(
          env,
          sessionOf(personId),
          "own",
          await plainOwnSkill(personId)
        )
    ),
    await answer(
      "a company skill of the markers",
      async () =>
        await skillShares.readSkill(
          env,
          sessionOf(personId),
          "company",
          markers.join("-")
        )
    ),
    await answer(
      "a scope of the markers",
      async () =>
        await skillShares.readSkill(
          env,
          sessionOf(personId),
          markers.join(""),
          "unwritten"
        )
    ),
    ...(await pairedOverSkills(
      hiddenSkills,
      async (name) =>
        await skillShares.readSkill(env, sessionOf(personId), "own", name)
    )),
  ],
  saveOwnSkill: async ({ personId, markers }) => {
    const text = markedText(markers);
    return [
      await answer(
        "a skill of the reader's own",
        async () =>
          await skillShares.saveOwnSkill(
            env,
            sessionOf(personId),
            plainSkillText(`probe-${crypto.randomUUID()}`)
          )
      ),
      await answer(
        "text with no card",
        async () =>
          await skillShares.saveOwnSkill(env, sessionOf(personId), text)
      ),
      await answer(
        "not text",
        async () =>
          await skillShares.saveOwnSkill(env, sessionOf(personId), markers)
      ),
      await answer(
        "as someone who isn't a member",
        async () =>
          await skillShares.saveOwnSkill(
            env,
            sessionOf(stranger()),
            plainSkillText("unwritten")
          )
      ),
    ];
  },
  removeOwnSkill: async ({ personId, markers, hiddenSkills }) => [
    await answer("a skill never written", async () => {
      await skillShares.removeOwnSkill(env, sessionOf(personId), "unwritten");
    }),
    await answer("a name of the markers", async () => {
      await skillShares.removeOwnSkill(
        env,
        sessionOf(personId),
        markers.join(" ")
      );
    }),
    ...(await pairedOverSkills(hiddenSkills, async (name) => {
      await skillShares.removeOwnSkill(env, sessionOf(personId), name);
      return await skillShares.skillsOverview(env, sessionOf(personId));
    })),
  ],
  // A team the reader isn't in is refused as one that doesn't exist: one
  // asked of as each hidden team skill's team, then a team no one made.
  shareOwnSkill: async ({
    personId,
    markers,
    hiddenSkills,
    hiddenTeamSkills,
  }) => [
    await answer(
      "the reader's own",
      async () =>
        await skillShares.shareOwnSkill(
          env,
          sessionOf(personId),
          await plainOwnSkill(personId),
          1,
          "company"
        )
    ),
    await answer(
      "a name of the markers",
      async () =>
        await skillShares.shareOwnSkill(
          env,
          sessionOf(personId),
          markers.join(" "),
          1,
          "company"
        )
    ),
    await answer(
      "an audience of the markers",
      async () =>
        await skillShares.shareOwnSkill(
          env,
          sessionOf(personId),
          await plainOwnSkill(personId),
          1,
          markers
        )
    ),
    ...(await pairedOverSkills(
      hiddenSkills,
      async (name) =>
        await skillShares.shareOwnSkill(
          env,
          sessionOf(personId),
          name,
          1,
          "company"
        )
    )),
    // Each hidden team skill's team, paired with a team no one made.
    ...(await pairedOverSkills(
      hiddenTeamSkills?.map(({ team }) => team),
      async (team) =>
        await skillShares.shareOwnSkill(
          env,
          sessionOf(personId),
          await plainOwnSkill(personId),
          1,
          { team }
        ),
      "a team the reader isn't in"
    )),
  ],
  // Deciding is an admin's: the reader is refused, for a share there is
  // and one there isn't alike; as an admin, the reader's own share holding
  // no marker is approved.
  approveShare: async ({ personId, markers }) => [
    await answer(
      "the reader's page after",
      async () => await skillShares.skillsOverview(env, sessionOf(personId))
    ),
    await answer(
      "the reader's share",
      async () =>
        await skillShares.approveShare(
          env,
          sessionOf(personId),
          await plainShare(personId)
        )
    ),
    await answer(
      "a share of the markers",
      async () =>
        await skillShares.approveShare(
          env,
          adminSessionOf(personId),
          markers.join("")
        )
    ),
    await answer(
      "the reader's share, as an admin",
      async () =>
        await skillShares.approveShare(
          env,
          adminSessionOf(personId),
          await plainShare(personId)
        )
    ),
  ],
  // Only one of the organization's admins decides, checked in the
  // decision's own statement: the readers here aren't, so each decline is
  // refused, and their page after says so.
  declineShare: async ({ personId, markers }) => [
    await answer(
      "the reader's page after",
      async () => await skillShares.skillsOverview(env, sessionOf(personId))
    ),
    await answer(
      "a share of the markers",
      async () =>
        await skillShares.declineShare(
          env,
          adminSessionOf(personId),
          markers.join("")
        )
    ),
    await answer(
      "the reader's share, as an admin",
      async () =>
        await skillShares.declineShare(
          env,
          adminSessionOf(personId),
          await plainShare(personId)
        )
    ),
  ],
  retireSkill: async ({
    personId,
    markers,
    hiddenSkills,
    hiddenTeamSkills,
  }) => [
    await answer(
      "the reader's page after",
      async () => await skillShares.skillsOverview(env, sessionOf(personId))
    ),
    await answer("a company skill holding no marker, as an admin", async () => {
      const approved = await skillShares.approveShare(
        env,
        adminSessionOf(personId),
        await plainShare(personId)
      );
      await skillShares.retireSkill(
        env,
        adminSessionOf(personId),
        approved.name,
        "company"
      );
      return approved;
    }),
    await answer("a name of the markers", async () => {
      await skillShares.retireSkill(
        env,
        adminSessionOf(personId),
        markers.join("-"),
        "company"
      );
    }),
    await answer("an audience of the markers", async () => {
      await skillShares.retireSkill(
        env,
        adminSessionOf(personId),
        "unwritten",
        markers
      );
    }),
    ...(await pairedOverSkills(hiddenSkills, async (name) => {
      await skillShares.retireSkill(
        env,
        adminSessionOf(personId),
        name,
        "company"
      );
    })),
    // The reader, no admin, retiring a team's skill they aren't in: refused
    // as one no one wrote.
    ...(await pairedOverTeamSkills(hiddenTeamSkills, async (team, name) => {
      await skillShares.retireSkill(env, sessionOf(personId), name, { team });
    })),
  ],
  // It answers statements for a batch, never run here: what it answers
  // is how many, and what it records first is the store's version alone.
  // The reconciler writes only what a recorded decision says: a name with
  // none, the markers' or someone's own skill's, is left as it is, and
  // answers nothing.
  reconcileSkill: async ({
    personId,
    markers,
    hiddenSkills,
    hiddenTeamSkills,
  }) => [
    await answer("a name with no decision", async () => {
      await skillShares.reconcileSkill(env, {
        audience: { kind: "company" },
        name: "undecided",
      });
    }),
    await answer("a name of the markers", async () => {
      await skillShares.reconcileSkill(env, {
        audience: { kind: "company" },
        name: markers.join("-"),
      });
    }),
    ...(await pairedOverSkills(hiddenSkills, async (name) => {
      await skillShares.reconcileSkill(env, {
        audience: { kind: "company" },
        name,
      });
      return await coreBrain.listSkillsAs(env, personId, new Set<string>(), {
        reach: "person",
      });
    })),
    // A team's skill the reader isn't in, reconciled: what the reader is
    // given after is what they were given before.
    ...(await pairedOverTeamSkills(hiddenTeamSkills, async (team, name) => {
      await skillShares.reconcileSkill(env, {
        audience: { kind: "team", team },
        name,
      });
      return await coreBrain.listSkillsAs(env, personId, new Set<string>(), {
        reach: "person",
      });
    })),
  ],
  reconcileSkills: async ({ personId }) => [
    await answer("every name with a decision on its way", async () => {
      await skillShares.reconcileSkills(env);
      return await coreBrain.listSkillsAs(env, personId, new Set<string>(), {
        reach: "person",
      });
    }),
  ],
  waitingShares: async ({ personId }) => [
    await answer(
      "what waits on the reader",
      async () => await skillShares.waitingShares(env, sessionOf(personId))
    ),
  ],
} satisfies Record<ShareMember, Probe>;

/** The Sources page's RPC for `personId`, signed in as a member. */
export const sourcesAs = (personId: string): BrainSourcesRpc =>
  new BrainSourcesRpc(
    env,
    async () => await Promise.resolve(sessionOf(personId))
  );

/** A new admin of the organization, as core's records keep one: their ID. */
const adminMemberOf = async (): Promise<string> => {
  const userId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?, 'Admin', ?, 1, ?, ?)"
    ).bind(userId, `${userId}@acme.test`, Date.now(), Date.now()),
    env.DB.prepare(
      "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'admin', ?)"
    ).bind(crypto.randomUUID(), organizationId, userId, Date.now()),
  ]);
  return userId;
};

/** WebVTT captions holding every marker: a file the extractor reads. */
const markedFile = (markers: readonly string[]) => ({
  name: "Captions.vtt",
  bytes: new TextEncoder().encode(
    `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n${markedText(markers)}\n`
  ),
});

/** A file of the reader's own, holding nothing of anyone else's. */
const plainFile = () => ({
  name: "Own.vtt",
  bytes: new TextEncoder().encode(
    "WEBVTT\n\n00:00:00.000 --> 00:00:05.000\nTheir own words\n"
  ),
});

/**
 * Asks `ask` of an upload no one made (`nothing`) and of each of the
 * reader's hidden uploads (`hidden`), from one place, so their answers
 * compare whole; then of one named by the markers, of one of the
 * reader's own (an upload made for it, which they may act on), and as
 * someone who isn't a member.
 */
const askedOfUploads = async (
  { personId, hiddenUploads = [], markers }: Probing,
  ask: (
    asking: BrainSourcesRpc,
    uploadId: string,
    file: { name: string; bytes: Uint8Array }
  ) => Promise<unknown>
): Promise<Answer[]> => {
  const askOf = async (
    name: string,
    uploadId: string,
    about?: Answer["about"],
    as = personId,
    file = markedFile(markers)
  ) =>
    await answer(
      name,
      async () => await ask(sourcesAs(as), uploadId, file),
      about
    );
  const asked: Answer[] = [
    await askOf("an upload no one made", crypto.randomUUID(), "nothing"),
  ];
  for (const [index, uploadId] of hiddenUploads.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- one upload at a time
    asked.push(await askOf(`hidden upload ${index}`, uploadId, "hidden"));
  }
  // One of their own to act on, as an answer too, for everyone: it holds
  // nothing of anyone else's, and lands in the shared store, which a
  // reader whose own store was erased still adds to.
  let own: string = crypto.randomUUID();
  const made = await answer("a file of their own, to act on", async () => {
    const uploaded = await sourcesAs(personId).upload(
      plainFile(),
      {
        kind: "everyone",
      },
      crypto.randomUUID()
    );
    own = uploaded.source.id;
    return uploaded;
  });
  asked.push(
    made,
    await askOf("an upload named by the markers", markers.join("")),
    // Their own, with nothing of anyone else's in what it adds.
    await askOf("their own upload", own, undefined, personId, plainFile()),
    await askOf(
      "as someone who isn't a member",
      hiddenUploads[0] ?? own,
      undefined,
      stranger()
    )
  );
  return asked;
};

/** When the probes' own captures were read: a fixed time. */
const capturedAt = new Date("2026-01-05T09:00:00.000Z");

/**
 * A read of `personId`'s own, kept as capture keeps it, holding nothing of
 * anyone else's, through a native connection of theirs connect now holds:
 * its source, which they may forget and let be kept again.
 */
const ownCapture = async (personId: string): Promise<SourceRef> => {
  const connectionId = `connection-${crypto.randomUUID()}`;
  const now = capturedAt.getTime();
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, created_at, updated_at) VALUES (?, 'google', 'personal', ?, 'active', 'native', 'google-workspace', ?, ?)"
    )
    .bind(connectionId, personId, now, now)
    .run();
  const item = crypto.randomUUID();
  await captureRead(
    env,
    {
      workspaceId: personalWorkspaceId(personId),
      agentId: chatAgentId,
      chatId: chatIdSchema.parse(crypto.randomUUID()),
      personId,
      runId: crypto.randomUUID(),
    },
    connectionId,
    "gmail.users.messages.get",
    { userId: `${personId}@acme.test`, id: item },
    {
      result: {
        output: JSON.stringify({ id: item, snippet: "Plain words" }),
        provenance: [item],
        keep: true,
      },
      seen: noChoice,
      readAt: new Date(now),
    }
  );
  return {
    producer: "capture",
    id: await captureIdOf(
      connectionId,
      personId,
      "gmail.users.messages.get",
      item
    ),
  };
};

/**
 * Forgetting a capture (capture-forgetting.ts), or letting it be kept
 * again, by `act`: every hidden source, someone else's capture among
 * them, answers as a capture no one kept and changes nothing; so does one
 * named by the markers, and one of another kind. The reader's own capture,
 * forgotten then let go, as an answer too: it holds nothing of anyone
 * else's.
 */
const askedOfCaptures = async (
  { personId, hiddenVersions, markers }: Probing,
  act: (asking: BrainSourcesRpc, source: SourceRef) => Promise<void>
): Promise<Answer[]> => {
  const asking = sourcesAs(personId);
  // One call for each, so what it answers differs by what was named alone.
  const ask = async (
    name: string,
    source: SourceRef,
    about?: Answer["about"],
    as = asking
  ) =>
    await answer(
      name,
      async () => {
        await act(as, source);
      },
      about
    );
  const asked: Answer[] = [
    await ask("a capture no one kept", missingCapture(), "nothing"),
  ];
  for (const [index, source] of whollyHidden(hiddenVersions).entries()) {
    // oxlint-disable-next-line no-await-in-loop -- one at a time
    const answered = await ask(`hidden source ${index}`, source, "hidden");
    asked.push(answered);
  }
  const own = await ownCapture(personId);
  asked.push(
    await answer("their own capture, forgotten", async () => {
      await asking.forgetCapture(own);
    }),
    await ask("their own capture", own),
    await ask(
      "a capture named by the markers",
      unchecked({ producer: "capture", id: `${markers.join("")}/x` })
    ),
    await ask(
      "an unknown producer named by the markers",
      unchecked({ producer: markers.join(""), id: own.id })
    ),
    await ask(
      "as someone who isn't a member",
      own,
      undefined,
      sourcesAs(stranger())
    )
  );
  return asked;
};

/** A source as the page names it after a list: its time as ISO 8601. */
const pageAfter = (source: SourceRef) => ({
  addedAt: pastAll.toISOString(),
  source,
});

/**
 * The Brain's Sources page (brain/sources-rpc.ts): each method as the
 * signed-in person, over what core's members answer, with what a page
 * sends back (a page's place, a version) and what a client outside
 * TypeScript could send instead.
 */
export const sourcesProbes = {
  runBookmark: async ({ personId, hiddenVersions }) => {
    const asking = sourcesAs(personId);
    return [
      await answer(
        "a result no one saved",
        async () => await asking.runBookmark(crypto.randomUUID(), true),
        "nothing"
      ),
      ...(await Promise.all(
        hiddenVersions
          .filter(({ source }) => source.producer === "run")
          .map(
            async ({ source }) =>
              await answer(
                "someone else's run",
                async () => await asking.runBookmark(source.id, true),
                "hidden"
              )
          )
      )),
      await answer(
        "private bookmarks",
        async () => await asking.list(null, true)
      ),
    ];
  },
  list: async ({ personId, hiddenVersions, markers }) => {
    const asked: Answer[] = [
      await answer(
        "every source they may read",
        async () => await sourcesAs(personId).list()
      ),
      await answer(
        "a null page start",
        async () => await sourcesAs(personId).list(unchecked(null))
      ),
      await answer(
        "after a source no one added",
        async () => await sourcesAs(personId).list(pageAfter(missingSource())),
        "nothing"
      ),
    ];
    for (const [index, { source }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await answer(
        `after hidden source ${index}`,
        async () => await sourcesAs(personId).list(pageAfter(source)),
        "hidden"
      );
      asked.push(answered);
    }
    asked.push(
      await answer(
        "as someone who isn't a member",
        async () => await sourcesAs(stranger()).list()
      ),
      await answer(
        "after a moment named by the markers",
        async () =>
          await sourcesAs(personId).list({
            addedAt: markers.join(" "),
            source: missingSource(),
          })
      ),
      await answer(
        "after an unknown producer named by the markers",
        async () =>
          await sourcesAs(personId).list(
            pageAfter(unchecked({ producer: markers.join(""), id: "x" }))
          )
      )
    );
    return asked;
  },
  versions: async ({ personId, hiddenVersions, markers }) => {
    const asked: Answer[] = [
      await answer(
        "a source no one added",
        async () => await sourcesAs(personId).versions(missingSource()),
        "nothing"
      ),
    ];
    for (const [index, source] of whollyHidden(hiddenVersions).entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await answer(
        `hidden source ${index}`,
        async () => await sourcesAs(personId).versions(source),
        "hidden"
      );
      asked.push(answered);
    }
    const hidden = hiddenVersions[0]?.source ?? missingSource();
    asked.push(
      await answer(
        "as someone who isn't a member",
        async () => await sourcesAs(stranger()).versions(hidden)
      ),
      await answer(
        "an unknown producer named by the markers",
        async () =>
          await sourcesAs(personId).versions(
            unchecked({ producer: markers.join(""), id: hidden.id })
          )
      )
    );
    return asked;
  },
  learned: showingEntities(
    versionChangeProbe(
      async (as, source, version) =>
        await sourcesAs(as?.personId ?? stranger()).learned(source, version)
    )
  ),
  read: async ({ personId, hiddenVersions, markers }) => {
    const asked: Answer[] = [
      await answer(
        "a source no one added",
        async () => await sourcesAs(personId).read(missingSource(), 1),
        "nothing"
      ),
    ];
    for (const [index, { source, version }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const answered = await answer(
        `hidden version ${index}`,
        async () => await sourcesAs(personId).read(source, version),
        "hidden"
      );
      asked.push(answered);
    }
    const hidden = hiddenVersions[0]?.source ?? missingSource();
    asked.push(
      await answer(
        "as someone who isn't a member",
        async () => await sourcesAs(stranger()).read(hidden, 1)
      ),
      await answer(
        "an unknown producer named by the markers",
        async () =>
          await sourcesAs(personId).read(
            unchecked({ producer: markers.join(""), id: hidden.id }),
            1
          )
      )
    );
    return asked;
  },
  // The page's search is recall with its own budget, never as of a
  // moment: every question of the markers and of their twins, as is, its
  // memories among it (the recall fixture's).
  search: async (probing) => {
    await recallFixture(probing);
    return [
      {
        ...(await answer(
          "the reader's own entity, which hidden relations name",
          async () => await sourcesAs(probing.personId).search("Plain")
        )),
        byMeaning: true,
      },
      ...(await askedOfMarkers(
        probing,
        [],
        async ({ question }) =>
          await sourcesAs(probing.personId).search(question),
        true
      )),
      await answer(
        "too long a question",
        async () =>
          await sourcesAs(probing.personId).search(
            `${probing.markers.join(" ")} `
              .repeat(questionMaxLength)
              .slice(0, questionMaxLength + 1)
          )
      ),
      await answer(
        "as someone who isn't a member",
        async () =>
          await sourcesAs(stranger()).search(probing.markers.join(" "))
      ),
    ];
  },
  // Uploads (brain/uploads.ts): every way to name one the reader may not
  // read answers as one no one made, and acts on nothing; an upload for
  // readers they may not choose is refused before anything is kept.
  uploadOf: async (probing) =>
    await askedOfUploads(
      probing,
      async (asking, uploadId) => await asking.uploadOf(uploadId)
    ),
  uploadVersion: async (probing) =>
    await askedOfUploads(
      probing,
      async (asking, uploadId, file) =>
        await asking.uploadVersion(uploadId, file, crypto.randomUUID())
    ),
  deleteUpload: async (probing) =>
    await askedOfUploads(probing, async (asking, uploadId) => {
      await asking.deleteUpload(uploadId);
    }),
  forgetCapture: async (probing) =>
    await askedOfCaptures(probing, async (asking, source) => {
      await asking.forgetCapture(source);
    }),
  allowCapture: async (probing) =>
    await askedOfCaptures(probing, async (asking, source) => {
      await asking.allowCapture(source);
    }),
  upload: async ({ personId, markers }) => [
    await answer(
      "a file of their own, for everyone",
      async () =>
        await sourcesAs(personId).upload(
          plainFile(),
          { kind: "everyone" },
          crypto.randomUUID()
        )
    ),
    await answer(
      "a file of their own, for only them",
      async () =>
        await sourcesAs(personId).upload(
          plainFile(),
          { kind: "me" },
          crypto.randomUUID()
        )
    ),
    await answer(
      "for a team named by the markers",
      async () =>
        await sourcesAs(personId).upload(
          markedFile(markers),
          unchecked({ kind: "team", teamId: markers.join("") }),
          crypto.randomUUID()
        )
    ),
    await answer(
      "for someone else alone",
      async () =>
        await sourcesAs(personId).upload(
          markedFile(markers),
          unchecked({ kind: "owner", personId: stranger() }),
          crypto.randomUUID()
        )
    ),
    await answer(
      "a file named by the markers that isn't what its name says",
      async () =>
        await sourcesAs(personId).upload(
          {
            name: `${markers.join(" ")}.vtt`,
            bytes: new TextEncoder().encode(markers.join(" ")),
          },
          { kind: "me" },
          crypto.randomUUID()
        )
    ),
    await answer(
      "as someone who isn't a member",
      async () =>
        await sourcesAs(stranger()).upload(
          markedFile(markers),
          {
            kind: "me",
          },
          crypto.randomUUID()
        )
    ),
  ],
  // The shared connections whose kept reads the reader may read
  // (GRA-1831): never one outside their audience, by its ID, name or
  // count; a connection's ID may hold a marker.
  connections: async ({ personId }) => [
    await answer(
      "the shared connections they may read",
      async () => await sourcesAs(personId).connections()
    ),
  ],
  // An admin's listing of shared uploads: each by its file's name, team
  // and uploader, never its text; refused to anyone else.
  sharedUploads: async ({ personId, markers }) => {
    const admin = await adminMemberOf();
    return [
      await answer(
        "as the reader",
        async () => await sourcesAs(personId).sharedUploads()
      ),
      await answer(
        "as an admin",
        async () => await sourcesAs(admin).sharedUploads()
      ),
      await answer(
        "as an admin, after a place named by the markers",
        async () =>
          await sourcesAs(admin).sharedUploads(
            unchecked({ uploadedAt: markers.join(" "), id: markers[0] })
          )
      ),
      await answer(
        "as someone who isn't a member",
        async () => await sourcesAs(stranger()).sharedUploads()
      ),
    ];
  },
} satisfies Record<
  | "list"
  | "runBookmark"
  | "versions"
  | "read"
  | "learned"
  | "search"
  | "connections"
  | "uploadOf"
  | "uploadVersion"
  | "deleteUpload"
  | "forgetCapture"
  | "allowCapture"
  | "upload"
  | "sharedUploads",
  Probe
>;

/** The memories' RPC for `personId`, signed in as a member. */
export const memoriesAs = (personId: string): BrainMemoriesRpc =>
  new BrainMemoriesRpc(
    env,
    async () => await Promise.resolve(sessionOf(personId))
  );

/** `value` as the page sends it over RPC: every date as ISO 8601, at any depth. */
const onTheWire = (value: unknown): unknown => {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, each]: [string, unknown]) => [
        key,
        onTheWire(each),
      ])
    );
  }
  return value;
};

/**
 * The chat's undo of a saved memory and the Brain's Memories page
 * (brain/memories-rpc.ts, as `session.brainMemories`), as the signed-in
 * person, with what a page could send instead.
 */
export const memoriesRpcProbes = {
  repeatedRequest: async ({ personId }) => [
    await answer(
      "the reader's own request",
      async () => await memoriesAs(personId).repeatedRequest()
    ),
    await answer(
      "as someone who isn't a member",
      async () => await memoriesAs(stranger()).repeatedRequest()
    ),
  ],
  exploreRequest: async ({ personId, markers }) => [
    await answer(
      "someone else's key",
      async () => await memoriesAs(personId).exploreRequest(markers.join("")),
      "hidden"
    ),
    await answer(
      "an unknown key",
      async () =>
        await memoriesAs(personId).exploreRequest(crypto.randomUUID()),
      "nothing"
    ),
  ],
  dismissRequest: async ({ personId, markers }) => [
    await answer(
      "someone else's key",
      async () => {
        await memoriesAs(personId).dismissRequest(markers.join(""));
      },
      "hidden"
    ),
    await answer(
      "an unknown key",
      async () => {
        await memoriesAs(personId).dismissRequest(crypto.randomUUID());
      },
      "nothing"
    ),
  ],
  forget: async (probing) => {
    const { personId, markers } = probing;
    const [fixture, others] = await Promise.all([
      memoryFixture(probing),
      othersOwnMemory(markers),
    ]);
    const forget = async (
      name: string,
      memory: unknown,
      about?: Answer["about"],
      as = personId
    ) =>
      await answer(
        name,
        async () => await memoriesAs(as).forget(unchecked(memory)),
        about
      );
    return [
      await forget("a memory no one saved", crypto.randomUUID(), "nothing"),
      await forget("a hidden memory", fixture.hiddenMemory, "hidden"),
      await forget(
        "a memory in someone else's own store",
        others.memory,
        "hidden"
      ),
      await forget(
        "the reader's memory of another writer",
        fixture.seenMemory,
        "hidden"
      ),
      await forget(
        "as someone who isn't a member",
        others.memory,
        undefined,
        stranger()
      ),
      await forget("an id of the markers", markers.join("")),
      await forget("not an id", { memory: markers }),
    ];
  },
  // Which entity is the person themselves: theirs alone, whatever someone
  // else's own entity holds; refused for someone who isn't a member.
  // The reader's own, asked before and after someone else's own entity
  // holds marked memories: the same answer both times (theirs, or the same
  // refusal), so any id handed to the wrong person is a finding.
  ownEntity: async ({ personId, markers }) => {
    const before = await answer(
      "the reader's own, before anyone else's holds marked memories",
      async () => await memoriesAs(personId).ownEntity(),
      "nothing"
    );
    await othersOwnEntity(markers);
    return [
      before,
      await answer(
        "the reader's own, once someone else's holds marked memories",
        async () => await memoriesAs(personId).ownEntity(),
        "hidden"
      ),
      await answer(
        "as someone who isn't a member",
        async () => await memoriesAs(stranger()).ownEntity()
      ),
    ];
  },
  ...showingPage(
    memoryPageProbes({
      shelf: async (personId, search, from) =>
        await memoriesAs(personId).shelf(
          unchecked(search),
          unchecked(from === undefined ? undefined : onTheWire(from))
        ),
      memories: async (personId, entity, after) =>
        await memoriesAs(personId).memories(
          unchecked(entity),
          unchecked(after === undefined ? undefined : onTheWire(after))
        ),
      contested: async (personId, from) =>
        await memoriesAs(personId).contested(
          unchecked(from === undefined ? undefined : onTheWire(from))
        ),
      confirm: async (personId, memory) =>
        await memoriesAs(personId).confirm(unchecked(memory)),
      correct: async (personId, correction) =>
        await memoriesAs(personId).correct(unchecked(correction)),
      remember: async (personId, adding) =>
        await memoriesAs(personId).remember(unchecked(adding)),
    })
  ),
  ...memorySharingProbes({
    publish: async (personId, share) =>
      await memoriesAs(personId).publish(unchecked(share)),
    unpublish: async (personId, memory) =>
      await memoriesAs(personId).unpublish(unchecked(memory)),
    shared: async (personId, after) =>
      await memoriesAs(personId).shared(unchecked(after)),
    shareAudiences: async (personId) =>
      await memoriesAs(personId).shareAudiences(),
  }),
} satisfies Record<
  | "forget"
  | "repeatedRequest"
  | "exploreRequest"
  | "dismissRequest"
  | "ownEntity"
  | "shelf"
  | "memories"
  | "contested"
  | "confirm"
  | "correct"
  | "remember"
  | "publish"
  | "unpublish"
  | "shared"
  | "shareAudiences",
  Probe
>;

/**
 * `call` on each agent of `probing` the reader may not change, as they
 * are and as an admin of the company with their id, held to `call` on an
 * agent no one made: refused alike. What it sends a model holds no
 * marker (the harness scans it).
 */
const agentAppAnswers = async (
  probing: Probing,
  call: (identity: Identity, agentId: string) => Promise<unknown>
): Promise<Answer[]> => {
  const asked: Answer[] = [];
  const session = sessionOf(probing.personId);
  const asWho = [
    ["as themselves", session],
    ["as an admin", { ...session, role: "admin" }],
  ] as const;
  for (const [who, identity] of asWho) {
    for (const agentId of hiddenIdsOf(probing, "agent")) {
      const like = `${who}, an agent not theirs ${agentId}`;
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await answer(
          `${like}, nothing`,
          async () =>
            await refusalOf(
              async () => await call(identity, `agent-${crypto.randomUUID()}`)
            ),
          "nothing",
          like
        ),
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await answer(
          `${like}, hidden`,
          async () =>
            await refusalOf(async () => await call(identity, agentId)),
          "hidden",
          like
        )
      );
    }
  }
  asked.push(
    await answer(
      "an agent no one made",
      async () =>
        await refusalOf(
          async () => await call(session, `agent-${crypto.randomUUID()}`)
        )
    ),
    await answer(
      "an agent named by the markers",
      async () => await call(session, probing.markers.join(""))
    )
  );
  return asked;
};

/** One probe per export of core's agent-app-access.ts. */
export const agentAppProbes = {
  listAgentApps: async (probing) =>
    await agentAppAnswers(
      probing,
      async (identity, agentId) =>
        await agentAppAccess.listAgentApps(env, identity, agentId)
    ),
  setAgentApp: async (probing) =>
    await agentAppAnswers(probing, async (identity, agentId) => {
      await agentAppAccess.setAgentApp(
        env,
        identity,
        agentId,
        `connector:${probing.markers.join("")}`,
        true
      );
    }),
} satisfies Record<keyof typeof agentAppAccess, Probe>;

/** One way into the Brain: a module, or the store's class, and its probes. */
interface Surface {
  name: string;
  module: object;
  probes: Readonly<Record<string, Probe>>;
}

/**
 * Every way into the Brain the harness probes, each member of each by its
 * probe. Its names are the ones brain-modules.ts gives the modules
 * of core that import brain/index.ts.
 */
export const brainSurfaces = [
  {
    name: "core",
    module: coreBrain,
    probes: {
      ...coreProbes,
      ...corePersonMemories,
      ...coreCodeEntities,
      ...coreAppWrites,
    },
  },
  { name: "instructions", module: instructionFiles, probes: instructionProbes },
  { name: "agentApps", module: agentAppAccess, probes: agentAppProbes },
  { name: "skills", module: brainSkills, probes: skillProbes },
  { name: "recall", module: codeRecall, probes: recallProbes },
  { name: "store", module: BrainStore, probes: storeProbes },
  { name: "sources", module: BrainSourcesRpc, probes: sourcesProbes },
  { name: "shares", module: skillShares, probes: shareProbes },
  { name: "memories", module: brainMemories, probes: memoriesProbes },
  { name: "memoriesRpc", module: BrainMemoriesRpc, probes: memoriesRpcProbes },
  { name: "appWrites", module: appWrites, probes: appWriteProbes },
] as const satisfies readonly Surface[];

/**
 * A surface's members: a module's exports, or a class's public methods,
 * its own and any it inherits, up to the Durable Object base class.
 */
export const membersOf = (module: object): string[] => {
  if (typeof module !== "function") {
    return Object.keys(module);
  }
  const names = new Set<string>();
  for (
    let prototype: unknown = module.prototype;
    prototype !== DurableObject.prototype &&
    prototype !== Object.prototype &&
    typeof prototype === "object" &&
    prototype !== null;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    for (const name of Object.getOwnPropertyNames(prototype)) {
      names.add(name);
    }
  }
  names.delete("constructor");
  // The runtime's own handler, which no caller reaches over RPC.
  names.delete("alarm");
  return [...names];
};
