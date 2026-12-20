// Recall by meaning (src/recall.ts, GRA-1769): the question's vector, as
// the host gives it, searched beside words and exact parts and fused with
// them by rank. Each test in the shared store, from empty storage, with
// vectors put for its chunks as the queue puts them, chosen so which is
// nearest is known.
import type {
  Access,
  AskModel,
  EmbedModel,
  HandOvers,
  Pack,
  Reader,
  RecallRequest,
} from "@grasp-os/brain/contract";
import { shippedModel } from "@grasp-os/embed/model-files";
import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  exactCandidatesMax,
  packItemTokens,
  personalBrainOf,
  recallBudgetMax,
  recallLimit,
  vectorModelNameOf,
} from "../src/contract.ts";
import { blockSize, compactTails, repackDue } from "../src/vectors.ts";
import { repackPerTick } from "../src/work.ts";
import { countRowsRead } from "./rows-read.ts";

/** The floor of the model core ships, which its recalls by meaning carry. */
const floor = shippedModel.meaningFloor;

/** The host's model calls: none are made here. */
const quietAsk: AskModel = async () => {
  await Promise.resolve();
  return { kind: "answer", text: "", model: "test/model" };
};

/** The host's embedders, while no model runs. */
/** No hand-overs: these tests hand nothing over. */
const noHandOvers: HandOvers = {
  handOver: async (sources) => {
    await Promise.resolve();
    return sources.map(() => ({ kind: "nothing" as const }));
  },
};

const noEmbedders = {
  model: null,
  embed: async () => {
    await Promise.resolve();
    return { kind: "unavailable" as const };
  },
};

/** This test's store: one of its own. */
const store = () => env.BRAIN_STORE.getByName("brain");

/** The host's model, as its embedder names it. */
const model: EmbedModel = { name: "meaning-test", build: "1" };

/** Dimensions of the vectors here: few, each test's directions its own. */
const dimensions = 8;

/** A vector pointing along `axis`, a little along every other. */
const along = (axis: number): number[] =>
  Array.from({ length: dimensions }, (_, at) => (at === axis ? 1 : 0.05));

const reader: Reader & { person: string } = {
  person: "reader",
  groups: ["team:reader"],
};
/** A group only the reader is in: the shared store keeps nothing one person's alone. */
const own: Access = { kind: "audience", group: "team:reader" };
const whole = { tokens: recallBudgetMax };

/** Adds `text` to a source of its own as `access` says: its key and version. */
const added = async (
  text: string,
  access: Access = own,
  source = `meaning:${crypto.randomUUID()}`
): Promise<{ source: string; version: number }> =>
  await store().addSource({
    source,
    change: crypto.randomUUID(),
    text,
    access,
  });

/** Puts `vector` for a chunk of `version`, as the queue would. */
const putFor = async (
  { source, version }: { source: string; version: number },
  vector: number[],
  position = 0
): Promise<void> => {
  await store().putVectors({
    model: {
      name: vectorModelNameOf(model),
      centre: Array.from({ length: dimensions }, () => 0),
    },
    vectors: [{ chunk: { source, version, position }, vector }],
  });
};

/** Recalls `question` as the reader, whole, by meaning with `vector` when given. */
const recall = async (
  question: string,
  vector?: number[],
  more: Partial<RecallRequest> = {}
): Promise<Pack> =>
  await store().recall({
    question,
    reader,
    budget: whole,
    ...(vector === undefined ? {} : { meaning: { model, vector, floor } }),
    ...more,
  });

/** What a pack cites, each item as its source, version and how it was found. */
const cited = ({ items }: Pack) =>
  items.map(({ source, version, found }) => ({ source, version, found }));

const vectorLayout = async () =>
  await runInDurableObject(store(), (_instance, state) =>
    state.storage.sql
      .exec(`SELECT count(DISTINCT block) AS blocks, count(*) - count(block) AS tail
        FROM vector_codes`)
      .one()
  );

