import { vectorModelNameOf, vectorsPerPutMax } from "@grasp-os/brain/contract";
import type {
  Access,
  ChunkRef,
  FoundBy,
  Reader,
} from "@grasp-os/brain/contract";
import { engram1 } from "@grasp-os/embed/model-files";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { searchBrainBudget } from "../src/brain/search.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { killStore } from "./brain-store-copy.ts";
import { recallFrom } from "./recall-from.ts";
import { resetStorage } from "./reset-storage.ts";
import { percentile, seededRandom } from "./statistics.ts";
import { stopIfEnded } from "./test-attempts.ts";
import { testBinding } from "./test-env.ts";

// The Brain's recall at scale: a synthetic company of known passages, read
// by several people through overlapping groups, recalled at each size of a
// ladder, through the store's own boundary. CI runs it at the two small
// sizes below, for what it checks; vite.brain-scale.config.ts says how to
// run the whole ladder, up to a million chunks, on request.
//
// Everything is made from fixed seeds, so every run holds the same store:
//
// - Fillers: chunks of a few made-up words around one of `topics` topic
//   words, each with a vector near its topic's direction, readable by one
//   of `fillerGrants` in turn (one group, several, a group nobody is in, or
//   nobody). Each size adds fillers from the next chunk on, until the store
//   holds exactly the size's chunks, which the test reads back.
// - Per question, a passage only words find (the question's own keyword
//   and topic word, its vector elsewhere) and one only meaning finds (other
//   words, its vector next to the question's), each readable by some
//   readers and not others. Each size adds a new version of both, so their
//   history grows with the ladder and only the newest may be cited.
// - Per question, distractors no reader may read that would rank first if
//   they leaked: the keyword and the question's own vector, for a group
//   nobody is in, or for nobody; and one granted to three readers' groups,
//   then revoked, at each size: every reader asks both ways while it is
//   granted, which finds its words' chunk by words and its vector's by
//   meaning, and again on the warm store as soon as it is revoked.
//
// Every write must make the source's next version. Every answer is
// checked: each passage it cites the reader may read, of the source's
// current version, at a position it has, with that version's text; it
// cites what the reader may read of the question's passages, each found
// the way it was made to be found; and a vector search finds ten distinct
// chunks. Each reader also searches by the vector of the first filler of
// each grant they may read, which is in that grant's oldest block of
// codes: its own vector is nearest, so it is found unless the scan skips
// the block. The test asserts that only, never a time. Each size prints one
// `BRAIN_SCALE` JSON line with what it measured: latency in workerd's
// clock, which moves in whole milliseconds and only on I/O, per request,
// cold (the store killed before it, as a restart or eviction leaves it),
// warm one at a time, and warm `concurrency` at once from every reader
// (each timed from when its batch was sent, so it waits on the others:
// one store answers one request at a time), of the vector scan alone
// (`searchVectors`) and of the whole recall (words, exact parts, entities,
// memories and meaning, packed: `recall`), whose meaning way runs the same
// scan. The vectors are synthetic, of Engram 1's width, and recall finds
// by meaning above Engram 1's floor; the question's vector is given: the
// time the host takes to embed it (core's `questionVectorMs`) is not in
// these numbers.
//
// Each attempt, a retry too, starts from empty storage and records of
// its own; work an attempt left going, cut off at its timeout, stops at
// its next ask of the store or the records (test-attempts.ts).

/** The ladder, in chunks the store holds: CI's, or a run's own. */
const { sizes } = z
  .object({ sizes: z.array(z.int().positive()).min(1) })
  .default({ sizes: [1000, 6000] })
  .parse(testBinding("BRAIN_SCALE"));

/** The width of Engram 1's vectors. */
const dimensions = 384;

/** Chunks per filler source, one paragraph each: one put of vectors. */
const perSource = vectorsPerPutMax;

/** Topics the fillers are about, each a word and a direction. */
const topics = 32;

/** Questions asked, of every reader. */
const questions = 8;

/** Chunks planted for each question: two to find, four never to. */
const plantedPerQuestion = 6;

/** Requests sent at once, warm. */
const concurrency = 8;

/** Rounds of every question of every reader sent `concurrency` at once. */
const concurrentRounds = 3;

