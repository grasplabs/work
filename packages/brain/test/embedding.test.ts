// Embedding through the work queue (src/embedding.ts), driven as core's
// clock drives the store (`work`, a tick at the clock's time), with the
// embed package's bulk embedders running its tiny test models as the
// host's embedders: each test in the shared store, from empty storage. What a reader finds
// by meaning is asked through the store's vector search, with the
// question embedded by the same model.
import type {
  Access,
  EmbedModel,
  Embedders,
  EmbeddingOverview,
} from "@grasp-os/brain/contract";
import { questionEmbedder } from "@grasp-os/embed/embedder";
import type { Embedder } from "@grasp-os/embed/embedder";
import { modelIdentity } from "@grasp-os/embed/model-files";
import { bulkEmbedders, embedWithPool } from "@grasp-os/embed/pool";
import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  floatModel,
  int8Model,
  putTestModel,
  poisonWord,
} from "../../embed/test/test-models.ts";
import type {
  BreakableEmbedder,
  Breakage,
} from "../../embed/test/test-models.ts";
import { vectorModelNameOf } from "../src/contract.ts";
import migrations from "../src/db/migrations/migrations.js";
import { embedBatch } from "../src/embedding.ts";
import { workAttemptsMax, workParkedMs, workParksMax } from "../src/work.ts";
import { workRequest } from "./quiet-host.ts";
import { recallFrom } from "./recalls.ts";
import { countRowsRead } from "./rows-read.ts";
import { nearestIn } from "./vectors-in.ts";

/** The test models' identities, as their embedders give them. */
let int8: EmbedModel;
let float: EmbedModel;

/** This test's store: one of its own, so its counts are its own. */
const store = () => env.BRAIN_STORE.getByName("brain");

/** Every passage the host's embedders were asked to embed, in this test. */
const asked: string[] = [];

/** Breaks the bulk embedders of `namespace` as `breakage`, or mends them (null). */
const breakBulk = async (
  breakage: Breakage | null,
  namespace: DurableObjectNamespace<BreakableEmbedder> = env.EMBEDDER
): Promise<void> => {
  await Promise.all(
    Array.from({ length: bulkEmbedders }, async (_, index) => {
      await namespace.getByName(`bulk-${index}`).breakAs(breakage);
    })
  );
};

/**
 * Embedders as core gives them: the bulk pool of `namespace`, running
 * `model`, every passage noted; each call first waits for `before`.
 */
const embeddersOf = (
  model: EmbedModel | null,
  namespace: DurableObjectNamespace<Embedder> = env.EMBEDDER,
  before?: () => Promise<void>
): Embedders => ({
  model,
  embed: async ({ texts, timeoutMs }) => {
    asked.push(...texts);
    await before?.();
    return await embedWithPool(namespace, texts, {
      timeoutMs,
      sharedThread: false,
    });
  },
});

/** The queue's clock across the file: only forward, as core's clock goes. */
const clock = { at: Date.now() };
const tick = async (embedders: Embedders, aheadMs = 0): Promise<void> => {
  clock.at = Math.max(clock.at, Date.now()) + aheadMs;
  await store().work(workRequest({ at: new Date(clock.at), embedders }));
};

/** A paragraph of its own, about 800 characters: one chunk. */
const paragraph = (topic: string, index: number): string =>
  `${topic} ${index}: ${`${topic} paragraph ${index} talks about invoice ${index} and its supplier. `.repeat(15)}`.trimEnd();

/** A text of `count` chunks about `topic`. */
const textOf = (topic: string, count: number): string =>
  Array.from({ length: count }, (_, index) => paragraph(topic, index)).join(
    "\n\n"
  );

/**
 * A group only `person` is in, and their reader: what each source here is
 * read by. Groups, never one person's alone, which the shared store keeps
 * nowhere.
 */
const groupOf = (person: string): string => `team:${person}`;
const readBy = (person: string): Access => ({
  kind: "audience",
  group: groupOf(person),
});

const add = async (
  source: string,
  text: string,
  access: Access
): Promise<number> => {
  const { version } = await store().addSource({
    source,
    change: crypto.randomUUID(),
    text,
    access,
  });
  return version;
};

/** What `person` finds by meaning for `text`, by `model`'s question embedder. */
const found = async (
  person: string,
  text: string,
  model: EmbedModel = int8,
  namespace: DurableObjectNamespace<Embedder> = env.EMBEDDER
) => {
  const { vector } = await questionEmbedder(namespace).embed(text);
  return await nearestIn(store(), {
    model: vectorModelNameOf(model),
    vector: [...vector],
    reader: { person, groups: [groupOf(person)] },
    limit: 50,
  });
};

/** Where what `person` finds by meaning for `text` is: source, version and position. */
const placesFound = async (
  person: string,
  text: string,
  model?: EmbedModel,
  namespace?: DurableObjectNamespace<Embedder>
): Promise<string[]> => {
  const chunks = await found(person, text, model, namespace);
  return chunks
    .map(({ source, version, position }) => `${source}@${version}#${position}`)
    .toSorted();
};

/** How far embedding has come in this test's store. */
const embeddingNow = async () => {
  const { embedding } = await store().workOverview();
  return embedding;
};

const placesOf = (source: string, version: number, count: number): string[] =>
  Array.from(
    { length: count },
    (_, position) => `${source}@${version}#${position}`
  ).toSorted();

/** Observe only vector traffic, allowing ordinary source and ledger I/O. */
const vectorTraffic = async () => {
  const calls: string[] = [];
  const real = env.BRAIN_OBJECTS;
  const bucket = {
    get: async (key: string) => {
      if (key.startsWith("vectors/")) {
        calls.push(`get ${key}`);
      }
      return await real.get(key);
    },
    put: async (key: string, value: ArrayBuffer | string) => {
      if (key.startsWith("vectors/")) {
        calls.push(`put ${key}`);
      }
      return await real.put(key, value);
    },
    head: async (key: string) => await real.head(key),
    list: async (options?: R2ListOptions) => await real.list(options),
    delete: async (keys: string | string[]) => {
      await real.delete(keys);
    },
  };
  await runInDurableObject(store(), (instance) => {
    Reflect.set(instance, "env", { ...env, BRAIN_OBJECTS: bucket });
  });
  return calls;
};

const codes = async () =>
  await runInDurableObject(store(), (_instance, state) =>
    state.storage.sql
      .exec(
        "SELECT bits, fine, inverse_length FROM vector_codes ORDER BY chunk"
      )
      .toArray()
  );

/** What a test of the rebuild compares of an overview. */
const counts = (overview: EmbeddingOverview) => ({
  embedded: overview.embedded,
  chunks: overview.chunks,
  parked: overview.parked,
  rebuilt: overview.rebuilt,
});

/** A promise the host's embedders wait on, and one that says they reached it. */
const gate = () => {
  const reached = Promise.withResolvers<true>();
  const open = Promise.withResolvers<true>();
  return {
    reached: reached.promise,
    open: () => {
      open.resolve(true);
    },
    before: async () => {
      reached.resolve(true);
      await open.promise;
    },
  };
};

/** A tick whose end is only noted: it resolves however the tick ends. */
const tickNoting = async (embedders: Embedders): Promise<string> => {
  try {
    await tick(embedders);
    return "ended";
  } catch {
    return "broken";
  }
};

const trapAsked = () =>
  asked.filter((passage) => passage.includes(poisonWord)).length;

const skillReader = { person: "anna", groups: [groupOf("anna")] };
const selection = {
  reader: skillReader,
  prefixes: ["skill:team:", "skill:company:", "skill:bundled:"],
  task: "estimates",
  held: [],
  overrides: [],
  shipped: ["budget"],
};

const writeSkill = async (
  source: string,
  description: string,
  person = "anna"
) =>
  await store().addInstructions({
    source,
    change: description,
    access: readBy(person),
    text: `---\nname: ${source.split(":").at(-1)}\ndescription: ${description}\n---\nPrivate instructions`,
  });

// Script only the model boundary. The query vector, model and floor
// are the same inputs the host supplies for passages.
const semanticHost = (model = int8): Embedders => ({
  model,
  embed: async ({ texts }) => {
    asked.push(...texts);
    return await Promise.resolve({
      kind: "vectors",
      model,
      results: texts.map((text) =>
        text.includes("Polaris") ? [0, 1] : [1, 0]
      ),
    });
  },
});
const memoryCounts = async () =>
  await runInDurableObject(store(), (_instance, state) =>
    state.storage.sql
      .exec(
        "SELECT (SELECT count(*) FROM memory_vector_codes) AS codes,(SELECT count(*) FROM memory_vector_blocks) AS blocks"
      )
      .one()
  );
