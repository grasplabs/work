import type { RecallRequest } from "@grasp-os/brain-next/contract";
import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  exactCandidatesMax,
  recallBudgetMax,
  recallLimit,
  vectorModelNameOf,
  vectorsPerPutMax,
} from "../src/contract.ts";
import { blockSize, rescoreCandidates } from "../src/vectors.ts";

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
const withdraw = async () => {
  await runInDurableObject(store(), (instance) => {
    Reflect.set(instance, "personalAccess", {
      prefixes: [{ prefix: "run:" }, { prefix: "capture:", grouped: true }],
      withheld: async (_person: string, sources: Iterable<string>) => {
        await Promise.resolve();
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
  pack: await store().recall(request),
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

  it("counts equal texts before paging but only among current readable sources", async () => {
    const text = "Summarize the warehouse dispatches for this week";
    await add("run:hidden", text);
    await add("run:first", text);
    await add("other:copy", text);
    await withdraw();
    const request = {
      reader,
      prefixes: ["run:"],
      repeated: true as const,
      limit: 1,
    };
    await expect(store().listSources(request)).resolves.toStrictEqual({
      sources: [],
      more: false,
    });
    await add("run:second", text);
    const page = await store().listSources(request);
    const [first] = page.sources;
    if (first === undefined) {
      throw new Error("Missing first copy");
    }
    const next = await store().listSources({
      ...request,
      after: { source: first.source, addedAt: first.addedAt },
    });
    expect([page.more, next.more]).toStrictEqual([true, false]);
    expect(first.textHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(next.sources.map(({ textHash }) => textHash)).toStrictEqual([
      first.textHash,
    ]);
    expect(new Set([first.source, next.sources[0]?.source])).toStrictEqual(
      new Set(["run:first", "run:second"])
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
