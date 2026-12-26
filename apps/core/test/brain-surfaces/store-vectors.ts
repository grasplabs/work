import {
  questionMaxLength,
  readerGroupsMax,
  recallBudgetMax,
  vectorModelNameOf,
} from "@grasp-os/brain/contract";
import type {
  Access,
  ChunkRef,
  EmbedModel,
  Embedders,
  Reader,
  VectorModel,
} from "@grasp-os/brain/contract";
import { shippedModel } from "@grasp-os/embed/model-files";
import { runInDurableObject } from "cloudflare:test";

import {
  nearestIn,
  putVectorsIn,
  blockSize,
  rescoreCandidates,
} from "../../../../packages/brain/test/vectors-in.ts";
import { embedInProcess } from "../../../../packages/embed/test/test-models.ts";
import { recallFrom } from "../recall-from.ts";
import { seededRandom } from "../statistics.ts";
import {
  markedText,
  echoesHidden,
  askedOfMarkers,
  momentsOf,
} from "./asked.ts";
import type { PackAsk } from "./asked.ts";
import type { Probing, Answer } from "./probe.ts";
import { answer, stranger, unchecked, textOf, strangers } from "./probe.ts";
import { sharedStub, keyOf, missingSource, store } from "./store-access.ts";
import { quietModel, nextDay, noHandOvers, noEmbedders } from "./ticks.ts";

// Probes of the store's vectors, recall by meaning, scanning and packing
// them, and of `find` as core hands it on, packed (`packedProbes`).

/** Dimensions of the vectors the vector probes put: few, so they're cheap. */
const vectorDimensions = 64;

/**
 * What a probe draws its vectors from: seeded, and made anew by each probe,
 * so one asked again, in a retry or alone, draws the same ones.
 */
const vectorDraw = () => {
  const next = seededRandom(1);
  /** A vector of random numbers from -1 to 1. */
  const randomVector = (): number[] =>
    Array.from({ length: vectorDimensions }, () => next() * 2 - 1);
  /** A model of its own, with a centre of its own. */
  const probeModel = (): VectorModel => ({
    name: `probe-${crypto.randomUUID()}@1`,
    centre: randomVector().map((value) => value / 10),
  });
  return { randomVector, probeModel };
};

/** A chunk and the vector it is put with. */
interface Coded {
  chunk: ChunkRef;
  vector: number[];
}