/** Requests timed cold, each after the store was killed. */
const coldSamples = 8;

/** Chunks a vector search asks for, and must find, distinct. */
const searchLimit = 10;

/**
 * The default CPU limit of a request on Cloudflare, 30 s. The run measures
 * no CPU time: it counts the requests that took longer in workerd's
 * clock, wall time that includes waiting on the store and on the others
 * sent with it. A request under it spent less CPU than that; one over it
 * may or may not have, so a count above 0 says to look, not that the
 * limit was reached.
 */
const requestLimitMs = 30_000;

/** The pack's budget, as the model's own search asks. */
const budget = searchBrainBudget;

/**
 * The least cosine recall finds by meaning: Engram 1's, the model core
 * ships, named here because core's tests run another as the shipped one
 * (`coreProject` in vite.config.ts), whose floor lets everything in.
 */
const floor = engram1.meaningFloor;

const model = { name: "scale", build: "1" };
const modelName = vectorModelNameOf(model);

/** The shared store, for this attempt only. */
const store = () => {
  stopIfEnded();
  return inJurisdiction(env, env.BRAIN_STORE).getByName("brain");
};

const group = {
  everyone: "group-everyone",
  sales: "group-sales",
  eng: "group-eng",
  engEu: "group-eng-eu",
  legal: "group-legal",
  board: "group-board",
} as const;

const everyone: Access = { kind: "audience", group: group.everyone };
const sales: Access = { kind: "audience", group: group.sales };
const engOrLegal: Access = {
  kind: "readers",
  groups: [group.eng, group.legal],
};
const engEuOrBoard: Access = {
  kind: "readers",
  groups: [group.engEu, group.board],
};
const board: Access = { kind: "audience", group: group.board };
const nobody: Access = { kind: "none" };

/** `list`'s item at `index`, round and round. */
const nth = <T>(list: readonly [T, ...T[]], index: number): T =>
  list[index % list.length] ?? list[0];

/** Who may read the fillers, a source each in turn. */
const fillerGrants = [
  everyone,
  sales,
  engOrLegal,
  engEuOrBoard,
  board,
  nobody,
] as const;

/** Who may read a question's passages: some readers, never all. */
const passageGrants: readonly [Access, ...Access[]] = [
  sales,
  engOrLegal,
  engEuOrBoard,
];

/** Who may read a distractor: a group nobody asks as, or nobody. */
const hiddenGrants: readonly [Access, ...Access[]] = [board, nobody];

/** What the revoked distractor's readers are, before it is revoked. */
const granted: Access = {
  kind: "readers",
  groups: [group.sales, group.eng, group.engEu, group.board],
};

/** Who reads it once revoked: only those of its groups still allowed. */
const revoked = board;

/** The readers: one in a hundred teams besides, one with no person. */
const readers: Record<string, Reader> = {
  alice: {
    person: "person-alice",
    groups: [
      group.everyone,
      group.sales,
      ...Array.from({ length: 100 }, (_, index) => `team-${index}`),
    ],
  },
  bob: { person: "person-bob", groups: [group.everyone, group.eng] },
  carol: {
    person: "person-carol",
    groups: [group.everyone, group.engEu, group.legal],
  },
  company: { person: null, groups: [group.everyone] },
};

const mayRead = (reader: Reader, access: Access): boolean => {
  if (access.kind === "audience") {
    return reader.groups.includes(access.group);
  }
  if (access.kind === "readers") {
    return access.groups.some((each) => reader.groups.includes(each));
  }
  return access.kind === "owner" && access.person === reader.person;
};

// Words: syllables that end in a consonant no stemmer of the five takes
// off, so every made-up word stays its own.
const syllables = [
  "bak",
  "kip",
  "vox",
  "zuk",
  "pax",
  "tok",
  "gip",
  "mox",
  "duk",
  "fap",
  "bip",
  "kox",
  "zap",
  "tuk",
  "gox",
  "vip",
];
const syllable = (index: number): string =>
  syllables[index % syllables.length] ?? "";
/** A word of two syllables, the `index`th of 256. */
const wordOf = (index: number): string =>
  `${syllable(Math.floor(index / syllables.length))}${syllable(index)}`;
