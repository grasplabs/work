import type { RecallRequest } from "@grasp-os/brain/contract";
import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import {
  exactCandidatesMax,
  listPageMax,
  recallBudgetMax,
  recallLimit,
  vectorModelNameOf,
  vectorsPerPutMax,
} from "../src/contract.ts";
import { blockSize, rescoreCandidates } from "../src/vectors.ts";
import { fact } from "./entity-helpers.ts";
import { recallFrom } from "./recalls.ts";
import { countRowsRead } from "./rows-read.ts";

// A run can lose access while its sources still share the reader's own
// reader set. Even a term, a cap or a lost candidate place would reveal
// something about them. Compare with the store before they were added.
const reader = { person: "reader", groups: [] };
const store = () => env.BRAIN_STORE.getByName(`person:${reader.person}`);
const budget = { tokens: recallBudgetMax };
const add = async (source: string, text: string) =>
  await store().addSource({
    source,
    change: source,
    text,
    access: { kind: "owner", person: reader.person },
  });

/** The host withdraws access to some runs, leaving others readable. */
const withdraw = async (calls?: string[][]) => {
  await runInDurableObject(store(), (instance) => {
    Reflect.set(instance, "personalAccess", {
      prefixes: [{ prefix: "run:" }, { prefix: "capture:", grouped: true }],
      withheld: async (_person: string, sources: Iterable<string>) => {
        await Promise.resolve();
        calls?.push([...sources]);
        return new Set(
          [...sources].filter(
            (source) =>
              source.startsWith("run:hidden") || source === "capture:hidden/"
          )
        );
      },
    });
  });
};

/** One paragraph per chunk, short enough to rank ahead of a longer match. */
const passages = (text: string, count: number) =>
  Array.from({ length: count }, (_, index) =>
    `${text} ${index} `.padEnd(650, "x")
  ).join("\n\n");

const answers = async (request: RecallRequest) => ({
  finding: await store().find(request),
  passages: await store().find({ ...request, only: "passages" }),
  pack: await recallFrom(store(), request),
});

const model = { name: "test", build: "1" };
const name = vectorModelNameOf(model);
const put = async (source: string, count: number, vector: number[]) => {
  const { version } = await add(source, passages("dispatch", count));
  for (let start = 0; start < count; start += vectorsPerPutMax) {
    // oxlint-disable-next-line no-await-in-loop -- pack the first block before writing the tail
    await store().putVectors({
      model: { name, centre: [0, 0] },
      vectors: Array.from(
        { length: Math.min(count - start, vectorsPerPutMax) },
        (_, index) => ({
          chunk: { source, version, position: start + index },
          vector,
        })
      ),
    });
  }
};

