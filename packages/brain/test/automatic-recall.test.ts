// Threat model: one strong team match can drag incidental material into a
// chat, even from the same version. A discarded match mustn't answer a
// term, displace company evidence, outlive access or split a disagreement.
// The company scope itself can never grant a group the reader doesn't hold.
import { reset } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { findingsWithout, packAcross } from "../src/across.ts";
import type { FindRequest } from "../src/contract.ts";
import { recallBudgetMax, vectorModelNameOf } from "../src/contract.ts";
import {
  audience,
  fact,
  readerOf,
  remember,
  shared,
} from "./entity-helpers.ts";

const reader = readerOf("reader", "company", "team");
const budget = { tokens: recallBudgetMax };
const companyGroups = ["company"];
const automaticPack = async (request: FindRequest) =>
  packAcross(request.question, request.budget.tokens, [
    await shared().find(request),
  ]);

const add = async (source: string, text: string, group = "team") =>
  await shared().addSource({
    source,
    text,
    change: crypto.randomUUID(),
    access: audience(group),
  });

describe("automatic shared recall", () => {
  beforeEach(async () => {
    await reset();
  });

  it("keeps evidence per chunk and counts checked terms only while their source stands", async () => {
    const question = "Which depot handles cobalt quartz marble and garnet?";
    const request = { question, reader, budget, checked: ["drawing:"] };
    await add(
      "upload:depot",
      "The cobalt depot ".padEnd(700, "x") +
        ".\n\nQuartz samples are arriving.".padEnd(700, "x")
    );
    await add("upload:other", "Marble arrived yesterday.");
    await add("drawing:open", "Garnet shipment.", "company");
    const explicit = await shared().recall(request);
    expect(explicit.items.map(({ source }) => source).toSorted()).toStrictEqual(
      ["drawing:open", "upload:depot", "upload:depot", "upload:other"]
    );
    const found = await shared().find({ ...request, companyGroups });
    const pack = packAcross(question, budget.tokens, [found]);
    expect(
      pack.items.map(({ source, position }) => [source, position])
    ).toStrictEqual([
      ["upload:depot", 0],
      ["drawing:open", 0],
    ]);
    expect(pack.notFound).toStrictEqual(["handles", "quartz", "marble"]);
    const left = packAcross(
      question,
      budget.tokens,
      findingsWithout(request, [found], (source) => source === "drawing:open")
    );
    expect({
      missing: left.notFound,
      sources: left.items.map(({ source }) => source),
    }).toStrictEqual({
      missing: [...pack.notFound, "garnet"],
      sources: ["upload:depot"],
    });
    const revoked = await automaticPack({
      ...request,
      reader: readerOf("reader", "company"),
      companyGroups: ["company", "team"],
    });
    expect({
      missing: revoked.notFound,
      sources: revoked.items.map(({ source }) => source),
    }).toStrictEqual({
      missing: ["depot", "handles", "cobalt", "quartz", "marble"],
      sources: ["drawing:open"],
    });
  });

  it("counts a restricted reference only if packed and preserves company coverage outside the budget", async () => {
    await add("reference", "A12");
    await add("shared", "B34", "company");
    const request = { question: "A12 B34", reader, companyGroups };
    const small = await automaticPack({ ...request, budget: { tokens: 1 } });
    expect(small.items).toStrictEqual([]);
    expect(small.notFound).toStrictEqual(["A12"]);
    const full = await automaticPack({ ...request, budget });
    expect(full.notFound).toStrictEqual([]);
    expect(full.items.map(({ source }) => source).toSorted()).toStrictEqual([
      "reference",
      "shared",
    ]);
  });

  it("keeps the exact reference and a close paraphrase without admitting unrelated vector or stop word matches", async () => {
    const model = { name: "test", build: "1" };
    const request = {
      question: "Where is A12 stored in the depot?",
      reader,
      budget,
      meaning: { model, vector: [1, 0], floor: 0.35 },
    };
    await add("reference", "A12");
    await add("incidental", "The note is in the box.");
    for (const [source, vector] of [
      ["close", [1, 0]],
      ["weak", [0.4, 0.9]],
      ["mixed", [0.4, 0.9]],
      ["open", [0.4, 0.9]],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- put each vector on its own chunk
      const version = await add(
        source,
        source === "mixed" ? "Depot notes" : "Storage location",
        source === "open" ? "company" : "team"
      );
      // oxlint-disable-next-line no-await-in-loop -- install in source order
      await shared().putVectors({
        model: { name: vectorModelNameOf(model), centre: [0, 0] },
        vectors: [{ chunk: { ...version, position: 0 }, vector: [...vector] }],
      });
    }
    const automatic = await automaticPack({ ...request, companyGroups });
    expect(
      automatic.items.map(({ source }) => source).toSorted()
    ).toStrictEqual(["close", "open", "reference"]);
    const explicit = await shared().recall(request);
    expect(explicit.items.map(({ source }) => source).toSorted()).toStrictEqual(
      ["close", "incidental", "mixed", "open", "reference", "weak"]
    );
  });

  it("completes a strong dispute from the weak side's own source without ranking another weak fact", async () => {
    const entity = {
      key: "site",
      kind: "customer" as const,
      names: ["Linden"],
    };
    const one = await add("minutes", "Copper depot opens", "company");
    const other = await add("amendment", "Copper closes");
    const { entities } = await remember(
      audience("company"),
      [entity],
      [
        fact("site", "Copper depot opens", {
          attribute: "status",
          value: "open",
          basis: { kind: "source", ...one, quote: "Copper depot opens" },
        }),
      ]
    );
    await remember(
      audience("team"),
      [{ ...entity, id: entities.site ?? "" }],
      [
        fact("site", "Copper closes", {
          attribute: "status",
          value: "closed",
          basis: { kind: "source", ...other, quote: "Copper closes" },
        }),
        fact("site", "Copper delivery tomorrow"),
      ],
      reader
    );
    const request = { question: "Copper depot", reader, budget, companyGroups };
    const pack = await automaticPack(request);
    expect(pack.contested).toHaveLength(1);
    expect(
      pack.memories.map(({ source, contested }) => [source, contested])
    ).toStrictEqual(
      expect.arrayContaining([
        [one, true],
        [other, true],
      ])
    );
    expect(pack.memories).toHaveLength(2);
    const weak = await automaticPack({
      ...request,
      question: "Copper shipments",
    });
    expect(weak.memories).toStrictEqual([]);
    const named = await automaticPack({ ...request, question: "Linden" });
    expect(named.memories).toHaveLength(3);
  });
});
