import {
  vectorModelNameOf,
  vectorsPerPutMax,
} from "@grasp-os/brain-next/contract";
import type {
  Access,
  ChunkRef,
  FoundBy,
  Reader,
} from "@grasp-os/brain-next/contract";
import { shippedModel } from "@grasp-os/embed/model-files";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { searchBrainBudget } from "../src/brain-search.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { percentile, seededRandom } from "./brain-scoring.ts";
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
//   nobody).
// - Per question, a passage only words find (the question's own keyword
//   and topic word, its vector elsewhere) and one only meaning finds (other
//   words, its vector next to the question's), each readable by some
//   readers and not others. Each size adds a new version of both, so their
//   history grows with the ladder and only the newest may be cited.
// - Per question, distractors no reader may read that would rank first if
//   they leaked: the keyword and the question's own vector, for a group
//   nobody is in, or for nobody; and one granted to three readers' groups,
//   checked found, then revoked, at each size.
//
// Every answer is checked: each passage it cites the reader may read, of
// the source's current version, and it cites what the reader may read of
// the question's two passages, each found the way it was made to be found.
// The test asserts that only, never a time. Each size prints one
// `BRAIN_SCALE` JSON line with what it measured: latency in workerd's
// clock, which moves in whole milliseconds and only on I/O, per request,
// cold (the store killed before it, as a restart or eviction leaves it),
// warm one at a time, and warm `concurrency` at once from every reader
// (each timed from when its batch was sent, so it waits on the others:
// one store answers one request at a time), of the vector scan alone
// (`searchVectors`) and of the whole recall (words, exact parts, entities,
// memories and meaning, packed: `recall`), whose meaning way runs the same
// scan. The vectors are synthetic, of the shipped model's width, and the
// question's is given: the time the host takes to embed it with the
// shipped model (core's `questionVectorMs`) is not in these numbers.

/** The ladder, in chunks the store holds: CI's, or a run's own. */
const { sizes } = z
  .object({ sizes: z.array(z.int().positive()).min(1) })
  .default({ sizes: [1000, 3000] })
  .parse(testBinding("BRAIN_SCALE"));

/** The width of the shipped model's vectors. */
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

/**
 * The default CPU limit of a request on Cloudflare: a request that takes
 * longer in workerd's clock is counted, as one a hosted store may not
 * finish (that clock is wall time, which only bounds CPU time).
 */
const requestLimitMs = 30_000;

/** The pack's budget, as the model's own search asks. */
const budget = searchBrainBudget;

/** The least cosine recall finds by meaning, as for the shipped model. */
const floor = shippedModel.meaningFloor;

const model = { name: "scale", build: "1" };
const modelName = vectorModelNameOf(model);

const store = () => inJurisdiction(env, env.BRAIN_STORE).getByName("brain");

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
const alice: Reader = {
  person: "person-alice",
  groups: [
    group.everyone,
    group.sales,
    ...Array.from({ length: 100 }, (_, index) => `team-${index}`),
  ],
};
const readers: Record<string, Reader> = {
  alice,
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

/** Adds a source of `paragraphs` and their vectors: its version. */
const addSource = async (
  source: string,
  access: Access,
  paragraphs: string[],
  vectors: number[][]
): Promise<number> => {
  const { version } = await store().addSource({
    source,
    change: crypto.randomUUID(),
    text: paragraphs.join("\n\n"),
    access,
  });
  await putVectors({ source, version }, vectors);
  return version;
};

/** Gives `source` other readers, and its new version its vectors again. */
const changeReaders = async (
  source: string,
  access: Access,
  vectors: number[][],
  narrowOnly?: true
): Promise<number> => {
  const changed = await store().changeReaders({
    source,
    change: crypto.randomUUID(),
    access,
    ...(narrowOnly === undefined ? {} : { narrowOnly }),
  });
  if (changed === null) {
    throw new Error(`${source} is gone`);
  }
  await putVectors({ source, version: changed.version }, vectors);
  return changed.version;
};

const fillerGrant = (source: number): Access => nth(fillerGrants, source);

/** A planted source: who may read it now, its current version, its chunks. */
interface Planted {
  access: Access;
  version: number;
  chunks: number;
}

const planted = new Map<string, Planted>();

const wordsSource = (question: number) => `scale:words-${question}`;
const meaningSource = (question: number) => `scale:meaning-${question}`;
const hiddenSource = (question: number) => `scale:hidden-${question}`;
const revokedSource = (question: number) => `scale:revoked-${question}`;
const fillerSource = (source: number) => `scale:filler-${source}`;
const fillerPattern = /^scale:filler-(?<source>\d+)$/u;

/** Who may read `source` now, and its current version. */
const currentOf = (source: string): Omit<Planted, "chunks"> => {
  const filler = fillerPattern.exec(source)?.groups?.source;
  if (filler !== undefined) {
    return { access: fillerGrant(Number(filler)), version: 1 };
  }
  const known = planted.get(source);
  if (known === undefined) {
    throw new Error(`No such source: ${source}`);
  }
  return known;
};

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
    const access = nth(hiddenGrants, question);
    // oxlint-disable-next-line no-await-in-loop -- one add at a time
    const hidden = await addSource(
      hiddenSource(question),
      access,
      paragraphs,
      vectors
    );
    planted.set(hiddenSource(question), { access, version: hidden, chunks: 2 });
    // oxlint-disable-next-line no-await-in-loop -- one add at a time
    const version = await addSource(
      revokedSource(question),
      revoked,
      paragraphs,
      vectors
    );
    planted.set(revokedSource(question), {
      access: revoked,
      version,
      chunks: 2,
    });
  }
};