describe("recall after a personal source loses access", () => {
  beforeEach(async () => {
    await reset();
  });

  it("does not read through unrelated runs to authorize a miss", async () => {
    const calls: string[][] = [];
    await withdraw(calls);
    await add("visible", "Warehouse dispatch");
    const rows = await countRowsRead(store());
    const miss = async () =>
      await store().find({
        reader,
        question: "cinnamon",
        budget,
        only: "passages",
      });
    const before = await rows(miss);
    for (let index = 0; index < 64; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one distinct current source per run
      await add(`run:${index}`, "Blue bananas");
    }
    await expect(rows(miss)).resolves.toBeLessThan(before + 64);
    expect(calls).toStrictEqual([]);
  });

  it("transfers a below-limit contributor once for a full page of word hits", async () => {
    const source = "run:below-limit";
    await add(source, "warehouse");
    await add("visible", passages("warehouse dispatch", recallLimit));
    const calls: string[][] = [];
    await withdraw(calls);
    // Measure what crosses from SQL into the isolate. A contributor
    // below the cut belongs only to the authorization batch.
    const copies = await runInDurableObject(
      store(),
      async (instance, state) => {
        const { sql } = state.storage;
        const exec = sql.exec.bind(sql);
        let count = 0;
        Object.defineProperty(sql, "exec", {
          configurable: true,
          value: (...args: Parameters<typeof sql.exec>) => {
            const cursor = exec(...args);
            const read = cursor.toArray.bind(cursor);
            Object.defineProperty(cursor, "toArray", {
              value: () => {
                const rows = read();
                count += JSON.stringify(rows).split(source).length - 1;
                return rows;
              },
            });
            return cursor;
          },
        });
        try {
          await instance.find({
            reader,
            question: "warehouse dispatch",
            budget,
            only: "passages",
          });
          return count;
        } finally {
          Reflect.deleteProperty(sql, "exec");
        }
      }
    );
    expect({ copies, calls }).toStrictEqual({ copies: 1, calls: [[source]] });
  });

  it("ignores revoked dates beyond the exact cap witness", async () => {
    const request = {
      reader,
      question: "March 14th",
      checked: ["checked:"],
      budget,
    };
    const date = "14/03/2026 ";
    await add("run:hidden", date.padEnd(740, "x"));
    await add("checked:calendar", date.padEnd(700, "x"));
    await add("visible", passages(date, exactCandidatesMax));
    const unfiltered = await store().find(request);
    expect(unfiltered.capped).toStrictEqual([0]);
    const calls: string[][] = [];
    await withdraw(calls);
    const filtered = await store().find(request);
    await store().eraseSource({ source: "run:hidden", reason: "deleted" });
    expect(calls[0]).toContain("run:hidden");
    expect(filtered.capped).toStrictEqual([0]);
    await expect(store().find(request)).resolves.toStrictEqual(filtered);
  });

  it("finishes a search while each upstream check changes the store", async () => {
    await add("run:visible", "warehouse");
    await add("run:other", "unrelated");
    const calls: string[][] = [];
    await runInDurableObject(store(), (instance) => {
      Reflect.set(instance, "personalAccess", {
        prefixes: [{ prefix: "run:" }],
        withheld: async (_person: string, keys: Iterable<string>) => {
          calls.push([...keys]);
          if (calls.length > 2) {
            throw new Error("Unbounded authorization retries");
          }
          await instance.addSource({
            source: "new",
            change: String(calls.length),
            text: `warehouse ${calls.length}`,
            access: { kind: "owner", person: reader.person },
          });
          return new Set();
        },
      });
    });
    const result = await store().find({
      reader,
      question: "warehouse",
      budget,
    });
    expect(result.words).toContainEqual(
      expect.objectContaining({ source: "new", version: calls.length })
    );
    expect(calls.at(-1)).toContain("run:other");
    const { recall } = await store().workOverview();
    expect(recall.ways.words.recalls).toBe(1);
  });

  it("refills the vector shortlist once after multiple denied runs", async () => {
    const request = {
      reader,
      question: "shipping",
      budget,
      meaning: { model, vector: [1, 0], floor: 0.5 },
    };
    await put("visible", 1, [1, 1]);
    const before = await store().find(request);
    for (const source of ["run:hidden1", "run:hidden2", "run:hidden3"]) {
      // oxlint-disable-next-line no-await-in-loop -- each run can displace the entire shortlist
      await put(source, rescoreCandidates, [1, 0]);
    }
    const calls: string[][] = [];
    await withdraw(calls);
    await expect(store().find(request)).resolves.toStrictEqual(before);
    const { recall } = await store().workOverview();
    expect({
      batches: calls.length,
      recalls: recall.ways.meaning.recalls,
    }).toStrictEqual({ batches: 2, recalls: 2 });
  });

  it("reranks personal memories without the revoked source or its names", async () => {
    const request = { reader, question: "Bilby", budget };
    await add("visible", "Bilby parcel");
    const before = await answers(request);
    const version = await add("run:hidden", "Bilby dispatch");
    await store().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "owner", person: reader.person },
      entities: [{ key: "a", kind: "project", names: ["Bilby"] }],
      memories: [
        fact("a", "Bilby dispatch", {
          basis: { kind: "source", ...version, quote: "Bilby" },
        }),
      ],
    });
    const initial = await store().find(request);
    expect(initial.memories.words).toMatchObject([
      { statement: "Bilby dispatch" },
    ]);
    await withdraw();
    await expect(answers(request)).resolves.toStrictEqual(before);
  });

  it("drops a passage erased during upstream validation", async () => {
    const request = { reader, question: "warehouse", budget };
    const source = "run:visible";
    await add("visible", "warehouse dispatch");
    const before = await store().find(request);
    await add(source, "warehouse");
    await runInDurableObject(store(), (instance) => {
      Reflect.set(instance, "personalAccess", {
        prefixes: [{ prefix: "run:" }],
        withheld: async () => {
          await instance.eraseSource({ source, reason: "deleted" });
          return new Set();
        },
      });
    });
    await expect(store().find(request)).resolves.toStrictEqual(before);
  });

  it("checks only runs contributing to the ranking, even below the cut", async () => {
    const request: RecallRequest = {
      reader,
      question: "warehouse dispatch",
      budget,
      mode: "automatic",
    };
    await add("visible", passages("warehouse dispatch", recallLimit + 1));
    const before = await answers(request);
    await add("run:unrelated", "Blue bananas");
    const calls: string[][] = [];
    await withdraw(calls);
    await expect(answers(request)).resolves.toStrictEqual(before);
    expect(calls).toStrictEqual([]);
    await add("run:hidden", "warehouse");
    await expect(answers(request)).resolves.toStrictEqual(before);
    expect(calls).toStrictEqual([
      ["run:hidden"],
      ["run:hidden", "run:unrelated"],
      ["run:hidden"],
      ["run:hidden", "run:unrelated"],
      ["run:hidden"],
      ["run:hidden", "run:unrelated"],
    ]);
  });

  it("judges a name without prose from withdrawn or erased runs", async () => {
    await store().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "owner", person: reader.person },
      entities: [{ key: "a", kind: "project", names: ["Drift"] }],
      memories: [fact("a", "Glacier", {}, reader.person)],
    });
    const matches = async () => {
      const result = await store().find({
        reader,
        question: "review drift",
        budget,
      });
      return result.memories.entities.map(({ statement }) => statement);
    };
    await add("run:hidden", passages("We drift at sea.", 3));
    await expect(matches()).resolves.toStrictEqual([]);
    await withdraw();
    await expect(matches()).resolves.toStrictEqual(["Glacier"]);
    await add("run:visible", passages("We drift at sea.", 3));
    await expect(matches()).resolves.toStrictEqual([]);
    await store().eraseSource({ source: "run:visible", reason: "deleted" });
    await expect(matches()).resolves.toStrictEqual(["Glacier"]);
  });

  it("keeps the same visible versions across point reads, changes and pins", async () => {
    const sources = ["run:hidden", "run:visible"];
    const versions = sources.map((source) => ({ source, version: 1 }));
    for (const source of sources) {
      // oxlint-disable-next-line no-await-in-loop -- write one version of each
      await add(source, source);
    }
    await withdraw();
    const source = "run:hidden";
    const current = await store().readCurrent({ reader, sources });
    const refs = await store().currentVersionRefs({ reader, sources });
    const pins = await store().readableVersions({ reader, versions });
    const point = await store().readVersion({ reader, source, version: 1 });
    const change = await store().changeVersion({
      reader,
      source,
      change: source,
    });
    const history = await store().listVersions({ reader, source });
    const learned = await store().readVersionChange({
      reader,
      source,
      version: 1,
    });
    expect({
      current: current.map((row) => row.source),
      refs,
      pins,
      point,
      change,
      history,
      learned,
    }).toStrictEqual({
      current: ["run:visible"],
      refs: [{ source: "run:visible", version: 1 }],
      pins: [{ source: "run:visible", version: 1 }],
      point: null,
      change: null,
      history: { versions: [], more: false },
      learned: null,
    });
  });

  it("pages one copy per readable group and skips acknowledgements and retries", async () => {
    const text = "Summarize the warehouse dispatches for this week";
    const turn = async (group: string, message: string, id = 1) =>
      await store().addSource({
        group,
        source: `${group}/${id}`,
        change: "answer",
        text: message,
        access: { kind: "owner", person: reader.person },
      });
    await turn("run:hidden", text);
    await turn("other:copy", text);
    await turn("run:first", text);
    await turn("run:first", text, 2);
    await turn("run:ack", "OK");
    await turn("capture:hidden", text);
    await turn("capture:hidden2", text);
    await turn("capture:visible", text);
    await withdraw();
    const request = { reader, prefix: "run:" };
    using before = await store().repeatedSources(request);
    await expect(before.next()).resolves.toStrictEqual([]);
    using captures = await store().repeatedSources({
      reader,
      prefix: "capture:",
    });
    const visible = await captures.next();
    expect(
      Object.fromEntries(visible.map(({ source, groups }) => [source, groups]))
    ).toStrictEqual({
      "capture:hidden2/1": 2,
      "capture:visible/1": 2,
    });

    // A long history of acknowledgements from distinct chats, with the
    // same file, reader set and opening as the real turn above.
    await runInDurableObject(store(), (_instance, state) => {
      const { sql } = state.storage;
      sql.exec(`WITH RECURSIVE ids(id) AS (
          SELECT 1 UNION ALL SELECT id + 1 FROM ids WHERE id < 5000
        )
        INSERT INTO source_versions (source, version, file, reader_set, added_at)
        SELECT 'run:many' || id || '/1', 1, file, reader_set, added_at
        FROM ids, source_versions WHERE source = 'run:ack/1'`);
      sql.exec(`INSERT INTO source_subjects (source, subject, group_subject)
        SELECT source, source, source FROM source_versions WHERE source GLOB 'run:many*'`);
      sql.exec(`INSERT INTO chunks (version_row, position, text)
        SELECT row, 0, 'OK' FROM source_versions WHERE source GLOB 'run:many*'`);
      sql.exec(`INSERT INTO current_versions (source, version_row)
        SELECT source, row FROM source_versions WHERE source GLOB 'run:many*'`);
    });
    for (let id = 0; id < listPageMax; id += 1) {
      // oxlint-disable-next-line no-await-in-loop -- independent groups in insertion order
      await turn(`run:visible${id}`, text);
    }
    using copies = await store().repeatedSources(request);
    const first = await copies.next();
    const last = await copies.next();
    const all = [...first, ...last];
    expect([first.length, last.length]).toStrictEqual([listPageMax, 1]);
    expect(
      new Set(all.map(({ groups, opening }) => [groups, opening].join(" ")))
    ).toStrictEqual(new Set([`${listPageMax + 1} ${text}`]));
    expect(
      new Set(all.map(({ source }) => source.split("/")[0]))
    ).toStrictEqual(
      new Set([
        "run:first",
        ...Array.from({ length: listPageMax }, (_, id) => `run:visible${id}`),
      ])
    );
  });

  it("fills a page with readable sources and reports only readable continuations", async () => {
    await add("capture:hidden2/item", "A visible answer");
    await add("capture:hidden/item", "Another lost answer");
    await add("run:hidden", "An answer the reader lost");
    await withdraw();
    const page = await store().listSources({
      reader,
      prefixes: ["run:", "capture:"],
      limit: 1,
    });
    expect(page.sources.map(({ source }) => source)).toStrictEqual([
      "capture:hidden2/item",
    ]);
    expect(page.more).toBeFalsy();
  });

  it("keeps the same words, stop words, terms, exact candidates, caps and pack now and as of a moment", async () => {
    const match = "warehouse INV-2041 on 14/03/2026 ";
    await add("run:visible", match.padEnd(700, "x"));
    await add("stops", "the schedule of shipments ".padEnd(700, "x"));
    const request = {
      question: "the warehouse of zebras INV-2041 14 March 2026",
      reader,
      budget,
    };
    const expected = await answers(request);
    expect(expected.finding).toMatchObject({
      words: [{ source: "run:visible" }],
      stopWords: [{ source: "stops" }],
      exact: [{ source: "run:visible", parts: [0, 1] }],
      capped: [],
    });

    await add(
      "capture:hidden/one",
      passages(`the zebras of ${match}`, exactCandidatesMax + 1)
    );
    await add("run:hidden-stops", passages("the rest of", recallLimit));
    const { versions } = await store().listVersions({
      source: "run:hidden-stops",
      reader,
    });
    const [latest] = versions;
    if (latest === undefined) {
      throw new Error("Missing stop word source");
    }
    const unfiltered = await store().find(request);
    expect(unfiltered.capped).toHaveLength(2);
    expect(unfiltered.terms.length).toBeGreaterThan(
      expected.finding.terms.length
    );

    await withdraw();
    await expect(answers(request)).resolves.toStrictEqual(expected);
    await expect(
      answers({ ...request, asOf: latest.addedAt })
    ).resolves.toStrictEqual(expected);
  });

  it("skips withheld codes in packed blocks and tails before choosing the nearest vectors to rescore", async () => {
    // All withheld codes are closer by Hamming distance. Either the block
    // or the tail alone would take every place away from both visible codes.
    await put("run:packed", 1, [1, 0.5]);
    await put("capture:hidden/two", blockSize - 1 + rescoreCandidates, [1, 0]);
    await put("tail", 1, [1, 1]);
    const vector = [1, 0];
    const request = {
      question: "shipping",
      reader,
      budget,
      meaning: { model, vector, floor: 0.5 },
    };
    const search = { reader, model: name, vector, limit: 2 };
    const unfiltered = await store().searchVectors(search);
    expect(unfiltered.chunks.map(({ source }) => source)).toStrictEqual([
      "capture:hidden/two",
      "capture:hidden/two",
    ]);

    await withdraw();
    const found = await store().find({ ...request, only: "passages" });
    const { chunks } = await store().searchVectors(search);
    expect(found.meaning.map(({ source }) => source)).toStrictEqual([
      "run:packed",
      "tail",
    ]);
    expect(chunks.map(({ source }) => source)).toStrictEqual([
      "run:packed",
      "tail",
    ]);
  });
});