/** Puts `coded` for `model` in the shared store. */
const putAll = async (
  model: VectorModel,
  coded: readonly Coded[]
): Promise<void> => {
  await putVectorsIn(sharedStub(), { model, vectors: [...coded] });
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

/** Most chunks a search of the queue's vectors finds, past recall's limit. */
const nearestMost = 50;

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
}: Pick<Probing, "markers" | "hiddenVersions"> & { reader: Reader }): Promise<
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
    const chunks = await nearestIn(sharedStub(), {
      model,
      vector: vectors[0] ?? [],
      reader,
      limit: nearestMost,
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
  const { randomVector, probeModel } = vectorDraw();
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
  return { question, probeModel, modelWith, reader };
};

/** `model` as the host's embedder names it: its name, and its build after the last `@`. */
const embedModelOf = ({ name }: VectorModel): EmbedModel => {
  const at = name.lastIndexOf("@");
  return { name: name.slice(0, at), build: name.slice(at + 1) };
};

const recallBy = async (request: Record<string, unknown>) =>
  await recallFrom(store(), unchecked(request));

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

/**
 * Recall by meaning (GRA-1769), with the codes of `vectorScene`: the
 * reader's own, and the hidden versions' at the question itself. Asked of
 * the markers, whole and in a few tokens, each pack must be exactly the
 * pack with nothing hidden stored: no hidden chunk returned, no order,
 * count, cut or word not found moved. Recall's meaning way is the vector
 * scan's (vectors.ts `closestOf`), whose hidden codes in a tail past the
 * candidates and in a packed block `scanProbes` holds to the same. And
 * what the vector way refuses, each with the markers in it.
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
                name: words.repeat(256),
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

/**
 * The vector scan itself, asked through a find by meaning alone. Hidden
 * codes at the question itself, in a tail only (the marked versions'
 * chunks, and more of someone else's than the store re-scores, so they
 * would crowd out the reader's own if the scan read them) and in a packed
 * block only (exactly a block's worth of someone else's): the reader must
 * find exactly what they find with nothing hidden stored. Then the
 * vectors the queue writes itself (`queuedVectors`).
 */
export const scanProbes = async ({
  reader: probed,
  markers,
  hiddenVersions,
}: Probing): Promise<Answer[]> => {
  const { question, probeModel, modelWith, reader } = await vectorScene(probed);
  const words = markedText(markers);
  const nothing = await modelWith();
  const tailFiller = await chunkedSource(
    strangers(),
    rescoreCandidates + 44,
    words
  );
  const inTail = await modelWith(
    placedAt(firstChunksOf(hiddenVersions), question),
    placedAt(tailFiller, question)
  );
  const blockFiller = await chunkedSource(strangers(), blockSize, words);
  const inBlock = await modelWith(placedAt(blockFiller, question));
  const nearestOf = async (model: VectorModel) => {
    const { meaning } = await store().find({
      question: "unheardofword",
      reader,
      budget: { tokens: recallBudgetMax },
      only: "passages",
      meaning: { model: embedModelOf(model), vector: question, floor: -1 },
    });
    return meaning;
  };
  const like = "nearest the question";
  const alone = await answer(
    "with nothing hidden stored",
    async () => await nearestOf(nothing),
    "nothing",
    like
  );
  const { got } = alone;
  if (!("value" in got && Array.isArray(got.value) && got.value.length === 3)) {
    throw new Error(`The scan didn't find the reader's own: ${textOf(got)}`);
  }
  return [
    alone,
    await answer(
      "with hidden codes in a tail only",
      async () => await nearestOf(inTail),
      "hidden",
      like
    ),
    await answer(
      "with hidden codes in a packed block only",
      async () => await nearestOf(inBlock),
      "hidden",
      like
    ),
    await answer(
      "a model with no codes",
      async () => await nearestOf(probeModel())
    ),
    await answer("the filler erased", async () => {
      await eraseFiller(tailFiller, blockFiller);
    }),
    ...(await queuedVectors({ reader, markers, hiddenVersions })),
  ];
};

/** How many removed codes wait in their blocks to be dropped. */
const codesToDrop = async (): Promise<number> =>
  await runInDurableObject(
    sharedStub(),
    (_instance, state) =>
      state.storage.sql
        .exec<{ removed: number }>(
          "SELECT count(*) AS removed FROM vector_removed"
        )
        .one().removed
  );

/**
 * A tick that drops removed codes: of a block of two marked sources, the
 * first replaced by a new version, which leaves over half of it removed.
 * It answers, logs and prompts no marker.
 */
export const repackProbes = async (
  markers: readonly string[]
): Promise<Answer[]> => {
  const words = markedText(markers);
  const access = strangers();
  const { randomVector, probeModel } = vectorDraw();
  const replaced = await chunkedSource(access, 600, words);
  const kept = await chunkedSource(access, blockSize - 600, words);
  await putAll(probeModel(), placedAt([...replaced, ...kept], randomVector()));
  await store().addSource({
    source: replaced[0]?.source ?? keyOf(missingSource()),
    change: crypto.randomUUID(),
    text: words,
    access,
  });
  if ((await codesToDrop()) === 0) {
    throw new Error("No code waits to be dropped");
  }
  const ticked = await answer("a tick that drops removed codes", async () => {
    await store().work({
      ask: quietModel,
      at: nextDay(),
      embedders: noEmbedders,
      handOvers: noHandOvers,
      contextTokens: null,
    });
  });
  if ((await codesToDrop()) > 0) {
    throw new Error("The tick dropped no removed code");
  }
  await eraseFiller(replaced, kept);
  return [ticked];
};

/**
 * What `find` answers as core hands it on: packed by the client, which is
 * what a chat, a run or a search shows. Each call is named apart from
 * `find`'s own.
 */
export const packedProbes = async (probing: Probing): Promise<Answer[]> => {
  const { reader, markers } = probing;
  const recall = async (asking: PackAsk, as: Reader = reader) =>
    await recallFrom(store(), { ...asking, reader: as });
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
      await recallFrom(store(), {
        ...asking,
        reader,
        withoutMeaning: "timed_out",
      })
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
        await recallFrom(store(), {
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
      async () => await recall({ question: probing.sharedWord, budget: whole })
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
        await recallFrom(
          store(),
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
};