const tickRequest = (active: EmbedModel | null = model) => ({
  at: new Date(),
  ask: quietAsk,
  embedders: { ...noEmbedders, model: active },
  handOvers: noHandOvers,
  contextTokens: null,
});

const tick = async (active: EmbedModel | null = model) => {
  await store().work(tickRequest(active));
};

const addFile = async (index: number, count: number, access: Access = own) => {
  const text = Array.from({ length: count }, (_, position) =>
    `Invoice ${position} with the supplier and payment conditions. `
      .repeat(16)
      .trimEnd()
  ).join("\n\n");
  const { source, version } = await added(text, access, `doc:${index}`);
  await store().putVectors({
    model: { name: vectorModelNameOf(model), centre: [0.2, 0.1, -0.3] },
    vectors: Array.from({ length: count }, (_, position) => ({
      chunk: { source, version, position },
      vector: [index - 25, position - 10, 1],
    })),
  });
  return source;
};

const searchRequest = (groups: string[]) => ({
  model: vectorModelNameOf(model),
  reader: { ...reader, groups },
  vector: [3, -2, 1],
  limit: 50,
});

const search = async (groups = reader.groups) =>
  await store().searchVectors(searchRequest(groups));

const blockSizes = async () =>
  await runInDurableObject(store(), (_instance, state) =>
    state.storage.sql
      .exec<{ size: number }>(
        "SELECT length(chunks) / 8 AS size FROM vector_blocks ORDER BY size DESC"
      )
      .toArray()
      .map(({ size }) => size)
  );