// A hidden turn must neither supply a representative nor connect visible
// questions. The store's own alarm has no embedder, so only these codes exist.
const question = async (
  group: string,
  text: string,
  vector?: number[],
  turn = 1,
  modelName = name
) => {
  const source = `run:${group}/${turn}`;
  const { version } = await store().addSource({
    group: `run:${group}`,
    source,
    change: "answer",
    text,
    access: { kind: "owner", person: reader.person },
  });
  if (vector) {
    await store().putVectors({
      model: { name: modelName, centre: [0, 0] },
      vectors: [{ chunk: { source, version, position: 0 }, vector }],
    });
  }
  return source;
};

const placeholder = "The original question was too large.";
const repeated = async (target = store(), person = reader.person) => {
  using copies = await target.repeatedSources({
    reader: { person, groups: [] },
    prefix: "run:",
    placeholder,
  });
  return await copies.next();
};
const refunds = "What's our refund policy for EU customers?";
const policy = "How do EU customer refunds work?";

// More distinct codes than the semantic limit, all in one chat so they
// cannot make a repeat of their own.
const shipmentQuestions = async (group: string, modelName: string) => {
  for (let turn = 1; turn <= 150; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- write successive turns of one chat
    await question(
      group,
      `Where is shipment number ${turn} now?`,
      [0, 1],
      turn,
      modelName
    );
  }
};