const topicWord = (topic: number): string => `lun${wordOf(topic % topics)}`;
const keyword = (question: number): string => `qor${wordOf(question)}`;

/**
 * A seeded generator for `seed`, its bits mixed first (murmur3's
 * finalizer): seeds one apart would otherwise start streams one step of
 * the generator apart in every draw.
 */
const randomOf = (seed: number): (() => number) => {
  // oxlint-disable-next-line no-bitwise -- murmur3's finalizer
  let mixed = Math.imul(seed ^ (seed >>> 16), 0x4_5d_9f_3b);
  // oxlint-disable-next-line no-bitwise -- murmur3's finalizer
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x4_5d_9f_3b);
  // oxlint-disable-next-line no-bitwise -- murmur3's finalizer
  return seededRandom((mixed ^ (mixed >>> 16)) >>> 0);
};

/**
 * A paragraph about `topic`: its word and eleven common ones, said until
 * the paragraph is too long to join another in one chunk (chunks.ts
 * `chunkTarget`), with `extra` words in it.
 */
const paragraph = (topic: number, seed: number, extra = ""): string => {
  const random = randomOf(seed);
  const sentence = [
    topicWord(topic),
    ...Array.from({ length: 11 }, () => wordOf(Math.floor(random() * 256))),
  ].join(" ");
  let text = extra === "" ? "" : `${extra}. `;
  while (text.length < 640) {
    text += `${sentence}. `;
  }
  return text.trim();
};

const unit = (vector: number[]): number[] => {
  const length = Math.hypot(...vector);
  return vector.map((value) => value / length);
};

/** A direction made from `seed`. */
const noise = (seed: number): number[] => {
  const random = randomOf(seed);
  return unit(Array.from({ length: dimensions }, () => random() * 2 - 1));
};

/** `a` plus `b` times `weight`, as a direction. */
const toward = (a: number[], b: number[], weight: number): number[] =>
  unit(a.map((value, index) => value + (b[index] ?? 0) * weight));

const topicDirections = Array.from({ length: topics }, (_, topic) =>
  noise(1_000_000_000 + topic)
);
const topicDirection = (topic: number): number[] =>
  topicDirections[topic % topics] ?? [];

// A filler's vector is some 0.8 from its topic's, a question's 0.64 from
// its topic's fillers, its meaning passage 0.99 from it: the scan has to
// tell the one from every filler of the topic.
const fillerVector = (chunk: number): number[] =>
  toward(topicDirection(chunk), noise(chunk), 0.75);
const questionTopic = (question: number): number => (question * 5) % topics;
const questionVector = (question: number): number[] =>
  toward(topicDirection(questionTopic(question)), noise(-1 - question), 0.75);
const questionText = (question: number): string =>
  `What is the ${topicWord(questionTopic(question))} ${keyword(question)}?`;

/**
 * A source as the test wrote it: who may read it now, its current
 * version, how many chunks it has and each one's text. Fillers keep their
 * text as a function, not a string: a million strings would not fit.
 */
interface Written {
  access: Access;
  version: number;
  chunks: number;
  textAt: (position: number) => string;
}

/**
 * What an attempt wrote: every source, as it is now, and the fillers, the
 * first chunk of each source and how many in all.
 */
interface Records {
  written: Map<string, Written>;
  fillers: { firsts: number[]; chunks: number };
}

const emptyRecords = (): Records => ({
  written: new Map(),
  fillers: { firsts: [], chunks: 0 },
});

let attemptRecords = emptyRecords();

/** This attempt's records, for this attempt only. */
const records = (): Records => {
  stopIfEnded();
  return attemptRecords;
};

/** `source` as written: throws for one the test never wrote. */
const currentOf = (source: string): Written => {
  const known = records().written.get(source);
  if (known === undefined) {
    throw new Error(`No such source: ${source}`);
  }
  return known;
};

/**
 * Keeps what a write of `source` made, which must be its next version: a
 * write that made none would leave the checks on an old one.
 */
const record = (source: string, now: Written): void => {
  const { written } = records();
  const next = (written.get(source)?.version ?? 0) + 1;
  if (now.version !== next) {
    throw new Error(`${source} is at version ${now.version}, not ${next}`);
  }
  written.set(source, now);
};