describe("recall by meaning", () => {
  // Each test from empty storage: the shared store and the bucket.
  beforeEach(async () => {
    await reset();
  });

  it("packs file-specific reader sets without changing the nearest passages or their scores", async () => {
    const groups = Array.from({ length: 50 }, (_, index) => `file:${index}`);
    for (const [index, group] of groups.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- put each file's codes with its own readers
      await addFile(index, 20, { kind: "audience", group });
    }
    // Finish the first bucket sweep before scheduling the read. No active
    // model yet, so all reader groups still wait for the measured tick.
    await tick(null);
    const initial = await vectorLayout();
    const before = await search(groups);
    const single = await search(groups.slice(0, 1));
    expect([before.chunks.length, single.chunks.length]).toStrictEqual([
      50, 20,
    ]);
    const during = await runInDurableObject(
      store(),
      async (instance, { storage }) => {
        const ticking = instance.work(tickRequest());
        await scheduler.wait(0);
        const { packed } = storage.sql
          .exec<{ packed: number }>(
            "SELECT count(*) AS packed FROM vector_blocks"
          )
          .one();
        const found = await instance.searchVectors(searchRequest(groups));
        await ticking;
        return { packed, found };
      }
    );
    expect(during.packed).toBeGreaterThan(0);
    expect(during.packed).toBeLessThan(repackPerTick);
    const first = await vectorLayout();
    for (
      let done = repackPerTick;
      done < groups.length;
      done += repackPerTick
    ) {
      // oxlint-disable-next-line no-await-in-loop -- each tick compacts a bounded number of groups
      await tick();
    }
    expect({ initial, first, final: await vectorLayout() }).toStrictEqual({
      initial: { blocks: 0, tail: 1000 },
      first: { blocks: repackPerTick, tail: 1000 - 20 * repackPerTick },
      final: { blocks: 50, tail: 0 },
    });
    expect([
      during.found,
      await search(groups),
      await search(groups.slice(0, 1)),
    ]).toStrictEqual([before, before, single]);
  });

  it("waits for a known build before packing and uses the last known build during an outage", async () => {
    await addFile(0, 20);
    await tick(null);
    await expect(blockSizes()).resolves.toStrictEqual([]);
    await tick();
    await expect(blockSizes()).resolves.toStrictEqual([20]);
    await addFile(1, 20);
    await tick(null);
    await expect(blockSizes()).resolves.toStrictEqual([40]);
  });

  it("fills a partial block across ticks before starting the next one", async () => {
    await addFile(0, 20);
    await tick();
    await expect(blockSizes()).resolves.toStrictEqual([20]);
    await addFile(1, 20);
    await tick();
    await expect(blockSizes()).resolves.toStrictEqual([40]);
    for (let index = 2; index < 6; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- grow the same block over successive ticks
      await addFile(index, 250);
      // oxlint-disable-next-line no-await-in-loop -- one tick per file
      await tick();
    }
    await expect(blockSizes()).resolves.toStrictEqual([blockSize, 16]);
    await expect(vectorLayout()).resolves.toStrictEqual({ blocks: 2, tail: 0 });
  });

  it("keeps only surviving slots and scores after erasing part of a shared block", async () => {
    await addFile(0, 20);
    await tick();
    const before = await search();
    const erased = await addFile(30, 20);
    await tick();
    await expect(blockSizes()).resolves.toStrictEqual([40]);
    await store().eraseSource({ source: erased, reason: "deleted" });
    await expect(search()).resolves.toStrictEqual(before);
    await tick();
    await expect(search()).resolves.toStrictEqual(before);
    const { packed, live } = await runInDurableObject(
      store(),
      (_instance, state) => {
        const { sql } = state.storage;
        const block = sql
          .exec<{ chunks: ArrayBuffer; bits: ArrayBuffer }>(
            "SELECT chunks, bits FROM vector_blocks"
          )
          .one();
        const codes = sql
          .exec<{ chunk: number; bits: ArrayBuffer }>(
            "SELECT chunk, bits FROM vector_codes ORDER BY slot"
          )
          .toArray();
        return { packed: block, live: codes };
      }
    );
    expect([...new Float64Array(packed.chunks)]).toStrictEqual(
      live.map(({ chunk }) => chunk)
    );
    expect([...new Uint32Array(packed.bits)]).toStrictEqual(
      live.map(({ bits }) => new Uint32Array(bits)[0])
    );
  });

  it("cancels pending work when erasure leaves a small tail in a live reader set", async () => {
    await addFile(0, 15);
    await tick();
    const erased = await addFile(1, 1);
    const due = async () =>
      await runInDurableObject(store(), (_instance, { storage }) =>
        repackDue(storage.sql)
      );
    await expect(due()).resolves.toBeTruthy();
    await store().eraseSource({ source: erased, reason: "deleted" });
    await expect(due()).resolves.toBeFalsy();
    await addFile(2, 1);
    await tick();
    await expect(blockSizes()).resolves.toStrictEqual([16]);
  });

  it("reads a fixed number of rows on idle ticks across small reader sets", async () => {
    await addFile(0, 15);
    await tick();
    const rowsReadBy = await countRowsRead(store());
    const idle = async () =>
      await rowsReadBy(async () => {
        await runInDurableObject(store(), (_instance, { storage }) => {
          expect(repackDue(storage.sql)).toBeFalsy();
          compactTails(storage, null, repackPerTick);
          compactTails(storage, vectorModelNameOf(model), repackPerTick);
        });
      });
    const few = await idle();
    for (let index = 1; index <= 32; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each file has its own small reader set
      await addFile(index, 5, { kind: "audience", group: `file:${index}` });
    }
    await tick();
    await expect(vectorLayout()).resolves.toStrictEqual({
      blocks: 0,
      tail: 175,
    });
    expect(few).toBeGreaterThan(0);
    await expect(idle()).resolves.toBe(few);
  });

  it("ranks newer versions first on equal word counts and equal cosine, even when longer", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-01") });
    try {
      const earlier = await added("Freight.", own, "a");
      vi.setSystemTime(new Date("2026-03-02"));
      const later = await added(
        "Freight goes by train every weekday.",
        own,
        "b"
      );
      await putFor(earlier, along(0));
      await putFor(later, along(0));
      expect(cited(await recall("freight"))).toStrictEqual([
        { ...later, found: "words" },
        { ...earlier, found: "words" },
      ]);
      expect(cited(await recall("railway", along(0)))).toStrictEqual([
        { ...later, found: "meaning" },
        { ...earlier, found: "meaning" },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("finds a passage that shares no word with the question, quotes its opening, and counts none of the question's words as found", async () => {
    const opening = "The supplier sends the invoice on the first of the month.";
    const english = await added(
      `${opening} Payment is due within thirty days of that date.`
    );
    await putFor(english, along(0));
    const question = "Wanneer betalen wij de leverancier?";
    const byWords = await recall(question);
    const quoted = packItemTokens({
      ...english,
      position: 0,
      text: opening,
    });

    const byMeaning = await recall(question, along(0));
    const inPart = await recall(question, along(0), {
      budget: { tokens: quoted },
    });

    expect({
      byWords: byWords.items,
      byMeaning: cited(byMeaning),
      notFound: byMeaning.notFound,
      inPart: inPart.items.map(({ text, whole: all }) => ({ text, all })),
    }).toStrictEqual({
      byWords: [],
      byMeaning: [{ ...english, found: "meaning" }],
      notFound: byWords.notFound,
      inPart: [{ text: opening, all: false }],
    });
    expect(byWords.notFound).not.toStrictEqual([]);
  });

  it("finds by meaning a passage at least its model's floor near, asked in other words or in another language, and none below it, however few the store holds", async () => {
    // The question along the first axis; a passage `cosine` near it, the
    // rest of its length along the second.
    const question = Array.from({ length: dimensions }, (_, at) =>
      at === 0 ? 1 : 0
    );
    const near = (cosine: number): number[] =>
      question.map((_, at) => {
        if (at === 0) {
          return cosine;
        }
        return at === 1 ? Math.sqrt(1 - cosine * cosine) : 0;
      });
    // No word of either is a word of a question below, stop words too.
    const travel = await added(
      "Hotel stays: reimbursed up to EUR 220 nightly."
    );
    const canteen = await added("Canteen: soup every Friday.");
    await putFor(travel, near(floor + 0.05));
    await putFor(canteen, near(floor - 0.05));

    const asked = {
      otherWords: await recall(
        "What may lodging cost when I travel abroad?",
        question
      ),
      otherLanguage: await recall(
        "Hoeveel mag een overnachting kosten?",
        question
      ),
      // An instruction about an App, whose nearest passages are all below.
      unrelated: await recall(
        "Make the button blue.",
        question.map((_, at) => (at === 1 ? -1 : 0))
      ),
    };

    expect({
      otherWords: cited(asked.otherWords),
      otherLanguage: cited(asked.otherLanguage),
      unrelated: asked.unrelated.items,
    }).toStrictEqual({
      otherWords: [{ ...travel, found: "meaning" }],
      otherLanguage: [{ ...travel, found: "meaning" }],
      unrelated: [],
    });
  });

  it("searches a question of common words alone, or of no word, by neither words nor meaning, though passages hold its words at its very vector, and finds the people it names by their names; a name, thanks and a quoted phrase are searched as asked", async () => {
    const pointing = await added("And him, and her? What about that?");
    const hamlet = await added("To be or not to be, that is the question.");
    const dale = await added("Dale signs the lease. Thanks, the depot team.");
    for (const source of [pointing, hamlet, dale]) {
      // oxlint-disable-next-line no-await-in-loop -- one put at a time
      await putFor(source, along(5));
    }
    // People named by a common word: "ben" is a Dutch one, "will" an
    // English one.
    await store().addMemories({
      change: crypto.randomUUID(),
      access: own,
      entities: [
        { key: "b", kind: "person", names: ["Ben"] },
        { key: "w", kind: "person", names: ["Will"] },
      ],
      memories: ["b", "w"].map((about) => ({
        about,
        type: "fact" as const,
        statement: about === "b" ? "Ben runs the depot" : "Will drives the van",
        speaker: { kind: "system" as const },
        basis: { kind: "writer" as const, writer: reader.person },
      })),
    });
    const said = [
      "And him?",
      "What about that?",
      "Und er?",
      "Et lui ?",
      "¿Y él?",
      "👍",
      "to be or not to be",
    ];
    const packs = [];
    for (const question of said) {
      // oxlint-disable-next-line no-await-in-loop -- one recall at a time
      packs.push(await recall(question, along(5)));
    }

    const named = async (question: string) => {
      const pack = await recall(question, along(5));
      return {
        items: pack.items,
        memories: pack.memories.map(({ statement, found }) => [
          statement,
          found,
        ]),
      };
    };
    const people = {
      ben: await named("Wie is Ben?"),
      will: await named("Who is Will?"),
    };
    const searched = {
      name: cited(await recall("Dale?")),
      thanks: cited(await recall("Thanks!")),
      quoted: cited(await recall('"to be or not to be"'))[0],
    };

    expect(packs).toStrictEqual(
      said.map(() => ({
        items: [],
        memories: [],
        contested: [],
        notFound: [],
        truncated: false,
      }))
    );
    expect(people).toStrictEqual({
      ben: { items: [], memories: [["Ben runs the depot", "entities"]] },
      will: { items: [], memories: [["Will drives the van", "entities"]] },
    });
    expect(searched).toStrictEqual({
      name: [{ ...dale, found: "words" }],
      thanks: [{ ...dale, found: "words" }],
      quoted: { ...hamlet, found: "exact" },
    });
  });

  it("recalls a memory by its words though the passage it rests on is below the floor by meaning, citing that passage, which is what marks the chat it is handed to", async () => {
    const roster = await added(
      "Kerstrooster: de winkel gaat om zeven uur open."
    );
    // As far from the question as a vector can be.
    await putFor(
      roster,
      along(2).map((value) => -value)
    );
    const statement = "Depot Zuid starts at seven";
    await store().addMemories({
      change: crypto.randomUUID(),
      access: own,
      entities: [{ key: "d", kind: "customer", names: ["Depot Zuid"] }],
      memories: [
        {
          about: "d",
          type: "fact",
          statement,
          speaker: { kind: "system" },
          basis: {
            kind: "source",
            source: roster.source,
            version: roster.version,
            quote: "om zeven uur",
          },
        },
      ],
    });

    const pack = await recall("What time does Depot Zuid start?", along(2));

    expect({
      memories: pack.memories.map(({ statement: said, found, source }) => ({
        said,
        found,
        source,
      })),
      passages: cited(pack),
    }).toStrictEqual({
      memories: [
        {
          said: statement,
          found: "words",
          source: { source: roster.source, version: roster.version },
        },
      ],
      passages: [],
    });
  });

  it("ranks a passage found by words and by meaning above those either found alone, and says it was found by words", async () => {
    // The words way lists `short` first, then `both`; meaning lists
    // `meant` first, then `both`: `short` has no vector yet.
    const both = await added(
      "The pallet count for the new warehouse is checked twice every Monday morning."
    );
    const short = await added("The pallet count is low.");
    const meant = await added("Nothing here shares a word with the question.");
    await putFor(both, along(1));
    await putFor(meant, along(2));
    const nearMeantThenBoth = along(2).map((value, axis) =>
      axis === 1 ? 0.6 : value
    );

    const pack = await recall("pallet", nearMeantThenBoth);

    expect(cited(pack)).toStrictEqual([
      { ...both, found: "words" },
      { ...short, found: "words" },
      { ...meant, found: "meaning" },
    ]);
  });

  it("marks only meaning hits with an inherited breadcrumb as contextual", async () => {
    const guide = await added(
      "# Rotterdam\n\nDepot guide.\n\n## Hours\n\nOpen weekdays."
    );
    const vector = along(1);
    await putFor(guide, vector);
    await putFor(guide, vector, 1);

    const { meaning } = await store().find({
      question: "When can I visit?",
      reader,
      budget: whole,
      meaning: { model, vector, floor },
    });
    expect(meaning.toSorted((a, b) => a.position - b.position)).toMatchObject([
      { position: 0, contextual: false },
      { position: 1, contextual: true },
    ]);
  });

  it("ranks a depot answer before a full window of newer Rotterdam breadcrumbs", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-01") });
    try {
      const answer = "Rotterdam depot closes at 6.";
      await added(answer, own, "depot");
      vi.setSystemTime(new Date("2026-03-02"));
      await added(
        [
          "# Rotterdam",
          ...Array.from(
            { length: recallLimit + 2 },
            (_, index) => `## Section ${index}\n\nFreight travels by rail.`
          ),
        ].join("\n\n"),
        own,
        "handbook"
      );
      const question = "Rotterdam";
      const { words } = await store().find({ question, reader, budget: whole });
      expect(words).toHaveLength(recallLimit);
      // The first section contains the literal heading. Both text hits
      // precede every section that inherits the heading as a breadcrumb.
      const { items } = await recall(question);
      for (const passages of [words, items]) {
        expect(passages.slice(0, 3)).toMatchObject([
          { source: "handbook", position: 0 },
          { source: "depot", text: answer },
          { source: "handbook", position: 1 },
        ]);
      }
      const specific = await recall("Rotterdam depot");
      expect(specific.items[0]?.text).toBe(answer);
    } finally {
      vi.useRealTimers();
    }
  });

  it("prefers body stems and counts shared phrasing only in the passage", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-01") });
    try {
      await added("Freight invoices for the depot.", own, "depot");
      vi.setSystemTime(new Date("2026-03-02"));
      await added(
        "# The invoices\n\nRecords.\n\n## Costs\n\nFreight rates.\n\n## Archive\n\nRecords.",
        own,
        "handbook"
      );
      const find = async (question: string) =>
        await store().find({ question, reader, budget: whole });
      const { words } = await find("invoice");
      expect(words.map(({ source }) => source)).toStrictEqual([
        "handbook",
        "depot",
        "handbook",
        "handbook",
      ]);
      const phrasing = await find("the freight");
      expect(
        phrasing.words.map(({ source, stops }) => [source, stops])
      ).toStrictEqual([
        ["depot", 1],
        ["handbook", 0],
      ]);
      expect(phrasing.stopWords.map(({ position }) => position)).toStrictEqual([
        0,
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("finds an older invoice even when a newer heading names it over a full candidate window", async () => {
    const question = "INV-2026-0042";
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-01") });
    try {
      const invoice = await added(`Paid ${question} in full.`, own, "invoice");
      vi.setSystemTime(new Date("2026-03-02"));
      const body = "Delivery ".repeat(140).trim();
      await added(
        [
          `# ${question}`,
          ...Array.from({ length: exactCandidatesMax + 1 }, () => body),
        ].join("\n\n"),
        own,
        "handbook"
      );
      const finding = await store().find({ question, reader, budget: whole });
      expect(finding.words.some(({ text }) => text === body)).toBeTruthy();
      expect(finding.capped).toStrictEqual([]);
      expect(finding.exact.map(({ source }) => source)).toStrictEqual([
        "handbook",
        "invoice",
      ]);
      expect(cited(await recall(question))).toContainEqual({
        ...invoice,
        found: "exact",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes by words and exact parts alone, exactly as without a vector, for a build it holds no vectors of, a vector of other dimensions, or a question of no word", async () => {
    const invoice = await added("Invoice INV-2041 is paid in full.");
    // Near the vector asked, so any list by meaning would hold it.
    const pallets = await added("A pallet count, nothing else.");
    await putFor(invoice, along(3));
    await putFor(pallets, along(3));
    const question = "Is INV-2041 paid?";
    const without = await recall(question);

    const answers = {
      otherBuild: await recall(question, undefined, {
        meaning: { model: { ...model, build: "2" }, vector: along(3), floor },
      }),
      otherDimensions: await recall(question, [...along(3), 1]),
      noWord: await recall(" ?! ", along(3)),
    };

    expect(answers).toStrictEqual({
      otherBuild: without,
      otherDimensions: without,
      noWord: await recall(" ?! "),
    });
    expect(cited(without)).toStrictEqual([{ ...invoice, found: "exact" }]);
  });

  it("never finds by meaning what the reader may not read, and that changes nothing of what they find", async () => {
    const mine = await added("A note of the reader's own.");
    // Near the question, though less near than the note they may not read.
    await putFor(
      mine,
      along(6).map((value, at) => (at === 4 ? 1 : value))
    );
    const question = "Wie mag dit lezen?";
    const before = await recall(question, along(6));

    const theirs = await added("Someone else's note.", {
      kind: "audience",
      group: "team:someone-else",
    });
    await putFor(theirs, along(6));
    const after = await recall(question, along(6));

    expect({ before: cited(before), after }).toStrictEqual({
      before: [{ ...mine, found: "meaning" }],
      after: before,
    });
  });

  it("as of a moment, answers exactly as without a vector, by words and exact parts alone", async () => {
    // An older version near the question, and readable sources added since
    // nearer still: as of a moment between them, a scan by meaning would
    // find only the newer ones and keep none.
    const source = `meaning:${crypto.randomUUID()}`;
    const older = await added(
      "Het eerste concept van de afspraak.",
      own,
      source
    );
    await putFor(older, along(7));
    await scheduler.wait(5);
    const between = new Date();
    await scheduler.wait(5);
    const current = await added("The agreement as signed.", own, source);
    await putFor(current, along(7));
    const newer = await added("A note added since, nearest of all.");
    await putFor(newer, along(7));
    const question = "Welke versie van de afspraak geldt?";

    const unbounded = await recall(question, along(7));
    const answers = {
      between: await recall(question, along(7), { asOf: between }),
      now: await recall(question, along(7), { asOf: new Date() }),
      byMeaningNow: unbounded.items
        .filter(({ found }) => found === "meaning")
        .map((item) => item.source)
        .toSorted(),
    };

    expect(answers).toStrictEqual({
      between: await recall(question, undefined, { asOf: between }),
      now: await recall(question, undefined, { asOf: new Date() }),
      byMeaningNow: [current.source, newer.source].toSorted(),
    });
  });

  it("never cites an erased source or an erased person's own content by meaning", async () => {
    const erased = await added("A source erased for good.");
    const person = `person-${crypto.randomUUID()}`;
    // Their own content is in their own store, which their erasure takes
    // whole.
    const theirStore = personalBrainOf(env.BRAIN_STORE, person);
    const theirs = await theirStore.addSource({
      source: `meaning:${crypto.randomUUID()}`,
      change: crypto.randomUUID(),
      text: "Their own note, erased with them.",
      access: { kind: "owner", person },
    });
    await putFor(erased, along(0));
    await theirStore.putVectors({
      model: {
        name: vectorModelNameOf(model),
        centre: Array.from({ length: dimensions }, () => 0),
      },
      vectors: [{ chunk: { ...theirs, position: 0 }, vector: along(1) }],
    });

    await store().eraseSource({ source: erased.source, reason: "deleted" });
    // Hidden at once; its files are deleted by later calls.
    await Promise.allSettled([
      theirStore.erasePerson({ person, reason: "person_erased" }),
    ]);

    const asReader = await recall("Wat is er nog?", along(0));
    const asPerson = await theirStore.recall({
      question: "Wat is er nog?",
      reader: { person, groups: [] },
      budget: whole,
      meaning: { model, vector: along(1), floor },
    });
    expect({
      asReader: asReader.items,
      asPerson: asPerson.items,
    }).toStrictEqual({ asReader: [], asPerson: [] });
  });

  it("never lets hidden passages crowd a live one out of meaning, from the moment an erasure hides them", async () => {
    // 300 chunks only the asking may read (more than the scan re-scores) at the
    // question itself, and a passage their team reads one bit farther off.
    const team = `team-${crypto.randomUUID()}`;
    const alone = `team-${crypto.randomUUID()}`;
    const asking: Reader & { person: string } = {
      person: `person-${crypto.randomUUID()}`,
      groups: [team, alone],
    };
    const live = await added("The live passage.", {
      kind: "audience",
      group: team,
    });
    const crowd = await added(
      Array.from({ length: 300 }, (_, at) =>
        `Hidden ${at} `.padEnd(650, "x")
      ).join("\n\n"),
      { kind: "audience", group: alone }
    );
    const question = Array.from({ length: dimensions }, () => 1);
    const centre = Array.from({ length: dimensions }, () => 0);
    for (let start = 0; start < 300; start += 150) {
      // oxlint-disable-next-line no-await-in-loop -- one put at a time
      await store().putVectors({
        model: { name: vectorModelNameOf(model), centre },
        vectors: Array.from({ length: 150 }, (_, at) => ({
          chunk: { ...crowd, position: start + at },
          vector: question,
        })),
      });
    }
    await putFor(
      live,
      question.map((value, at) => (at === 0 ? -0.5 : value))
    );
    const found = async (): Promise<string[]> => {
      const { items } = await store().recall({
        question: "Unheardof",
        reader: asking,
        budget: whole,
        meaning: { model, vector: question, floor },
      });
      return [...new Set(items.map(({ source }) => source))];
    };
    const before = await found();
    // The ledger write fails: the erasure has hidden them, and fails.
    const switched = { failing: true };
    await runInDurableObject(store(), (instance) => {
      const objectEnv: unknown = Reflect.get(instance, "env");
      if (typeof objectEnv !== "object" || objectEnv === null) {
        throw new TypeError("The store has no env");
      }
      const bucket = env.BRAIN_OBJECTS;
      Reflect.set(instance, "env", {
        ...objectEnv,
        BRAIN_OBJECTS: {
          get: async (key: string) => await bucket.get(key),
          head: async (key: string) => await bucket.head(key),
          list: async (options: R2ListOptions) => await bucket.list(options),
          delete: async (keys: string | string[]) => {
            await bucket.delete(keys);
          },
          put: async (
            key: string,
            value: ArrayBufferView | string,
            options?: R2PutOptions
          ) => {
            if (switched.failing && key.startsWith("erasures/")) {
              throw new Error("R2 failed, by the test");
            }
            return await bucket.put(key, value, options);
          },
        },
      });
    });

    let failed = false;
    try {
      await store().eraseSource({ source: crowd.source, reason: "deleted" });
    } catch {
      failed = true;
    }
    const hiddenFound = await found();
    const overview = await store().workOverview();
    const hidden = { found: hiddenFound, erasing: overview.erasing };
    switched.failing = false;
    await store().eraseSource({ source: crowd.source, reason: "deleted" });
    const erased = await found();
    await store().work({
      ask: quietAsk,
      at: new Date(),
      embedders: noEmbedders,
      handOvers: noHandOvers,
      contextTokens: null,
    });
    const ticked = await found();

    expect({ before, failed, hidden, erased, ticked }).toStrictEqual({
      before: [crowd.source],
      failed: true,
      hidden: { found: [live.source], erasing: 1 },
      erased: [live.source],
      ticked: [live.source],
    });
  });
});