const writeReports = async (
  person: string,
  statements: string[],
  validUntil?: Date
) =>
  await store().addMemories({
    change: crypto.randomUUID(),
    access: readBy(person),
    entities: [{ key: "c", kind: "customer", names: ["Example"] }],
    memories: statements.map((statement) => ({
      about: "c",
      type: "fact",
      statement,
      speaker: { kind: "internal", person },
      basis: { kind: "writer", writer: person },
      validUntil,
    })),
  });
const searchReports = (question: string, vector: number[]) => ({
  question,
  reader: skillReader,
  budget: { tokens: 2000 },
  meaning: { model: int8, vector, floor: 0.9 },
});

const sourcedPolicy = async () => {
  const statement = "A vacation policy";
  const source = "claim:policy/report";
  const version = await add(source, statement, readBy("anna"));
  await store().addMemories({
    change: "source",
    access: readBy("anna"),
    entities: [{ key: "c", kind: "customer", names: ["Helios"] }],
    memories: [
      {
        about: "c",
        statement,
        type: "fact",
        speaker: { kind: "outside" },
        basis: { kind: "source", source, version, quote: statement },
      },
    ],
  });
  return { statement, source };
};

const withholdPolicy = async (source: string) => {
  await runInDurableObject(store(), (instance) => {
    Reflect.set(instance, "sharedAccess", {
      prefixes: [{ prefix: "claim:" }],
      withheld: async () => await Promise.resolve(new Set([source])),
    });
  });
};

