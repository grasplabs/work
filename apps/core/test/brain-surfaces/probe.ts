import type { Access, Reader } from "@grasp-os/brain/contract";
import type { Authority } from "@grasp-os/shared/permissions";
import { authoritySchema } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";

import type { InstructionFile, SourceRef } from "../../src/brain/index.ts";
import { stopIfEnded } from "../test-attempts.ts";

// What a probe of the Brain is (index.ts): the reader it calls as, the
// answers it gives back, and how those are read for a marker.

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
   * a turn others read recalls (chat/assistant/turn-recall.ts), whatever
   * `personal` says.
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
   * (skills/instruction-files.ts): another person's, another agent's, an App's
   * they don't build, or, to someone who isn't a member, the company's.
   * Each must answer exactly as a file never written.
   */
  hiddenInstructionFiles: readonly InstructionFile[];
  /**
   * Agents of someone else's own (core's agents/agents.ts), each with a file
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
export const answer = async (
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
export const unchecked = (value: unknown): never =>
  // SAFETY: the surfaces check what they are given; probes hand them what
  // the type rules out, as a call from outside TypeScript could.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  value as never;

/** Someone none of the harness's readers is. */
export const stranger = (): string => `stranger-${crypto.randomUUID()}`;

/**
 * Readers of the shared store none of the harness's readers is among: a
 * group of a stranger's. The shared store keeps nothing for one person
 * alone (it refuses it), so someone else's content there is a group's.
 */
export const strangers = (): Access => ({
  kind: "audience",
  group: `team:${stranger()}`,
});

/**
 * `probe`, of a surface that shows entities to people or to code: what a
 * page rests on (`restsOn`, `restsOnWords`: the versions and the memories
 * in a writer's own word behind its names, matches and
 * memories) is the host's to keep, so an answer carrying it hands the
 * harness the markers, and is found as a leak.
 */
export const showingEntities =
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

/** An agent of the reader's, with a file of its own nobody wrote. */
export const readersAgent = (personId: string): Authority =>
  authoritySchema.parse({
    subject: { type: "agent", agentId: `agent-${crypto.randomUUID()}` },
    onBehalfOf: personId,
    mode: "interactive",
  });

/** The code of `error`, as a comparison holds it. */
export const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "code" in error
    ? error.code
    : "an error with no code";

/** The code `call` was refused with, or `null` when it wasn't. */
export const refusalOf = async (
  call: () => Promise<unknown>
): Promise<unknown> => {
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
export const refusedWith = async (
  call: () => Promise<unknown>
): Promise<unknown> => {
  try {
    await call();
    return { refused: null };
  } catch (error) {
    return { refused: error instanceof Error ? error.message : "not an error" };
  }
};

/** `personId`'s session, as the RPC layer builds an `Identity`. */
export const sessionOf = (personId: string): Identity => ({
  userId: personId,
  email: "reader@acme.test",
  name: "Reader",
  role: "user",
  teams: [],
  staff: false,
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
});