/** Puts `vectors` of a version's chunks, from position 0. */
const putVectors = async (
  ref: { source: string; version: number },
  vectors: number[][]
): Promise<void> => {
  for (let start = 0; start < vectors.length; start += vectorsPerPutMax) {
    // oxlint-disable-next-line no-await-in-loop -- one put at a time
    await store().putVectors({
      model: {
        name: modelName,
        centre: Array.from({ length: dimensions }, () => 0),
      },
      vectors: vectors
        .slice(start, start + vectorsPerPutMax)
        .map((vector, offset) => ({
          chunk: { ...ref, position: start + offset },
          vector,
        })),
    });
  }
};

/** Adds a version of `source` of a paragraph per vector, and the vectors. */
const addSource = async (
  source: string,
  access: Access,
  textAt: (position: number) => string,
  vectors: number[][]
): Promise<void> => {
  const { version } = await store().addSource({
    source,
    change: crypto.randomUUID(),
    text: vectors.map((_, position) => textAt(position)).join("\n\n"),
    access,
  });
  record(source, { access, version, chunks: vectors.length, textAt });
  await putVectors({ source, version }, vectors);
};

/** Gives `source` other readers, and its new version its vectors again. */
const changeReaders = async (
  source: string,
  access: Access,
  vectors: number[][],
  narrowOnly?: true
): Promise<void> => {
  const changed = await store().changeReaders({
    source,
    change: crypto.randomUUID(),
    access,
    ...(narrowOnly === undefined ? {} : { narrowOnly }),
  });
  if (changed === null) {
    throw new Error(`${source} is gone`);
  }
  record(source, { ...currentOf(source), access, version: changed.version });
  await putVectors({ source, version: changed.version }, vectors);
};

/** `paragraphs`, by position. */
const textsOf =
  (paragraphs: string[]) =>
  (position: number): string =>
    paragraphs[position] ?? "";

const fillerGrant = (source: number): Access => nth(fillerGrants, source);

const wordsSource = (question: number) => `scale:words-${question}`;
const meaningSource = (question: number) => `scale:meaning-${question}`;
const hiddenSource = (question: number) => `scale:hidden-${question}`;
const revokedSource = (question: number) => `scale:revoked-${question}`;
const fillerSource = (source: number) => `scale:filler-${source}`;

const wordsGrant = (question: number): Access => nth(passageGrants, question);
const meaningGrant = (question: number): Access =>
  nth(passageGrants, question + 1);

/** A distractor: the question's words in one chunk, its vector in the next. */
const distractor = (question: number) => ({
  paragraphs: [
    paragraph(questionTopic(question), -2 - question, keyword(question)),
    paragraph(questionTopic(question) + 1, -3 - question),
  ],
  vectors: [noise(-4 - question), questionVector(question)],
});

/** Adds the distractors no reader may ever read, and the one to revoke. */
const plantDistractors = async (): Promise<void> => {
  for (let question = 0; question < questions; question += 1) {
    const { paragraphs, vectors } = distractor(question);
    // oxlint-disable-next-line no-await-in-loop -- one add at a time
    await addSource(
      hiddenSource(question),
      nth(hiddenGrants, question),
      textsOf(paragraphs),
      vectors
    );
    // oxlint-disable-next-line no-await-in-loop -- one add at a time
    await addSource(
      revokedSource(question),
      revoked,
      textsOf(paragraphs),
      vectors
    );
  }
};

/**
 * A new version of each question's two passages, the `revision`th: other
 * words around the same, so the store keeps the last as history.
 */
const revisePassages = async (revision: number): Promise<void> => {
  for (let question = 0; question < questions; question += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one add at a time
    await addSource(
      wordsSource(question),
      wordsGrant(question),
      textsOf([
        paragraph(
          questionTopic(question),
          revision * questions + question,
          keyword(question)
        ),
      ]),
      [noise(-5 - question)]
    );
    // oxlint-disable-next-line no-await-in-loop -- one add at a time
    await addSource(
      meaningSource(question),
      meaningGrant(question),
      textsOf([
        paragraph(
          questionTopic(question) + 1,
          -6 - revision * questions - question
        ),
      ]),
      [toward(questionVector(question), noise(-7 - question), 0.15)]
    );
  }
};