describe("repeated personal questions", () => {
  beforeEach(async () => {
    await reset();
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts a chat once across paraphrases and exact retries, using a stable representative", async () => {
    await question("first", refunds, [1, 0]);
    vi.setSystemTime(Date.now() + 1);
    const second = await question("second", policy, [
      0.83,
      Math.sqrt(1 - 0.83 ** 2),
    ]);
    await question("unrelated", "When will the warehouse reopen?", [
      0.81,
      -Math.sqrt(1 - 0.81 ** 2),
    ]);
    await question(
      "other-build",
      "How are refunds made in Europe?",
      [1, 0],
      1,
      "other@2"
    );
    await question("missing", placeholder, [1, 0]);
    const before = await repeated();
    expect(before).toHaveLength(2);
    const [representative] = before;
    expect(representative?.opening).toBe(refunds);
    vi.setSystemTime(Date.now() + 1);
    const retry = await question("first", policy, undefined, 2);
    const after = await repeated();
    expect(after.map(({ source }) => source)).toStrictEqual([retry, second]);
    // This paraphrase sorts before both existing files by SHA-256.
    vi.setSystemTime(Date.now() + 1);
    const later = await question(
      "first",
      "Can EU customers get a refund?",
      [1, 0],
      3
    );
    const updated = await repeated();
    expect(updated.map(({ source }) => source)).toStrictEqual([later, second]);
    vi.setSystemTime(Date.now() + 1);
    const copy = await question("first", refunds, [1, 0], 4);
    const retried = await repeated();
    expect(retried.map(({ source }) => source)).toStrictEqual([copy, second]);
    for (const row of [...before, ...after, ...updated, ...retried]) {
      expect(row).toMatchObject({
        file: representative?.file,
        opening: representative?.opening,
        groups: 2,
      });
    }
  });

  it("omits repeated placeholders even when one copy has no embedding", async () => {
    await question("missing", placeholder, [1, 0]);
    await question("also-missing", placeholder);
    await expect(repeated()).resolves.toStrictEqual([]);
  });

  it("chooses the closer question even when the weaker match came first and sorts first by file", async () => {
    await question("weak", refunds, [0.83, Math.sqrt(1 - 0.83 ** 2)]);
    vi.setSystemTime(Date.now() + 1);
    const close = await question("close", "How are refunds made in Europe?", [
      0.99,
      -Math.sqrt(1 - 0.99 ** 2),
    ]);
    vi.setSystemTime(Date.now() + 1);
    const latest = await question("latest", policy, [1, 0]);
    const matches = await repeated();
    expect(matches.map(({ source }) => source)).toStrictEqual([latest, close]);
  });

  it("requires a whole-file match for requests with a shared first chunk", async () => {
    const text = passages("dispatch", 2);
    const first = await question("first", text, [1, 0]);
    await question("different", `${text} and returns`, [1, 0]);
    await question("short", passages("dispatch", 1), [1, 0]);
    await expect(repeated()).resolves.toStrictEqual([]);
    vi.setSystemTime(Date.now() + 1);
    const copy = await question("copy", text);
    const matches = await repeated();
    expect(matches.map(({ source }) => source)).toStrictEqual([copy, first]);
  });

  it("uses whole files without embeddings and ages out both kinds of evidence", async () => {
    await question("first", refunds);
    await question("second", policy);
    await expect(repeated()).resolves.toStrictEqual([]);
    await question("exact", refunds, [1, 0]);
    await expect(repeated()).resolves.toHaveLength(2);
    await question("similar", policy, [1, 0]);
    vi.setSystemTime(Date.now() + 60 * 24 * 60 * 60 * 1000);
    await expect(repeated()).resolves.toHaveLength(4);
    vi.setSystemTime(Date.now() + 1);
    await question("new", refunds, [1, 0]);
    await expect(repeated()).resolves.toStrictEqual([]);
  });

  it("keeps distant questions apart even when the earliest question is close to both", async () => {
    const bridge = [1, 0];
    const removed = await question(
      "removed",
      "How do we handle orders from the EU?",
      bridge
    );
    vi.setSystemTime(Date.now() + 1);
    const first = await question("first", policy, [
      0.85,
      Math.sqrt(1 - 0.85 ** 2),
    ]);
    vi.setSystemTime(Date.now() + 1);
    const shipping = "How do we ship items within Europe?";
    const second = await question("second", shipping, [
      0.85,
      -Math.sqrt(1 - 0.85 ** 2),
    ]);
    const pair = await repeated();
    expect(pair.map(({ source }) => source)).toStrictEqual([first, removed]);
    vi.setSystemTime(Date.now() + 1);
    const copy = await question("copy", shipping);
    const erased = await question(
      "erased",
      "What are our European shipping policies?",
      bridge
    );
    const hidden = await question(
      "hidden",
      "What policies apply to European customers?",
      bridge
    );
    const visible = await repeated();
    expect(visible.map(({ source, groups }) => [source, groups])).toStrictEqual(
      [
        [hidden, 4],
        [erased, 4],
        [first, 4],
        [removed, 4],
        [copy, 2],
        [second, 2],
      ]
    );
    await store().removeSources({ sources: [removed] });
    await store().eraseSource({ source: erased, reason: "deleted" });
    await withdraw();
    const remaining = await repeated();
    expect(remaining.map(({ source }) => source)).toStrictEqual([copy, second]);
  });

  it("reserves semantic places for readable questions and still counts older exact copies", async () => {
    await question("one", refunds, [1, 0]);
    await question("two", policy, [1, 0]);
    await question("three", refunds);
    const expected = await repeated();
    expect(expected).toHaveLength(3);
    vi.setSystemTime(Date.now() + 1);
    await shipmentQuestions("hidden", name);
    const exact = await repeated();
    expect(exact.map(({ source }) => source)).toStrictEqual([
      "run:three/1",
      "run:one/1",
    ]);
    await withdraw();
    await expect(repeated()).resolves.toStrictEqual(expected);
  });

  it("keeps active codes in the candidate window while a new model rebuilds", async () => {
    await question("one", refunds, [1, 0]);
    await question("two", policy, [1, 0]);
    const expected = await repeated();
    expect(expected).toHaveLength(2);
    vi.setSystemTime(Date.now() + 1);
    await shipmentQuestions("shipments", "previous@1");
    await expect(repeated()).resolves.toStrictEqual([]);
    await runInDurableObject(store(), (_instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO embedding_state (id, model, walked_to, walked, rebuilt) VALUES (1, ?, 0, 0, 0)",
        name
      );
    });
    await expect(repeated()).resolves.toStrictEqual(expected);
  });

  it("refuses shared stores and a reader claiming someone else's personal store", async () => {
    await question("first", refunds, [1, 0]);
    await question("second", policy, [1, 0]);
    await expect(repeated()).resolves.toHaveLength(2);
    await expect(repeated(store(), "other")).rejects.toThrow(
      "only the person whose it is"
    );
    await expect(repeated(env.BRAIN_STORE.getByName("brain"))).rejects.toThrow(
      "only a person's own store"
    );
  });
});