describe("embedding through the queue", () => {
  beforeAll(async () => {
    [int8, float] = await Promise.all([
      modelIdentity(int8Model),
      modelIdentity(floatModel),
    ]);
  });

  // Each test from empty storage: the shared store, the bucket and the
  // embedders' model files.
  beforeEach(async () => {
    await reset();
    await Promise.all([
      putTestModel(env.MODEL_FILES, int8Model),
      putTestModel(env.MODEL_FILES, floatModel),
    ]);
    asked.length = 0;
    await breakBulk(null);
  });

  it("finds statements by meaning across languages and keeps unreadable teams out of the scan", async () => {
    const traffic = await vectorTraffic();
    const policy = "Our vacation policy grants four weeks";
    const project = "Projekt Polaris";
    const {
      memories: [first = ""],
    } = await writeReports("anna", [policy, project]);
    await tick(semanticHost());
    const dutch = searchReports("verlofbeleid", [1, 0]);
    const original = await store().find(dutch);
    expect(original.memories.words).toStrictEqual([]);
    expect(original.memories.meaning).toMatchObject([{ id: first, score: 1 }]);
    const crossLanguage = await recallFrom(store(), dutch);
    const paraphrase = await recallFrom(
      store(),
      searchReports("rocket rollout", [0, 1])
    );
    const both = await recallFrom(
      store(),
      searchReports("Polaris launch", [0, 1])
    );
    expect({
      crossLanguage: crossLanguage.memories,
      paraphrase: paraphrase.memories,
      both: both.memories,
    }).toMatchObject({
      crossLanguage: [{ statement: policy, found: "meaning" }],
      paraphrase: [{ statement: project, found: "meaning" }],
      both: [{ statement: project }],
    });
    expect(traffic).toStrictEqual([]);
  });

  it("scans only readable blocks and tails and removes a writer's packed codes", async () => {
    await writeReports("anna", ["Vacation days"]);
    await tick(semanticHost());
    const dutch = searchReports("verlofbeleid", [1, 0]);
    const original = await store().find(dutch);
    const reads = await countRowsRead(store());
    const before = await reads(async () => await store().find(dutch));
    await writeReports(
      "bob",
      Array.from({ length: 80 }, (_, i) => `Hidden ${i}`)
    );
    await writeReports(
      "bob",
      Array.from({ length: 60 }, (_, i) => `Confidential ${i}`)
    );
    await tick(semanticHost());
    await expect(memoryCounts()).resolves.toStrictEqual({
      codes: 141,
      blocks: 1,
    });
    await expect(store().find(dutch)).resolves.toStrictEqual(original);
    await expect(
      reads(async () => await store().find(dutch))
    ).resolves.toBeLessThanOrEqual(before + 10);
    const bob = await store().find({
      ...dutch,
      reader: { person: "bob", groups: [groupOf("bob")] },
    });
    expect(bob.memories.meaning).toHaveLength(10);
    await store().eraseWriter({
      writer: "bob",
      reason: "deleted",
      change: "reset",
    });
    await tick(semanticHost());
    await expect(memoryCounts()).resolves.toStrictEqual({
      codes: 1,
      blocks: 0,
    });
  });

  it("reserves company statements through both semantic cuts and admits only close team hits", async () => {
    // All signs tie. The first 256 codes belong to the team, so a single
    // Hamming shortlist would never rescore even one company report.
    for (const prefix of ["one", "two", "three"]) {
      // oxlint-disable-next-line no-await-in-loop -- preserve packed row order
      await writeReports(
        "bob",
        Array.from({ length: 90 }, (_, i) => `Team ${prefix} ${i}`)
      );
    }
    const reports = Array.from({ length: 10 }, (_, i) => `Polaris ${i}`);
    await writeReports("anna", reports);
    await tick(semanticHost());
    await tick(semanticHost());
    const search = async (vector: number[], groups: string[]) =>
      await store().find({
        ...searchReports("verlofbeleid", vector),
        meaning: { model: int8, vector, floor: 0.35 },
        only: "memories",
        reader: { person: "anna", groups },
        companyGroups: skillReader.groups,
      });
    const both = [...skillReader.groups, groupOf("bob")];
    const weak = await search([0.45, 1], both);
    expect(
      weak.memories.meaning.map((hit) => hit.statement).toSorted()
    ).toStrictEqual(reports);
    expect(weak.restrictedMemories).toBeUndefined();
    const close = await search([1, 0.45], both);
    expect(close.restrictedMemories?.size).toBe(10);
    const open = await search([1, 0.45], skillReader.groups);
    expect(open.memories.meaning).toHaveLength(10);
    expect(
      close.memories.meaning.filter(
        (hit) => close.restrictedMemories?.has(hit.id) !== true
      )
    ).toStrictEqual(open.memories.meaning);
  });

  it("finds a live tail after a full shortlist of expired reports", async () => {
    const ended = new Date("2020-05-01");
    for (const prefix of ["old", "older", "oldest"]) {
      // oxlint-disable-next-line no-await-in-loop -- preserve packed row order
      await writeReports(
        "anna",
        Array.from({ length: 90 }, (_, i) => `${prefix} policy ${i}`),
        ended
      );
    }
    await writeReports("anna", ["Current policy"]);
    await tick(semanticHost());
    await tick(semanticHost());
    await expect(memoryCounts()).resolves.toStrictEqual({
      codes: 271,
      blocks: 2,
    });
    const pack = await recallFrom(
      store(),
      searchReports("verlofbeleid", [1, 0])
    );
    expect(pack.memories).toMatchObject([
      { statement: "Current policy", found: "meaning" },
    ]);
  });

  it("refills a memory shortlist occupied by denied reports below the cosine floor", async () => {
    const source = "claim:policy/report";
    const access = readBy("anna");
    const version = await add(source, "Vacation", access);
    for (const prefix of ["first", "second", "third"]) {
      // oxlint-disable-next-line no-await-in-loop -- put the live tail after both packed blocks
      await store().addMemories({
        change: prefix,
        access,
        entities: [{ key: "c", kind: "customer", names: ["Helios"] }],
        memories: Array.from({ length: 90 }, (_, i) => ({
          about: "c",
          type: "fact" as const,
          statement: `Vacation ${prefix} ${i}`,
          speaker: { kind: "outside" as const },
          basis: {
            kind: "source" as const,
            source,
            version,
            quote: "Vacation",
          },
        })),
      });
    }
    const statement = "Current policy";
    await writeReports("anna", [statement]);
    // The same sign bits tie all reports. Only the tail passes the floor.
    const host: Embedders = {
      model: int8,
      embed: async ({ texts }) =>
        await Promise.resolve({
          kind: "vectors",
          model: int8,
          results: texts.map((text) =>
            text === statement ? [1, 0] : [0.1, -1]
          ),
        }),
    };
    await tick(host);
    await tick(host);
    const query = {
      ...searchReports("verlofbeleid", [1, 0]),
      only: "memories" as const,
    };
    const full = await store().find(query);
    expect(full.memories.meaning).toStrictEqual([]);
    await withholdPolicy(source);
    const visible = await store().find(query);
    expect(visible.memories.meaning).toMatchObject([{ statement }]);
  });

  it("deletes statement codes on retirement and person erasure", async () => {
    const {
      memories: [first = ""],
    } = await writeReports("anna", ["Vacation days", "Projekt Polaris"]);
    const before = await store().accessEpoch(skillReader);
    await tick(semanticHost());
    await expect(store().accessEpoch(skillReader)).resolves.toBe(before);
    await store().retireMemory({
      memory: first,
      writer: "anna",
      reader: skillReader,
      change: "retire",
    });
    await expect(store().accessEpoch(skillReader)).resolves.not.toBe(before);
    const remaining = await store().find(searchReports("verlofbeleid", [1, 0]));
    expect(remaining.memories.meaning).toStrictEqual([]);
    await expect(memoryCounts()).resolves.toStrictEqual({
      codes: 1,
      blocks: 0,
    });
    await store().erasePersonShared({
      person: "anna",
      reason: "person_erased",
      identifiers: [],
    });
    await tick(semanticHost());
    await expect(memoryCounts()).resolves.toStrictEqual({
      codes: 0,
      blocks: 0,
    });
  });

  it("embeds the same words independently for two teams and retires only the writer's copy", async () => {
    const statement = "Our vacation policy";
    const {
      memories: [memory = ""],
    } = await writeReports("anna", [statement]);
    await tick(semanticHost());
    asked.length = 0;
    await writeReports("bob", [statement]);
    await tick(semanticHost());
    expect(asked).toStrictEqual([statement]);
    await store().retireWritten({ memory, writer: "anna", change: "withdraw" });
    await expect(memoryCounts()).resolves.toStrictEqual({
      codes: 1,
      blocks: 0,
    });
    const pack = await recallFrom(
      store(),
      searchReports("verlofbeleid", [1, 0])
    );
    expect(pack.memories).toStrictEqual([]);
  });

  it("keeps a retirement that lands during embedding", async () => {
    const {
      memories: [memory = ""],
    } = await writeReports("anna", ["Vacation days"]);
    const barrier = gate();
    const pending = tick(embeddersOf(int8, env.EMBEDDER, barrier.before));
    await barrier.reached;
    try {
      await store().retireMemory({
        memory,
        writer: "anna",
        reader: skillReader,
        change: "retire",
      });
    } finally {
      barrier.open();
      await pending;
    }
    await expect(memoryCounts()).resolves.toStrictEqual({
      codes: 0,
      blocks: 0,
    });
  });

  it("excludes denied keys and groups before ranking", async () => {
    const { source } = await sourcedPolicy();
    await tick(semanticHost());
    const query = {
      ...searchReports("verlofbeleid", [1, 0]),
      checked: ["claim:"],
    };
    const finding = await store().find(query);
    expect(finding.memories.meaning).toMatchObject([{ source: { source } }]);
    const deniedBy = async (key: string) => {
      await runInDurableObject(store(), (instance) => {
        Reflect.set(instance, "sharedAccess", {
          prefixes: [{ prefix: "claim:", grouped: key.endsWith("/") }],
          withheld: async () => await Promise.resolve(new Set([key])),
        });
      });
      const denied = await store().find(query);
      return denied.memories.meaning;
    };
    await expect(deniedBy(source)).resolves.toStrictEqual([]);
    await expect(deniedBy("claim:policy/")).resolves.toStrictEqual([]);
  });

  it("finds statements by meaning for quoted common words in a memories-only search", async () => {
    const statement = "A question of existence";
    await writeReports("anna", [statement]);
    await tick(semanticHost());
    const pack = await recallFrom(store(), {
      ...searchReports('"to be or not to be"', [1, 0]),
      only: "memories",
    });
    expect(pack.memories).toMatchObject([{ statement, found: "meaning" }]);
  });

  it.each(["words", "meaning", "entities"])(
    "checks access before memories-only recall by %s",
    async (way) => {
      const { source } = await sourcedPolicy();
      await tick(semanticHost());
      const request = {
        ...(way === "meaning"
          ? searchReports("verlofbeleid", [1, 0])
          : {
              question: way === "words" ? "vacation" : "Helios",
              reader: skillReader,
              budget: { tokens: 2000 },
            }),
        only: "memories" as const,
      };
      const initial = await recallFrom(store(), request);
      expect(initial.memories).toMatchObject([{ found: way }]);
      await withholdPolicy(source);
      const denied = await recallFrom(store(), request);
      expect(denied.memories).toStrictEqual([]);
      const finding = await store().find(request);
      expect(finding.subjects).toStrictEqual([]);
      expect(finding.memories).toMatchObject({
        words: [],
        meaning: [],
        entities: [],
        rivals: [],
      });
    }
  );

  it("makes successful statements searchable before retrying a partial batch", async () => {
    const statements = ["Vacation rules", "Leave policy", "Projekt Polaris"];
    await writeReports("anna", statements);
    await tick({
      model: int8,
      embed: async () =>
        await Promise.resolve({
          kind: "vectors",
          model: int8,
          results: [[1, 0], null, [0, 1]],
        }),
    });
    const policy = await store().find(searchReports("verlofbeleid", [1, 0]));
    const project = await store().find(searchReports("rocket rollout", [0, 1]));
    expect(policy.memories.meaning).toMatchObject([
      { statement: "Vacation rules" },
    ]);
    expect(project.memories.meaning).toMatchObject([
      { statement: "Projekt Polaris" },
    ]);
    await tick(semanticHost(), 120_000);
    expect(asked).toStrictEqual(["Leave policy"]);
    await expect(memoryCounts()).resolves.toMatchObject({ codes: 3 });
  });

  it("embeds later batches while a withheld statement waits for access", async () => {
    const { source } = await sourcedPolicy();
    const neighbours = Array.from(
      { length: embedBatch + 2 },
      (_, i) => `Polaris ${i}`
    );
    await writeReports("anna", neighbours);
    await withholdPolicy(source);
    await tick(semanticHost());
    await tick(semanticHost());
    await expect(memoryCounts()).resolves.toMatchObject({
      codes: neighbours.length,
    });
    await runInDurableObject(store(), (instance) => {
      Reflect.deleteProperty(instance, "sharedAccess");
    });
    await tick(semanticHost(), 120_000);
    const retried = await store().find(searchReports("verlofbeleid", [1, 0]));
    expect(retried.memories.meaning).toMatchObject([{ source: { source } }]);
  });

  it("retires the old model after rebuilding around a permanently parked statement", async () => {
    await add("doc", "A short passage", readBy("anna"));
    await writeReports("anna", ["Polaris"]);
    await tick(semanticHost());
    await tick(semanticHost());
    const { source } = await sourcedPolicy();
    await withholdPolicy(source);
    for (
      let attempt = 0;
      attempt <= workAttemptsMax * workParksMax;
      attempt += 1
    ) {
      // oxlint-disable-next-line no-await-in-loop -- drive the real queue through each backoff and park
      await tick(semanticHost(), workParkedMs + 1);
    }
    const { parked } = await store().workOverview();
    expect(parked).toContainEqual(
      expect.objectContaining({ kind: "memory.embed", final: true })
    );
    await writeReports("anna", ["Another statement"]);
    await store().reembed();
    await tick(semanticHost(float));
    await tick(semanticHost(float));
    await tick(semanticHost(float));
    await expect(embeddingNow()).resolves.toMatchObject({ rebuilt: true });
    const models = await runInDurableObject(store(), (_instance, state) =>
      state.storage.sql
        .exec(`SELECT name,
      (SELECT count(*) FROM vector_codes WHERE model=m.id) AS passages,
      (SELECT count(*) FROM memory_vector_codes WHERE model=m.id) AS memories
      FROM vector_models m`)
        .toArray()
    );
    expect(models).toStrictEqual([
      { name: vectorModelNameOf(float), passages: 2, memories: 2 },
    ]);
  });

  it("keeps the previous model until every page of statements has been embedded", async () => {
    await add("doc", "A short passage", readBy("anna"));
    await Promise.all(
      [100, 100, 50].map(
        async (count, batch) =>
          await writeReports(
            "anna",
            Array.from({ length: count }, (_, i) => `Statement ${batch} ${i}`)
          )
      )
    );
    const codesOf = async (model: EmbedModel) =>
      await runInDurableObject(store(), (_instance, state) =>
        state.storage.sql
          .exec(
            `SELECT (SELECT count(*) FROM memory_vector_codes WHERE model=m.id) AS codes,
           (SELECT count(*) FROM memory_vector_blocks WHERE model=m.id) AS blocks
           FROM vector_models m WHERE name=?`,
            vectorModelNameOf(model)
          )
          .toArray()
          .at(0)
      );
    const finish = async (model: EmbedModel, remaining = 20): Promise<void> => {
      if (remaining === 0) {
        throw new Error("Embedding did not settle");
      }
      await tick(semanticHost(model), 120_000);
      const overview = await embeddingNow();
      if (!overview.rebuilt) {
        await finish(model, remaining - 1);
      }
    };
    const complete = { codes: 250, blocks: 1 };
    await finish(int8);
    await expect(codesOf(int8)).resolves.toStrictEqual(complete);
    await store().reembed();
    await tick(semanticHost(float));
    await expect(codesOf(int8)).resolves.toStrictEqual(complete);
    const unavailable: Embedders = {
      model: float,
      embed: async () => await Promise.resolve({ kind: "unavailable" }),
    };
    await tick(unavailable);
    await tick(unavailable);
    await expect(codesOf(int8)).resolves.toStrictEqual(complete);
    await expect(embeddingNow()).resolves.toMatchObject({ rebuilt: false });
    await finish(float);
    expect([await codesOf(float), await codesOf(int8)]).toStrictEqual([
      complete,
      undefined,
    ]);
  });

  it("reuses statement codes within a reader set and removes them with their source", async () => {
    const { statement, source } = await sourcedPolicy();
    await tick(semanticHost());
    asked.length = 0;
    await writeReports("anna", [statement]);
    await tick(semanticHost());
    expect(asked).toStrictEqual([]);
    const query = searchReports("verlofbeleid", [1, 0]);
    const all = await store().find(query);
    expect(all.memories.meaning).toHaveLength(2);
    await store().eraseSource({ source, reason: "deleted" });
    const erased = await store().find(query);
    expect(erased.memories.meaning).toMatchObject([{ writer: "anna" }]);
    await tick(semanticHost());
    await expect(memoryCounts()).resolves.toStrictEqual({
      codes: 1,
      blocks: 0,
    });
  });

  it("lists and selects current overrides from the first read after migration while the queue is paused", async () => {
    const own = env.BRAIN_STORE.getByName("person:anna");
    await writeSkill("skill:bundled:budget", "Review estimates");
    await writeSkill("skill:company:budget", "Initial estimates");
    await writeSkill("skill:company:budget", "Revised estimates");
    await writeSkill("skill:team:finance:budget", "Team estimates");
    await own.addInstructions({
      source: "skill:person:budget",
      change: "personal",
      access: { kind: "owner", person: "anna" },
      text: "---\nname: budget\ndescription: Personal forecasts\n---\nPrivate instructions",
    });
    const migrate = async (target: ReturnType<typeof store>) => {
      await runInDurableObject(target, (_instance, state) => {
        const { sql } = state.storage;
        state.storage.transactionSync(() => {
          // Leave one waiting key in place to exercise migration with concurrent work.
          sql.exec(
            "DELETE FROM work_items WHERE key <> 'skill:bundled:budget'"
          );
          sql.exec(
            "INSERT OR REPLACE INTO work_model_bucket VALUES (1, 0, 0, ?, 0, 'account')",
            Number.MAX_SAFE_INTEGER
          );
          sql.exec("DROP TABLE skill_cards");
          sql.exec("ALTER TABLE word_index DROP COLUMN skill_cursor");
          sql.exec("DROP TABLE skill_words");
          for (const statement of migrations.migrations.m0040.split(
            "--> statement-breakpoint"
          )) {
            sql.exec(statement);
          }
        });
      });
    };
    await Promise.all([migrate(store()), migrate(own)]);
    const shared = await store().selectSkillCards(selection);
    expect(shared.skills).toMatchObject([
      { source: "skill:team:finance:budget", score: 1 },
    ]);
    const page = await store().listSkillCards({
      reader: skillReader,
      prefixes: selection.prefixes,
    });
    expect(page.skills.map(({ summary }) => summary).toSorted()).toStrictEqual([
      "Review estimates",
      "Revised estimates",
      "Team estimates",
    ]);
    const person = { ...selection, prefixes: ["skill:person:"] };
    const personal = await own.listSkillCards({
      reader: skillReader,
      prefixes: person.prefixes,
    });
    expect(personal.skills).toMatchObject([
      { title: "budget", summary: "Personal forecasts" },
    ]);
    const { overrides, skills } = await own.selectSkillCards(person);
    const suppressed = await store().selectSkillCards({
      ...selection,
      overrides,
    });
    const forecasts = await own.selectSkillCards({
      ...person,
      task: "forecasts",
    });
    expect({
      skills,
      overrides,
      shared: suppressed.skills,
      personal: forecasts.skills,
    }).toMatchObject({
      skills: [],
      overrides: ["budget"],
      shared: [],
      personal: [{ source: "skill:person:budget", score: 1 }],
    });
  });

  it("retries skipped skill vectors and recreates missing cards on re-embed", async () => {
    await writeSkill("skill:company:budget", "Review estimates");
    const search = async () => {
      const result = await store().selectSkillCards({
        ...selection,
        task: "forecast",
        meaning: { model: int8, vector: [1, 0], floor: 0.8 },
      });
      return result.skills;
    };
    await tick({
      model: int8,
      embed: async () =>
        await Promise.resolve({
          kind: "vectors",
          model: int8,
          results: ["unembeddable"],
        }),
    });
    await expect(search()).resolves.toStrictEqual([]);
    const recover = async () => {
      await store().reembed();
      await tick({
        model: int8,
        embed: async () =>
          await Promise.resolve({
            kind: "vectors",
            model: int8,
            results: [[1, 0]],
          }),
      });
      await expect(search()).resolves.toMatchObject([
        { title: "budget", score: 1 },
      ]);
    };
    await recover();
    await runInDurableObject(store(), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM skill_cards");
    });
    await recover();
  });

  it("rebuilds indexed skill words from card metadata", async () => {
    await writeSkill("skill:company:budget", "Review estimates");
    await runInDurableObject(store(), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM skill_words");
    });
    const before = await store().selectSkillCards(selection);
    expect(before.skills).toStrictEqual([]);
    await store().rebuildWords();
    await tick(embeddersOf(null));
    const after = await store().selectSkillCards(selection);
    expect(after.skills).toMatchObject([{ title: "budget", score: 1 }]);
  });

  it("keeps a team's scores and order independent of another team's vocabulary", async () => {
    await writeSkill("skill:team:finance:budget", "Review estimates");
    await writeSkill("skill:team:finance:ledger", "Review expenses");
    const task = "review estimates";
    const search = async () => {
      const { skills } = await store().selectSkillCards({ ...selection, task });
      return skills.map(({ title, score }) => ({ title, score }));
    };
    const before = await search();
    await writeSkill("skill:team:sales:budget", "Review estimates", "bert");
    await writeSkill("skill:team:sales:quotes", "Review estimates", "bert");
    expect(before).toStrictEqual([
      { title: "budget", score: 2 },
      { title: "ledger", score: 1 },
    ]);
    await expect(search()).resolves.toStrictEqual(before);
  });

  it.each(["erase", "remove"])(
    "clears the skill word index and shadow rows on %s",
    async (action) => {
      const source = "skill:company:budget";
      await writeSkill(source, "Review estimates");
      const before = await store().selectSkillCards(selection);
      expect(before.skills).toHaveLength(1);
      await (action === "erase"
        ? store().eraseSource({ source, reason: "deleted" })
        : store().removeSources({ sources: [source] }));
      // FTS5 reserves data rows 1 and 10 for averages and the index structure.
      const rows = await runInDurableObject(store(), (_instance, state) =>
        state.storage.sql
          .exec(`SELECT
       (SELECT count(*) FROM skill_words) AS words,
       (SELECT count(*) FROM skill_words_content) AS content,
       (SELECT count(*) FROM skill_words_docsize) AS sizes,
       (SELECT count(*) FROM skill_words_idx) AS segments,
       (SELECT count(*) FROM skill_words_data WHERE id NOT IN (1,10)) AS blocks`)
          .one()
      );
      expect(rows).toStrictEqual({
        words: 0,
        content: 0,
        sizes: 0,
        segments: 0,
        blocks: 0,
      });
    }
  );

  it("matches skill metadata by meaning only for its audience and current version", async () => {
    const source = "skill:team:finance:ledger";
    const write = async (trigger: string) =>
      await store().addInstructions({
        source,
        change: trigger,
        access: readBy("anna"),
        text: `---\nname: ledger\ndescription: Check outstanding invoices.\ntriggers: [${trigger}]\n---\nPrivate instructions`,
      });
    const search = async (person: string, task: string, model = int8) => {
      const page = await store().selectSkillCards({
        held: [],
        overrides: [],
        shipped: [],
        reader: { person, groups: [groupOf(person)] },
        prefixes: ["skill:"],
        task,
        meaning: { model, vector: [1, 0], floor: 0.8 },
      });
      return page.skills
        .filter((card) => card.score > 0)
        .map((card) => card.version);
    };
    await write("collections");
    await tick({
      model: int8,
      embed: async ({ texts }) => {
        asked.push(...texts);
        return await Promise.resolve({
          kind: "vectors",
          model: int8,
          results: [[1, 0]],
        });
      },
    });
    expect({
      asked,
      semantic: await search("anna", "overdue bills"),
      hidden: await search("bert", "ledger"),
      differentBuild: await search("anna", "overdue bills", float),
    }).toStrictEqual({
      asked: ["ledger\nCheck outstanding invoices.\ncollections"],
      semantic: [1],
      hidden: [],
      differentBuild: [],
    });
    await write("payroll");
    await expect(search("anna", "collections")).resolves.toStrictEqual([]);
    await expect(search("anna", "payroll")).resolves.toStrictEqual([2]);
    await store().removeSources({ sources: [source] });
    await expect(search("anna", "payroll")).resolves.toStrictEqual([]);
  });

  it("finds a body by its parent heading and embeds identical bodies under distinct paths", async () => {
    const body = "Local transport ".repeat(90).trim();
    const insert = async (name: string) => {
      await add(name, `# ${name}\n\n## Freight\n\n${body}`, readBy("anna"));
      await tick(embeddersOf(int8));
    };
    await insert("Rotterdam");
    await insert("Utrecht");
    const inputs = ["Rotterdam", "Utrecht"].map(
      (name) => `[${name} > Freight]\n${body}`
    );
    expect(asked.filter((text) => text.endsWith(body))).toStrictEqual(inputs);
    await expect(placesFound("anna", "Freight")).resolves.toStrictEqual(
      expect.arrayContaining(["Rotterdam@1#1", "Utrecht@1#1"])
    );

    await store().rebuildWords();
    await tick(embeddersOf(int8));
    const { items } = await recallFrom(store(), {
      question: '"Rotterdam"',
      reader: { person: "anna", groups: [groupOf("anna")] },
      budget: { tokens: 4000 },
    });
    expect(
      items.find(
        ({ position, source }) => position === 1 && source === "Rotterdam"
      )
    ).toMatchObject({ text: body, found: "words", whole: true });
  });

  it("embeds a source's chunks in batches, every chunk once, found only by its readers", async () => {
    const chunks = embedBatch + 4;
    const text = textOf("Rotterdam", chunks);
    const version = await add("doc", text, readBy("anna"));

    await tick(embeddersOf(int8));
    // The rebuild a first model starts is marked done at the next tick.
    await tick(embeddersOf(int8));

    const { embedding } = await store().workOverview();
    const [nearest] = await found("anna", paragraph("Rotterdam", 3));
    expect({
      anna: await placesFound("anna", paragraph("Rotterdam", 3)),
      nearest: nearest?.position,
      bert: await placesFound("bert", paragraph("Rotterdam", 3)),
      passagesEmbedded: asked.length,
      embedding,
    }).toStrictEqual({
      anna: placesOf("doc", version, chunks),
      nearest: 3,
      bert: [],
      passagesEmbedded: chunks,
      embedding: {
        model: vectorModelNameOf(int8),
        chunks,
        embedded: chunks,
        unembeddable: 0,
        parked: 0,
        rebuilt: true,
      },
    });
  });

  it("reads a bounded number of rows on a quiet tick as the current build gains passages", async () => {
    const embedders = embeddersOf(int8);
    await breakBulk("trap");
    const rowsReadBy = await countRowsRead(store());
    const quietTick = async (count: number) => {
      const text = Array.from({ length: count }, (_, index) =>
        index % 2 === 0
          ? paragraph("Venlo", index)
          : `${paragraph("Venlo", index)} ${poisonWord}`
      ).join("\n\n");
      await add("doc", text, readBy("anna"));
      await tick(embedders);
      await tick(embedders);
      await expect(embeddingNow()).resolves.toMatchObject({
        embedded: count / 2,
        unembeddable: count / 2,
        rebuilt: true,
      });
      return await rowsReadBy(async () => {
        await tick(embedders);
      });
    };
    const few = await quietTick(4);
    const many = await quietTick(64);
    // Half embedded and half passed over. Scanning either table for
    // replaced builds would read at least 30 more rows on the larger tick.
    expect(Math.min(few, many)).toBeGreaterThan(0);
    expect(many - few).toBeLessThanOrEqual(3);
  });

  it("copies identical codes across sources without calling the embedder again or accessing vector objects", async () => {
    const calls = await vectorTraffic();
    const count = embedBatch + 4;
    const text = textOf("Utrecht", count);
    await add("first", text, readBy("anna"));
    await tick(embeddersOf(int8));
    const first = await codes();
    expect([first.length, asked.length]).toStrictEqual([count, count]);
    asked.length = 0;
    const version = await add("second", text, readBy("bert"));
    await tick(embeddersOf(int8));
    await tick(embeddersOf(int8));
    await expect(codes()).resolves.toStrictEqual([...first, ...first]);
    const question = paragraph("Utrecht", 1);
    const recipient = await found("bert", question);
    await expect(placesFound("bert", question)).resolves.toStrictEqual(
      placesOf("second", version, count)
    );
    await store().eraseSource({ source: "first", reason: "deleted" });
    await tick(embeddersOf(int8));
    expect({
      codes: await codes(),
      bert: await found("bert", question),
      anna: await found("anna", question),
      asked,
      calls,
    }).toStrictEqual({
      codes: first,
      bert: recipient,
      anna: [],
      asked: [],
      calls: [],
    });
  });

  it("packs only the active build during a model upgrade", async () => {
    await add("doc", textOf("Leiden", embedBatch), readBy("anna"));
    await tick(embeddersOf(int8));
    await runInDurableObject(store(), (_instance, { storage }) => {
      storage.sql.exec("CREATE TABLE packed_models (name TEXT)");
      storage.sql
        .exec(`CREATE TRIGGER record_pack AFTER INSERT ON vector_blocks BEGIN
        INSERT INTO packed_models SELECT name FROM vector_models WHERE id = NEW.model;
      END`);
    });
    const upgrade = embeddersOf(float, env.OTHER_EMBEDDER);
    await tick(upgrade);
    await tick(upgrade);
    const packed = await runInDurableObject(store(), (_instance, { storage }) =>
      storage.sql.exec("SELECT name FROM packed_models").toArray()
    );
    expect(packed).toStrictEqual([{ name: vectorModelNameOf(float) }]);
  });

  it("uses a build's fixed centre for binary codes and keeps the original direction for scoring", async () => {
    const centre = [0.6, -0.5];
    const model = await modelIdentity({ ...int8Model, centre });
    expect(model.build).not.toBe(int8.build);
    await expect(
      modelIdentity({ ...int8Model, centre })
    ).resolves.toStrictEqual(model);
    await add("doc", "One passage", readBy("anna"));
    await tick({
      model,
      centre,
      embed: async () => {
        await Promise.resolve();
        return { kind: "vectors", model, results: [[0.5, -0.25]] };
      },
    });
    const [code] = await codes();
    expect(code?.bits).toStrictEqual(Uint32Array.of(2).buffer);
    expect(code?.fine).toStrictEqual(Int8Array.of(127, -63).buffer);
  });

  it("finds a source by meaning only for its new readers once its readers change, those taken off finding nothing from the moment of the change", async () => {
    const text = textOf("Delft", 2);
    await add("doc", text, readBy("anna"));
    await tick(embeddersOf(int8));
    const before = await placesFound("anna", paragraph("Delft", 0));

    const version = await add("doc", text, readBy("bert"));
    const rightAfter = {
      anna: await placesFound("anna", paragraph("Delft", 0)),
      bert: await placesFound("bert", paragraph("Delft", 0)),
    };
    await tick(embeddersOf(int8));

    expect({
      before: before.length,
      rightAfter,
      anna: await placesFound("anna", paragraph("Delft", 0)),
      bert: await placesFound("bert", paragraph("Delft", 0)),
      // The last live copy went with the previous version.
      passagesEmbedded: asked.length,
    }).toStrictEqual({
      before: 2,
      rightAfter: { anna: [], bert: [] },
      anna: [],
      bert: placesOf("doc", version, 2),
      passagesEmbedded: 4,
    });
  });

  it("embeds only the newest version when one arrives while a batch is under way", async () => {
    await add("doc", textOf("Gouda", 3), readBy("anna"));
    const held = gate();
    const embedders = embeddersOf(int8, env.EMBEDDER, held.before);
    const ticking = tickNoting(embedders);
    await held.reached;

    const version = await add("doc", textOf("Leiden", 2), readBy("anna"));
    held.open();
    const ticked = await ticking;
    await tick(embeddersOf(int8));
    const byOld = await found("anna", paragraph("Gouda", 0));

    expect({
      ticked,
      oldAtOne: byOld.some(({ score }) => score > 0.9999),
      anna: await placesFound("anna", paragraph("Leiden", 0)),
      embedding: await embeddingNow(),
    }).toStrictEqual({
      ticked: "ended",
      oldAtOne: false,
      anna: placesOf("doc", version, 2),
      embedding: {
        model: vectorModelNameOf(int8),
        chunks: 2,
        embedded: 2,
        unembeddable: 0,
        parked: 0,
        rebuilt: true,
      },
    });
  });

  it("embeds a batch again after the store was killed in the middle of it, each chunk once", async () => {
    const chunks = 5;
    const version = await add("doc", textOf("Breda", chunks), readBy("anna"));
    const held = gate();
    const ticking = tickNoting(embeddersOf(int8, env.EMBEDDER, held.before));
    await held.reached;

    // The abort breaks the call that made it too.
    await expect(
      runInDurableObject(store(), (_instance, state) => {
        state.abort("Killed by the test");
      })
    ).rejects.toThrow("Killed by the test");
    held.open();
    const killed = await ticking;
    await tick(embeddersOf(int8));
    await tick(embeddersOf(int8));

    const { embedding, parkedCount } = await store().workOverview();
    expect({
      killed,
      anna: await placesFound("anna", paragraph("Breda", 2)),
      embedding,
      parkedCount,
    }).toStrictEqual({
      killed: "broken",
      anna: placesOf("doc", version, chunks),
      embedding: {
        model: vectorModelNameOf(int8),
        chunks,
        embedded: chunks,
        unembeddable: 0,
        parked: 0,
        rebuilt: true,
      },
      parkedCount: 0,
    });
  });

  it("fails an item no embedder answers, writing nothing and saying nothing of its passages, and embeds it once they answer again", async () => {
    const marker = `marker${crypto.randomUUID().replaceAll("-", "")}`;
    const version = await add(
      "doc",
      `${paragraph("Zwolle", 0)} ${marker}`,
      readBy("anna")
    );
    await breakBulk("crash");

    await tick(embeddersOf(int8));
    const broken = await store().workOverview();
    await breakBulk(null);
    // Past the item's first backoff.
    await tick(embeddersOf(int8), 2 * 60_000);

    expect({
      brokenEmbedded: broken.embedding.embedded,
      brokenWaiting: broken.waiting.map(({ kind, count }) => ({
        kind,
        count,
      })),
      marked: JSON.stringify(broken).includes(marker),
      anna: await placesFound("anna", paragraph("Zwolle", 0)),
    }).toStrictEqual({
      brokenEmbedded: 0,
      brokenWaiting: [{ kind: "embed", count: 1 }],
      marked: false,
      anna: placesOf("doc", version, 1),
    });
  });

  it("writes nothing the embedders give that isn't the host's model's, and parks the item with its code", async () => {
    await add("doc", textOf("Hoorn", 2), readBy("anna"));
    // Embedders that say they run the int8 model but run the float one.
    const wrong = embeddersOf(int8, env.OTHER_EMBEDDER);

    for (let attempt = 0; attempt < workAttemptsMax; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- past each backoff, one tick at a time
      await tick(wrong, 60 * 60_000);
    }

    const { embedding, parked } = await store().workOverview();
    expect({
      embedded: embedding.embedded,
      parked: parked.map(({ kind, error, message }) => ({
        kind,
        error,
        message,
      })),
    }).toStrictEqual({
      embedded: 0,
      parked: [
        {
          kind: "embed",
          error: "embedder_unavailable",
          message: "The embedder gave no vectors for it.",
        },
      ],
    });
  });

  it.each([
    ["of zeros", [0, 0]],
    ["with no number in it", [1, Number.NaN]],
    ["with an endless number in it", [1, Number.POSITIVE_INFINITY]],
  ])("writes nothing of a vector %s", async (_name, vector) => {
    await add("doc", textOf("Edam", 1), readBy("anna"));
    let calls = 0;
    await tick({
      model: int8,
      embed: async ({ texts }) => {
        calls += 1;
        return await Promise.resolve({
          kind: "vectors",
          model: int8,
          results: texts.map(() => vector),
        });
      },
    });

    const { embedding, waiting } = await store().workOverview();
    expect({
      calls,
      embedded: embedding.embedded,
      waiting: waiting.map(({ kind, count }) => ({ kind, count })),
    }).toStrictEqual({
      calls: 1,
      embedded: 0,
      waiting: [{ kind: "embed", count: 1 }],
    });
  });

  it("puts back what parked when staff re-embed, and embeds it", async () => {
    const version = await add("doc", textOf("Assen", 2), readBy("anna"));
    await breakBulk("crash");
    for (let attempt = 0; attempt < workAttemptsMax; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- past each backoff, one tick at a time
      await tick(embeddersOf(int8), 60 * 60_000);
    }
    const { parkedCount: parked } = await store().workOverview();
    await breakBulk(null);

    await store().reembed();
    await tick(embeddersOf(int8));

    const overview = await store().workOverview();
    expect({
      parked,
      parkedAfter: overview.parkedCount,
      anna: await placesFound("anna", paragraph("Assen", 1)),
    }).toStrictEqual({
      parked: 1,
      parkedAfter: 0,
      anna: placesOf("doc", version, 2),
    });
  });

  it("embeds nothing while the host runs no model, says so, and embeds everything once one arrives", async () => {
    const version = await add("doc", textOf("Emmen", 3), readBy("anna"));

    await tick(embeddersOf(null));
    const without = await store().workOverview();
    await tick(embeddersOf(int8));

    expect({
      without: without.embedding,
      waiting: without.waiting,
      asked: asked.length,
      anna: await placesFound("anna", paragraph("Emmen", 2)),
    }).toStrictEqual({
      without: {
        model: null,
        chunks: 3,
        embedded: 0,
        unembeddable: 0,
        parked: 0,
        rebuilt: false,
      },
      waiting: [],
      asked: 3,
      anna: placesOf("doc", version, 3),
    });
  });

  it("after a change of model, keeps recall by words answering, finds by the new build once the rebuild is over, and removes the old build's vectors", async () => {
    const version = await add("doc", textOf("Haarlem", 3), readBy("anna"));
    await tick(embeddersOf(int8));
    const held = gate();
    const ticking = tickNoting(
      embeddersOf(float, env.OTHER_EMBEDDER, held.before)
    );
    await held.reached;

    const { items: byWords } = await recallFrom(store(), {
      question: "Haarlem supplier",
      reader: { person: "anna", groups: [groupOf("anna")] },
      budget: { tokens: 4000 },
    });
    const during = {
      embedding: await embeddingNow(),
      words: byWords.length,
      newBuild: await placesFound(
        "anna",
        paragraph("Haarlem", 0),
        float,
        env.OTHER_EMBEDDER
      ),
    };
    held.open();
    const ticked = await ticking;
    // The rebuild marked done, and the old build's codes removed.
    await tick(embeddersOf(float, env.OTHER_EMBEDDER));
    expect({
      during,
      ticked,
      after: await embeddingNow(),
      newBuild: await placesFound(
        "anna",
        paragraph("Haarlem", 0),
        float,
        env.OTHER_EMBEDDER
      ),
      oldBuild: await placesFound("anna", paragraph("Haarlem", 0)),
    }).toStrictEqual({
      during: {
        embedding: {
          model: vectorModelNameOf(float),
          chunks: 3,
          embedded: 0,
          unembeddable: 0,
          parked: 0,
          rebuilt: false,
        },
        words: 3,
        newBuild: [],
      },
      ticked: "ended",
      after: {
        model: vectorModelNameOf(float),
        chunks: 3,
        embedded: 3,
        unembeddable: 0,
        parked: 0,
        rebuilt: true,
      },
      newBuild: placesOf("doc", version, 3),
      oldBuild: [],
    });
  });

  it("passes over at once a passage the model fails on, embedding its neighbours, counts it, and tries it again on a re-embed and on a new build", async () => {
    const chunks = 6;
    const trapped = 3;
    const text = Array.from({ length: chunks }, (_, index) =>
      index === trapped
        ? `${paragraph("Venlo", index)} ${poisonWord}`
        : paragraph("Venlo", index)
    ).join("\n\n");
    const version = await add("doc", text, readBy("anna"));
    await breakBulk("trap");

    await tick(embeddersOf(int8));
    await tick(embeddersOf(int8));
    const passedOver = await embeddingNow();
    const askedBefore = trapAsked();
    const anna = await placesFound("anna", paragraph("Venlo", 0));
    await store().reembed();
    await tick(embeddersOf(int8));
    const askedOnReembed = trapAsked() - askedBefore;
    // Another build: the float model, which embeds it.
    await tick(embeddersOf(float, env.OTHER_EMBEDDER));
    await tick(embeddersOf(float, env.OTHER_EMBEDDER));

    expect({
      passedOver,
      anna,
      askedOnReembed,
      newBuild: await embeddingNow(),
    }).toStrictEqual({
      passedOver: {
        model: vectorModelNameOf(int8),
        chunks,
        embedded: chunks - 1,
        unembeddable: 1,
        parked: 0,
        rebuilt: true,
      },
      anna: placesOf("doc", version, chunks).filter(
        (place) => !place.endsWith(`#${trapped}`)
      ),
      askedOnReembed: 1,
      newBuild: {
        model: vectorModelNameOf(float),
        chunks,
        embedded: chunks,
        unembeddable: 0,
        parked: 0,
        rebuilt: true,
      },
    });
  });

  it("blames no passage when a call breaks whole: keeps what earlier runs wrote, fails the attempt and parks after the queue's attempts, while another source's item completes", async () => {
    // The second batch holds a passage that ends the object it reaches.
    const chunks = embedBatch + 4;
    const text = Array.from({ length: chunks }, (_, index) =>
      index === embedBatch + 2
        ? `${paragraph("Tiel", index)} ${poisonWord}`
        : paragraph("Tiel", index)
    ).join("\n\n");
    const version = await add("broken", text, readBy("anna"));
    const other = await add("other", textOf("Goes", 3), readBy("anna"));
    await breakBulk("poison");

    for (let attempt = 0; attempt < workAttemptsMax; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- past each backoff, one tick at a time
      await tick(embeddersOf(int8), 60 * 60_000);
    }

    const { embedded, unembeddable, parked } = await embeddingNow();
    expect({
      embedded,
      unembeddable,
      parked,
      broken: await placesFound("anna", paragraph("Tiel", 0)),
    }).toStrictEqual({
      embedded: embedBatch + 3,
      unembeddable: 0,
      parked: 1,
      broken: [
        ...placesOf("broken", version, embedBatch),
        ...placesOf("other", other, 3),
      ].toSorted(),
    });
  });

  it("embeds in the next call what a call deferred, passing over nothing", async () => {
    const chunks = embedBatch;
    const version = await add(
      "doc",
      textOf("Harderwijk", chunks),
      readBy("anna")
    );
    await breakBulk("budget");

    await tick(embeddersOf(int8));
    await tick(embeddersOf(int8));

    expect({
      embedding: await embeddingNow(),
      anna: await placesFound("anna", paragraph("Harderwijk", 0)),
    }).toStrictEqual({
      embedding: {
        model: vectorModelNameOf(int8),
        chunks,
        embedded: chunks,
        unembeddable: 0,
        parked: 0,
        rebuilt: true,
      },
      anna: placesOf("doc", version, chunks),
    });
  });

  it("embeds a passage a source holds three times as one text", async () => {
    const repeated = paragraph("Meppel", 0);
    const version = await add(
      "doc",
      [repeated, repeated, repeated, paragraph("Meppel", 1)].join("\n\n"),
      readBy("anna")
    );

    await tick(embeddersOf(int8));

    const { embedded, unembeddable } = await embeddingNow();
    expect({
      timesAsked: asked.filter((passage) => passage === repeated).length,
      embedded,
      unembeddable,
      anna: await placesFound("anna", repeated),
    }).toStrictEqual({
      timesAsked: 1,
      embedded: 4,
      unembeddable: 0,
      anna: placesOf("doc", version, 4),
    });
  });

  it("never keeps a vector for a place whose text changed while its call ran, and embeds the new text there", async () => {
    const old = paragraph("Elburg", 0);
    const fresh = paragraph("Elburg", 1);
    await add("doc", old, readBy("anna"));
    const held = gate();
    const ticking = tickNoting(embeddersOf(int8, env.EMBEDDER, held.before));
    await held.reached;
    // The source erased, as an erasure that lets its version numbers be
    // given out again would (GRA-1729): its rows deleted here to stand for
    // it; then added again with other text, as version 1, at the same
    // place.
    await runInDurableObject(store(), (_instance, state) => {
      const { sql } = state.storage;
      const versions = "SELECT row FROM source_versions WHERE source = 'doc'";
      sql.exec(`DELETE FROM chunks WHERE version_row IN (${versions})`);
      sql.exec("DELETE FROM source_changes WHERE source = 'doc'");
      sql.exec("DELETE FROM current_versions WHERE source = 'doc'");
      sql.exec("DELETE FROM source_versions WHERE source = 'doc'");
    });
    const version = await add("doc", fresh, readBy("anna"));
    held.open();
    await ticking;
    const late = await found("anna", old);
    await tick(embeddersOf(int8));

    const byFresh = await found("anna", fresh);
    expect({
      version,
      lateAtOne: late.some(({ score }) => score > 0.9999),
      freshAtOne: byFresh.some(
        ({ source, score }) => source === "doc" && score > 0.9999
      ),
    }).toStrictEqual({ version: 1, lateAtOne: false, freshAtOne: true });
  });

  it("stays rebuilt while new sources wait or park, and is not while what a rebuild put on the queue is parked", async () => {
    await add("first", textOf("Tiel", 1), readBy("anna"));
    await tick(embeddersOf(int8));
    await tick(embeddersOf(int8));
    await add("second", textOf("Oss", 1), readBy("anna"));
    const waiting = await embeddingNow();
    await breakBulk("crash");
    const failUntilParked = async () => {
      for (let attempt = 0; attempt < workAttemptsMax; attempt += 1) {
        // oxlint-disable-next-line no-await-in-loop -- past each backoff, one tick at a time
        await tick(embeddersOf(int8), 60 * 60_000);
      }
    };
    await failUntilParked();
    const newParked = await embeddingNow();
    await store().reembed();
    await failUntilParked();
    // A tick after it parked: the rebuild stays undone.
    await tick(embeddersOf(int8), 60 * 60_000);
    const rebuildParked = await embeddingNow();
    await breakBulk(null);
    await store().reembed();
    await tick(embeddersOf(int8));
    await tick(embeddersOf(int8));

    expect({
      waiting: counts(waiting),
      newParked: counts(newParked),
      rebuildParked: counts(rebuildParked),
      mended: counts(await embeddingNow()),
    }).toStrictEqual({
      waiting: { embedded: 1, chunks: 2, parked: 0, rebuilt: true },
      newParked: { embedded: 1, chunks: 2, parked: 1, rebuilt: true },
      rebuildParked: { embedded: 1, chunks: 2, parked: 1, rebuilt: false },
      mended: { embedded: 2, chunks: 2, parked: 0, rebuilt: true },
    });
  });

  it("releases a replaced version's codes and embeds its new passages", async () => {
    const kept = paragraph("Ede", 0);
    const replaced = paragraph("Ede", 1);
    const added = paragraph("Ede", 2);
    await add("doc", [kept, replaced].join("\n\n"), readBy("anna"));
    await tick(embeddersOf(int8));
    await expect(codes()).resolves.toHaveLength(2);
    await add("doc", [kept, added].join("\n\n"), readBy("anna"));
    await expect(codes()).resolves.toHaveLength(0);
    await tick(embeddersOf(int8));
    await expect(codes()).resolves.toHaveLength(2);
  });

  it("writes no vector for a chunk replaced while its batch ran", async () => {
    const gone = paragraph("Doetinchem", 0);
    const newer = paragraph("Doetinchem", 1);
    await add("doc", gone, readBy("anna"));
    const held = gate();
    const ticking = tickNoting(embeddersOf(int8, env.EMBEDDER, held.before));
    await held.reached;
    await add("doc", newer, readBy("anna"));
    held.open();
    await ticking;
    await tick(embeddersOf(int8));
    await expect(codes()).resolves.toHaveLength(1);
    await expect(placesFound("anna", newer)).resolves.toStrictEqual(
      placesOf("doc", 2, 1)
    );
  });

  it("keeps nothing of a reply with a vector that isn't one", async () => {
    const texts = [0, 1, 2].map((index) => paragraph("Maastricht", index));
    await add("doc", texts.join("\n\n"), readBy("anna"));
    const pool = embeddersOf(int8);
    const broken: Embedders = {
      model: int8,
      embed: async (request) => {
        const reply = await pool.embed(request);
        return reply.kind === "vectors"
          ? {
              ...reply,
              results: reply.results.map((result, index) =>
                index === 1 && Array.isArray(result) ? result.slice(1) : result
              ),
            }
          : reply;
      },
    };

    await tick(broken);

    const { embedded } = await embeddingNow();
    const kept = await codes();
    expect({
      kept: kept.length,
      embedded,
    }).toStrictEqual({ kept: 0, embedded: 0 });
  });

  it("sends nothing to the embedders for chunks without a hash, and ends its tick", async () => {
    const version = await add("doc", textOf("Lelystad", 3), readBy("anna"));
    await tick(embeddersOf(null));
    // Eighteen chunks without a hash, as written before hashes were
    // (written in place here to stand for them).
    await runInDurableObject(store(), (_instance, state) => {
      for (let copy = 1; copy <= 6; copy += 1) {
        state.storage.sql.exec(
          `INSERT INTO chunks (version_row, position, text, hash)
          SELECT version_row, position + ?, text || ' copy ' || ?, NULL
          FROM chunks
          WHERE version_row = (SELECT version_row FROM current_versions WHERE source = 'doc')
            AND position < 100`,
          copy * 100,
          copy
        );
      }
    });

    await tick(embeddersOf(int8));

    const { embedding, waiting } = await store().workOverview();
    expect({
      asked: asked.length,
      embedded: embedding.embedded,
      waiting,
      anna: await placesFound("anna", paragraph("Lelystad", 0)),
    }).toStrictEqual({
      asked: 3,
      embedded: 3,
      waiting: [],
      anna: placesOf("doc", version, 3),
    });
  });

  it("fails as no_progress, never going round, a run whose every write was refused", async () => {
    await add("doc", textOf("Dronten", embedBatch), readBy("anna"));
    const held = gate();
    const ticking = tickNoting(embeddersOf(int8, env.EMBEDDER, held.before));
    await held.reached;
    // The version stops being current under the run (written in place).
    await runInDurableObject(store(), (_instance, state) => {
      state.storage.sql.exec(
        "DELETE FROM current_versions WHERE source = 'doc'"
      );
    });
    held.open();
    await ticking;

    const lastError = await runInDurableObject(
      store(),
      (_instance, state) =>
        state.storage.sql
          .exec<{ last_error: string | null }>(
            "SELECT last_error FROM work_items WHERE key = 'doc'"
          )
          .toArray()
          .at(0)?.last_error
    );
    expect(lastError).toBe("no_progress");
  });

  it("embeds a passage the module failed on in one object when another object embeds it, marking nothing", async () => {
    const text = `${paragraph("Hattem", 0)} ${poisonWord}`;
    const version = await add("doc", text, readBy("anna"));
    await breakBulk("trap-once");

    await tick(embeddersOf(int8));

    const { embedded, unembeddable } = await embeddingNow();
    expect({
      embedded,
      unembeddable,
      anna: await placesFound("anna", text),
    }).toStrictEqual({
      embedded: 1,
      unembeddable: 0,
      anna: placesOf("doc", version, 1),
    });
  });

  it("forgets a passage passed over once no current version holds its text, so the text is tried again later", async () => {
    const trapped = `${paragraph("Steenwijk", 0)} ${poisonWord}`;
    await add("doc", trapped, readBy("anna"));
    await breakBulk("trap");
    await tick(embeddersOf(int8));
    const { unembeddable: passedOver } = await embeddingNow();
    await add("doc", paragraph("Steenwijk", 1), readBy("anna"));
    await tick(embeddersOf(int8));
    await breakBulk(null);

    const version = await add("doc", trapped, readBy("anna"));
    await tick(embeddersOf(int8));

    const { embedded, unembeddable } = await embeddingNow();
    expect({
      passedOver,
      embedded,
      unembeddable,
      anna: await placesFound("anna", trapped),
    }).toStrictEqual({
      passedOver: 1,
      embedded: 1,
      unembeddable: 0,
      anna: placesOf("doc", version, 1),
    });
  });

  it("writes what came back when a later call of the run breaks, marks nothing, and fails the attempt", async () => {
    const chunks = 6;
    const version = await add("doc", textOf("Ommen", chunks), readBy("anna"));
    const pool = embeddersOf(int8);
    // The first texts answered, then the embedders break.
    const breaking: Embedders = {
      model: int8,
      embed: async (request) => {
        const half = Math.ceil(request.texts.length / 2);
        const first = await pool.embed({
          ...request,
          texts: request.texts.slice(0, half),
        });
        return first.kind === "vectors"
          ? {
              ...first,
              results: [
                ...first.results,
                ...request.texts.slice(half).map(() => null),
              ],
            }
          : first;
      },
    };

    await tick(breaking);
    const broken = await store().workOverview();
    await tick(embeddersOf(int8), 3 * 60_000);

    expect({
      broken: {
        embedded: broken.embedding.embedded,
        unembeddable: broken.embedding.unembeddable,
        waiting: broken.waiting.map(({ kind, count }) => ({ kind, count })),
      },
      after: await embeddingNow().then(({ embedded, unembeddable }) => ({
        embedded,
        unembeddable,
      })),
      anna: await placesFound("anna", paragraph("Ommen", 0)),
    }).toStrictEqual({
      broken: {
        embedded: chunks / 2,
        unembeddable: 0,
        waiting: [{ kind: "embed", count: 1 }],
      },
      after: { embedded: chunks, unembeddable: 0 },
      anna: placesOf("doc", version, chunks),
    });
  });

  it("writes nothing of a run in flight for a source an erasure takes", async () => {
    const text = paragraph("Zwartsluis", 0);
    await add("erased", text, readBy("anna"));
    const held = gate();
    const ticking = tickNoting(embeddersOf(int8, env.EMBEDDER, held.before));
    await held.reached;

    await store().eraseSource({ source: "erased", reason: "deleted" });
    held.open();
    await ticking;

    await expect(codes()).resolves.toHaveLength(0);
    await expect(store().workOverview()).resolves.toMatchObject({
      waiting: [],
    });
  });

  it("keeps no verdict of another build than the host's: a passage is passed over only on its own build's word", async () => {
    const text = `${paragraph("Blokker", 0)} ${poisonWord}`;
    await add("doc", text, readBy("anna"));
    // The embedders run the float build while the host expects the int8
    // one, and refuse the text.
    await breakBulk("trap", env.OTHER_EMBEDDER);
    await tick(embeddersOf(int8, env.OTHER_EMBEDDER));
    const byOther = await embeddingNow();
    await breakBulk(null, env.OTHER_EMBEDDER);
    // The expected build refuses it too: its own verdict.
    await breakBulk("trap");
    await tick(embeddersOf(int8), 3 * 60_000);
    const byOwn = await embeddingNow();

    expect({
      byOther: {
        embedded: byOther.embedded,
        unembeddable: byOther.unembeddable,
      },
      byOwn: { embedded: byOwn.embedded, unembeddable: byOwn.unembeddable },
    }).toStrictEqual({
      byOther: { embedded: 0, unembeddable: 0 },
      byOwn: { embedded: 0, unembeddable: 1 },
    });
  });

  it("counts as embedded only chunks of current versions, never those of a version hidden and not yet erased", async () => {
    await add("hidden", textOf("Vollenhove", 2), readBy("anna"));
    await add("shown", textOf("Blokzijl", 1), readBy("anna"));
    await tick(embeddersOf(int8));
    // An erasure hides a version at once and deletes it at a later tick:
    // its codes stay meanwhile (hidden here as it does, in place).
    await runInDurableObject(store(), (_instance, state) => {
      state.storage.sql.exec(
        "DELETE FROM current_versions WHERE source = 'hidden'"
      );
    });

    const { chunks, embedded } = await embeddingNow();
    expect({ chunks, embedded }).toStrictEqual({ chunks: 1, embedded: 1 });
  });
});