/** Adds filler sources from the next chunk on, until they hold `chunks`. */
const growFillers = async (chunks: number): Promise<void> => {
  const { fillers } = records();
  while (fillers.chunks < chunks) {
    const source = fillers.firsts.length;
    const first = fillers.chunks;
    const count = Math.min(perSource, chunks - first);
    // oxlint-disable-next-line no-await-in-loop -- one source at a time
    await addSource(
      fillerSource(source),
      fillerGrant(source),
      (position) => paragraph(first + position, first + position),
      Array.from({ length: count }, (_, offset) => fillerVector(first + offset))
    );
    fillers.firsts.push(first);
    fillers.chunks += count;
  }
};

/** Who asks, as each wrong names them, and as whom. */
interface Who {
  name: string;
  reader: Reader;
}

/** A request of a question by a reader. */
interface Asked extends Who {
  question: number;
}

const everyRequest: Asked[] = Array.from({ length: questions }, (_, question) =>
  Object.entries(readers).map(([name, reader]) => ({ question, name, reader }))
).flat();

/** A chunk as an answer cites it: a pack's item has its text. */
type Cited = ChunkRef & { found?: FoundBy; text?: string; whole?: boolean };

/** A source an answer must cite if the reader may read it. */
interface Expected {
  source: string;
  position?: number;
  found?: FoundBy;
}

/** Whether `text` is the chunk's at `position` of `source`, or part of it. */
const textMatches = (
  { textAt }: Written,
  { position, text, whole }: Cited
): boolean =>
  text === undefined ||
  (whole === true
    ? text === textAt(position)
    : textAt(position).includes(text));

/** What is wrong with what `who` was answered: each cited chunk, checked. */
const wrongOf = (
  { name, reader }: Who,
  cited: readonly Cited[],
  expected: readonly Expected[]
): string[] => {
  const wrong: string[] = [];
  for (const chunk of cited) {
    const current = currentOf(chunk.source);
    const at = `${chunk.source} version ${chunk.version} at ${chunk.position}`;
    if (!mayRead(reader, current.access)) {
      wrong.push(`${name} was shown ${at}, which they may not read`);
    } else if (chunk.version !== current.version) {
      wrong.push(`${name} was shown ${at}, not its current ${current.version}`);
    } else if (chunk.position >= current.chunks) {
      wrong.push(`${name} was shown ${at}, past its ${current.chunks} chunks`);
    } else if (!textMatches(current, chunk)) {
      wrong.push(`${name} was shown ${at} with other text than its own`);
    }
  }
  for (const { source, position, found } of expected) {
    const hit = cited.find(
      (each) =>
        each.source === source &&
        (position === undefined || each.position === position)
    );
    if (mayRead(reader, currentOf(source).access) && hit === undefined) {
      wrong.push(`${name} wasn't shown ${source} at ${position ?? "any"}`);
    } else if (
      hit !== undefined &&
      found !== undefined &&
      hit.found !== found
    ) {
      wrong.push(`${name} was shown ${source} by ${hit.found}, not ${found}`);
    }
  }
  return wrong;
};

/** A vector search as `who` by `vector`: what is wrong with what it found. */
const searched = async (
  who: Who,
  vector: number[],
  expected: readonly Expected[]
): Promise<string[]> => {
  const { chunks } = await store().searchVectors({
    model: modelName,
    vector,
    reader: who.reader,
    limit: searchLimit,
  });
  const distinct = new Set(
    chunks.map(({ source, version, position }) =>
      JSON.stringify([source, version, position])
    )
  ).size;
  return [
    ...(distinct === searchLimit
      ? []
      : [`${who.name} was shown ${distinct} distinct chunks`]),
    ...wrongOf(who, chunks, expected),
  ];
};

/** `asked` as wrongs name it. */
const whoOf = ({ question, name, reader }: Asked): Who => ({
  name: `${name} (question ${question})`,
  reader,
});