/**
 * A new version of each question's two passages, the `revision`th: other
 * words around the same, so the store keeps the last as history.
 */
const revisePassages = async (revision: number): Promise<void> => {
  for (let question = 0; question < questions; question += 1) {
    const words = wordsGrant(question);
    // oxlint-disable-next-line no-await-in-loop -- one add at a time
    const wordsVersion = await addSource(
      wordsSource(question),
      words,
      [
        paragraph(
          questionTopic(question),
          revision * questions + question,
          keyword(question)
        ),
      ],
      [noise(-5 - question)]
    );
    planted.set(wordsSource(question), {
      access: words,
      version: wordsVersion,
      chunks: 1,
    });
    const meaning = meaningGrant(question);
    // oxlint-disable-next-line no-await-in-loop -- one add at a time
    const meaningVersion = await addSource(
      meaningSource(question),
      meaning,
      [
        paragraph(
          questionTopic(question) + 1,
          -6 - revision * questions - question
        ),
      ],
      [toward(questionVector(question), noise(-7 - question), 0.15)]
    );
    planted.set(meaningSource(question), {
      access: meaning,
      version: meaningVersion,
      chunks: 1,
    });
  }
};

/** Adds filler sources from `from` until the fillers hold `chunks`. */
const growFillers = async (from: number, chunks: number): Promise<number> => {
  let source = from;
  for (; source * perSource < chunks; source += 1) {
    const first = source * perSource;
    const count = Math.min(perSource, chunks - first);
    const indexes = Array.from(
      { length: count },
      (_, offset) => first + offset
    );
    // oxlint-disable-next-line no-await-in-loop -- one source at a time
    await addSource(
      fillerSource(source),
      fillerGrant(source),
      indexes.map((chunk) => paragraph(chunk, chunk)),
      indexes.map((chunk) => fillerVector(chunk))
    );
  }
  return source;
};

/** A request of a question by a reader. */
interface Asked {
  question: number;
  name: string;
  reader: Reader;
}

const everyRequest: Asked[] = Array.from({ length: questions }, (_, question) =>
  Object.entries(readers).map(([name, reader]) => ({ question, name, reader }))
).flat();

const cites = <T extends ChunkRef>(
  cited: readonly T[],
  source: string
): T | undefined => cited.find((each) => each.source === source);