/** The two ways asked: each a request, and what is wrong with its answer. */
const modes = {
  vectors: async (asked: Asked): Promise<string[]> =>
    await searched(whoOf(asked), questionVector(asked.question), [
      { source: meaningSource(asked.question) },
      { source: revokedSource(asked.question), position: 1 },
    ]),
  recall: async (asked: Asked): Promise<string[]> => {
    const { items } = await recallFrom(store(), {
      question: questionText(asked.question),
      reader: asked.reader,
      budget,
      meaning: { model, vector: questionVector(asked.question), floor },
    });
    return wrongOf(whoOf(asked), items, [
      { source: wordsSource(asked.question), position: 0, found: "words" },
      { source: meaningSource(asked.question), position: 0, found: "meaning" },
      { source: revokedSource(asked.question), position: 0, found: "words" },
      { source: revokedSource(asked.question), position: 1, found: "meaning" },
    ]);
  },
};

/** Every reader asks `question` both ways, warm: what is wrong. */
const askedEveryWay = async (question: number): Promise<string[]> => {
  const wrong: string[] = [];
  for (const [name, reader] of Object.entries(readers)) {
    for (const ask of Object.values(modes)) {
      // oxlint-disable-next-line no-await-in-loop -- one request at a time
      wrong.push(...(await ask({ question, name, reader })));
    }
  }
  return wrong;
};

/**
 * Grants each revocable distractor and revokes it again, every reader
 * asking both ways after each change, on the warm store.
 */
const grantAndRevoke = async (): Promise<string[]> => {
  const wrong: string[] = [];
  for (let question = 0; question < questions; question += 1) {
    const source = revokedSource(question);
    const { vectors } = distractor(question);
    // oxlint-disable-next-line no-await-in-loop -- one change at a time
    await changeReaders(source, granted, vectors);
    // oxlint-disable-next-line no-await-in-loop -- one change at a time
    wrong.push(...(await askedEveryWay(question)));
    // oxlint-disable-next-line no-await-in-loop -- one change at a time
    await changeReaders(source, revoked, vectors, true);
    // oxlint-disable-next-line no-await-in-loop -- one change at a time
    wrong.push(...(await askedEveryWay(question)));
  }
  return wrong;
};

/**
 * Each reader searches by the vector of the first filler of each grant
 * they may read: the first code of that grant's set, so in its oldest
 * block once its set holds a block. Its own vector is the nearest by far
 * (fillers are some 0.64 from each other), so it is found unless the scan
 * skips the block.
 */
const probedOldest = async (): Promise<string[]> => {
  const wrong: string[] = [];
  for (const [name, reader] of Object.entries(readers)) {
    for (const [source, first] of records()
      .fillers.firsts.slice(0, fillerGrants.length)
      .entries()) {
      if (mayRead(reader, fillerGrant(source))) {
        // oxlint-disable-next-line no-await-in-loop -- one search at a time
        const found = await searched(
          { name: `${name} (oldest of ${fillerSource(source)})`, reader },
          fillerVector(first),
          [{ source: fillerSource(source), position: 0 }]
        );
        wrong.push(...found);
      }
    }
  }
  return wrong;
};

/**
 * What the store holds: its current chunks (as `workOverview` counts
 * them), their vector codes, those of them packed into blocks, and its
 * database's size.
 */
const storedOf = async () =>
  await runInDurableObject(store(), (_instance, state) => ({
    ...state.storage.sql
      .exec<{ chunks: number; codes: number; packed: number }>(
        `SELECT
          (SELECT count(*) FROM current_versions
            JOIN chunks ON chunks.version_row = current_versions.version_row)
            AS chunks,
          (SELECT count(*) FROM vector_codes) AS codes,
          (SELECT count(*) FROM vector_codes WHERE block IS NOT NULL) AS packed`
      )
      .one(),
    bytes: state.storage.sql.databaseSize,
  }));

/** What one way measured, and the wrongs and failures it met. */
interface Measured {
  ms: { cold: number[]; warm: number[]; concurrent: number[] };
  wrong: string[];
  failed: string[];
}

const timed = async (
  ask: (asked: Asked) => Promise<string[]>,
  asked: Asked,
  into: number[],
  measured: Measured
): Promise<void> => {
  // Out before the catch below, which would count it as the store's.
  stopIfEnded();
  const started = performance.now();
  try {
    measured.wrong.push(...(await ask(asked)));
    into.push(performance.now() - started);
  } catch (error) {
    measured.failed.push(
      error instanceof Error ? error.message : String(error)
    );
  }
};

/**
 * Cold, one request after each kill; then warm, every request one at a
 * time; then `concurrency` at a time, each timed from when its batch was
 * sent, so queueing in the store counts.
 */
const measure = async (
  ask: (asked: Asked) => Promise<string[]>
): Promise<Measured> => {
  const measured: Measured = {
    ms: { cold: [], warm: [], concurrent: [] },
    wrong: [],
    failed: [],
  };
  for (let sample = 0; sample < coldSamples; sample += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a kill before each
    await killStore();
    const asked = everyRequest[(sample * 5) % everyRequest.length];
    if (asked !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- one cold request at a time
      await timed(ask, asked, measured.ms.cold, measured);
    }
  }
  for (const asked of everyRequest) {
    // oxlint-disable-next-line no-await-in-loop -- one request at a time
    await timed(ask, asked, measured.ms.warm, measured);
  }
  for (let round = 0; round < concurrentRounds; round += 1) {
    for (let start = 0; start < everyRequest.length; start += concurrency) {
      // oxlint-disable-next-line no-await-in-loop -- one batch at a time
      await Promise.all(
        everyRequest.slice(start, start + concurrency).map(async (asked) => {
          await timed(ask, asked, measured.ms.concurrent, measured);
        })
      );
    }
  }
  return measured;
};

/** The nearest-rank p50 and p95 of `ms`, and how many. */
const latencyOf = (ms: number[]) => ({
  n: ms.length,
  p50: percentile(ms, 50),
  p95: percentile(ms, 95),
});

const summaryOf = ({ ms, wrong, failed }: Measured) => ({
  cold: latencyOf(ms.cold),
  warm: latencyOf(ms.warm),
  concurrent: latencyOf(ms.concurrent),
  /** Wall time, not CPU time: see `requestLimitMs`. */
  over30sWall: Object.values(ms)
    .flat()
    .filter((each) => each > requestLimitMs).length,
  wrong: wrong.length,
  failed: failed.length,
});

/** How many current chunks each reader may read, of those written. */
const readableOf = () =>
  Object.fromEntries(
    Object.entries(readers).map(([name, reader]) => [
      name,
      [...records().written.values()]
        .filter(({ access }) => mayRead(reader, access))
        .reduce((sum, { chunks }) => sum + chunks, 0),
    ])
  );

describe("the Brain's recall at scale", () => {
  it("cites what each reader may read and nothing else, at each size", async () => {
    // A retry's too: what the attempt before it wrote is gone.
    await resetStorage();
    attemptRecords = emptyRecords();
    await plantDistractors();
    const plantedChunks = questions * plantedPerQuestion;
    for (const [revision, size] of sizes.entries()) {
      const started = performance.now();
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      await growFillers(size - plantedChunks);
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      await revisePassages(revision);
      const fillMs = performance.now() - started;
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      const revocation = await grantAndRevoke();
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      const oldest = await probedOldest();
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      const stored = await storedOf();
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      const vectors = await measure(modes.vectors);
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      const recall = await measure(modes.recall);
      console.info(
        `BRAIN_SCALE ${JSON.stringify({
          chunks: stored.chunks,
          codes: stored.codes,
          packedCodes: stored.packed,
          fillers: records().fillers.chunks,
          planted: plantedChunks,
          versionsPerPassage: currentOf(wordsSource(0)).version,
          readable: readableOf(),
          embeddings: "synthetic",
          dimensions,
          floor,
          host: "local workerd",
          concurrency,
          databaseBytes: stored.bytes,
          fillMs,
          revocationWrong: revocation.length,
          oldestWrong: oldest.length,
          vectors: summaryOf(vectors),
          recall: summaryOf(recall),
        })}`
      );
      expect({
        chunks: stored.chunks,
        codes: stored.codes,
        revocation,
        oldest,
        vectors: [...vectors.wrong, ...vectors.failed],
        recall: [...recall.wrong, ...recall.failed],
      }).toStrictEqual({
        chunks: size,
        codes: size,
        revocation: [],
        oldest: [],
        vectors: [],
        recall: [],
      });
    }
  });
});