/** What is wrong with what `asked` was answered: each cited chunk, checked. */
const wrongOf = (
  { question, name, reader }: Asked,
  cited: readonly (ChunkRef & { found?: FoundBy })[],
  expected: { source: string; found?: FoundBy }[]
): string[] => {
  const wrong: string[] = [];
  for (const chunk of cited) {
    const { access, version } = currentOf(chunk.source);
    if (!mayRead(reader, access)) {
      wrong.push(`${name} was shown ${chunk.source}, which they may not read`);
    } else if (chunk.version !== version) {
      wrong.push(
        `${name} was shown ${chunk.source} version ${chunk.version}, not its current ${version}`
      );
    }
  }
  for (const { source, found } of expected) {
    const { access } = currentOf(source);
    const hit = cites(cited, source);
    if (mayRead(reader, access) && hit === undefined) {
      wrong.push(`${name} wasn't shown ${source} for question ${question}`);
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

/** The two ways asked: each a request, and what is wrong with its answer. */
const modes = {
  vectors: async (asked: Asked): Promise<string[]> => {
    const { chunks } = await store().searchVectors({
      model: modelName,
      vector: questionVector(asked.question),
      reader: asked.reader,
      limit: 10,
    });
    return wrongOf(asked, chunks, [{ source: meaningSource(asked.question) }]);
  },
  recall: async (asked: Asked): Promise<string[]> => {
    const { items } = await store().recall({
      question: questionText(asked.question),
      reader: asked.reader,
      budget,
      meaning: { model, vector: questionVector(asked.question), floor },
    });
    return wrongOf(asked, items, [
      { source: wordsSource(asked.question), found: "words" },
      { source: meaningSource(asked.question), found: "meaning" },
    ]);
  },
};

/** Kills the store, as a restart or an eviction would. */
const killStore = async (): Promise<void> => {
  try {
    await runInDurableObject(store(), (_instance, state) => {
      state.abort("Killed by the test");
    });
  } catch {
    // The kill ends the call it was made in.
  }
};

const databaseBytes = async (): Promise<number> =>
  await runInDurableObject(
    store(),
    (_instance, state) => state.storage.sql.databaseSize
  );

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
  overLimit: Object.values(ms)
    .flat()
    .filter((each) => each > requestLimitMs).length,
  wrong: wrong.length,
  failed: failed.length,
});

/** Grants the revocable distractors, checks they're found, revokes them. */
const grantAndRevoke = async (): Promise<string[]> => {
  const wrong: string[] = [];
  for (let question = 0; question < questions; question += 1) {
    const source = revokedSource(question);
    const { vectors } = distractor(question);
    // oxlint-disable-next-line no-await-in-loop -- one change at a time
    const version = await changeReaders(source, granted, vectors);
    planted.set(source, { access: granted, version, chunks: 2 });
    // oxlint-disable-next-line no-await-in-loop -- one recall at a time
    const { items } = await store().recall({
      question: questionText(question),
      reader: alice,
      budget,
      meaning: { model, vector: questionVector(question), floor },
    });
    if (cites(items, source) === undefined) {
      wrong.push(`alice wasn't shown ${source} while granted`);
    }
    // oxlint-disable-next-line no-await-in-loop -- one change at a time
    const narrowed = await changeReaders(source, revoked, vectors, true);
    planted.set(source, { access: revoked, version: narrowed, chunks: 2 });
  }
  return wrong;
};

/** How many current chunks each reader may read. */
const readableOf = (fillerChunks: number) =>
  Object.fromEntries(
    Object.entries(readers).map(([name, reader]) => {
      let readable = 0;
      for (let source = 0; source * perSource < fillerChunks; source += 1) {
        if (mayRead(reader, fillerGrant(source))) {
          readable += Math.min(perSource, fillerChunks - source * perSource);
        }
      }
      for (const { access, chunks } of planted.values()) {
        if (mayRead(reader, access)) {
          readable += chunks;
        }
      }
      return [name, readable];
    })
  );

describe("the Brain's recall at scale", () => {
  it("cites what each reader may read and nothing else, at each size", async () => {
    await plantDistractors();
    const plantedChunks = questions * plantedPerQuestion;
    let fillerSources = 0;
    for (const [revision, size] of sizes.entries()) {
      const fillerChunks = size - plantedChunks;
      const started = performance.now();
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      fillerSources = await growFillers(fillerSources, fillerChunks);
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      await revisePassages(revision);
      const fillMs = performance.now() - started;
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      const revocation = await grantAndRevoke();
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      const vectors = await measure(modes.vectors);
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      const recall = await measure(modes.recall);
      console.info(
        `BRAIN_SCALE ${JSON.stringify({
          chunks: size,
          planted: plantedChunks,
          versionsPerPassage: revision + 1,
          readable: readableOf(fillerChunks),
          embeddings: "synthetic",
          host: "local workerd",
          concurrency,
          // oxlint-disable-next-line no-await-in-loop -- one size at a time
          databaseBytes: await databaseBytes(),
          fillMs,
          revocationWrong: revocation.length,
          vectors: summaryOf(vectors),
          recall: summaryOf(recall),
        })}`
      );
      expect({
        revocation,
        vectors: [...vectors.wrong, ...vectors.failed],
        recall: [...recall.wrong, ...recall.failed],
      }).toStrictEqual({ revocation: [], vectors: [], recall: [] });
    }
  });
});
