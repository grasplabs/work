// Recall through memories (recall-memories.ts, pack.ts, across.ts),
// through the store's own methods: memories found by their words and
// along the relations of the entities a question names, packed as the
// plan's "Recall" says. Threat model on GRA-1740 (5, 6). Every test has its
// own people, groups and words.
//
// "Hidden versus absent": a reader's pack is taken, rows the reader may
// not read are added (memories, names, relations, contested values), and
// the pack is taken again: the pack of a store without them, then with
// them. They must be byte for byte the same.
import { packMemoryTokens, recallLimit } from "@grasp-os/brain/contract";
import type {
  Finding,
  FoundMemory,
  Pack,
  Reader,
} from "@grasp-os/brain/contract";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { findingsWithout, packAcross } from "../src/across.ts";
import { foldName } from "../src/entities.ts";
import { hubRelationsMax, stepsMax } from "../src/recall-memories.ts";
import { hasTellingWord } from "../src/words.ts";
import {
  audience,
  fact,
  readerOf,
  remember,
  shared,
  unique,
  word,
} from "./entity-helpers.ts";

/** A recall as `reader`, with the largest budget. */
const recallAs = async (
  reader: Reader,
  question: string,
  extra: { asOf?: Date; tokens?: number } = {}
): Promise<Pack> =>
  await shared().recall({
    question,
    reader,
    budget: { tokens: extra.tokens ?? 20_000 },
    ...(extra.asOf === undefined ? {} : { asOf: extra.asOf }),
  });

/** The statements the entities way found for `question`, in its order. */
const byEntitiesOf = async (
  reader: Reader,
  question: string
): Promise<string[]> => {
  const finding = await shared().find({
    question,
    reader,
    budget: { tokens: 20_000 },
  });
  return finding.memories.entities.map(({ statement }) => statement);
};

/** The statements of a pack's memories, in its order. */
const statementsOf = (pack: Pack): string[] =>
  pack.memories.map(({ statement }) => statement);

const foundReport = (
  id: string,
  about: string,
  value: string
): FoundMemory => ({
  id,
  about,
  attribute: "role",
  object: null,
  value,
  type: "fact",
  statement: value,
  quote: null,
  source: { source: `drawing:${id}`, version: 1 },
  writer: null,
  speaker: { kind: "system" },
  validFrom: null,
  validUntil: null,
  learnedAt: new Date(0),
  endedAt: null,
  confirmed: null,
  contested: false,
  words: 1,
  exact: 1,
  step: 0,
  confirmedByReader: false,
  context: null,
});

const memoryFinding = (...words: FoundMemory[]): Finding => ({
  subjects: [],
  words: [],
  stopWords: [],
  terms: [],
  checkedTerms: [],
  exact: [],
  capped: [],
  meaning: [],
  memories: { words, entities: [], meaning: [], rivals: [] },
});

const managerReport = (
  id: string,
  about: string,
  object: string
): FoundMemory => ({
  ...foundReport(id, about, object),
  attribute: "manager",
  object,
  value: null,
});

describe("disputes across searches", () => {
  const alice = managerReport("m0", "E_contact", "alice");
  const bob = managerReport("m1", "E_ref", "bob");
  const sales = foundReport("m1", "E_ref", "Sales");
  const support = foundReport("m2", "E_ref", "Support");
  const correction = (linkedAbout: string, value = "Finance") =>
    memoryFinding({ ...foundReport("p1", "private", value), linkedAbout });

  it("keeps a standing dispute when only its predecessor is withheld", () => {
    const company = memoryFinding({ ...support, previous: sales.id });
    company.memories.rivals = [
      { ...sales, supersededBy: support.id, supersededAt: new Date(1) },
    ];
    const kept = findingsWithout(
      { question: "role", checked: ["drawing:"] },
      [company, correction("E_ref")],
      (source) => source === "drawing:m1"
    );
    const pack = packAcross("role", 1000, kept);
    expect(pack.contested[0]?.memories.toSorted()).toStrictEqual(["m2", "p1"]);
    expect(pack.memories.map(({ memory }) => memory).toSorted()).toStrictEqual([
      "m2",
      "p1",
    ]);
  });

  it("disputes the current shared value with a private correction while preserving its prior version", () => {
    const supersededAt = new Date("2025-03-01");
    const company = memoryFinding();
    company.memories.meaning = [{ ...support, previous: sales.id, score: 1 }];
    company.memories.rivals = [
      { ...sales, supersededBy: support.id, supersededAt },
    ];
    const pack = packAcross("role", 1000, [company, correction("E_ref")]);
    expect(pack.contested).toHaveLength(1);
    expect(pack.contested[0]?.memories.toSorted()).toStrictEqual(["m2", "p1"]);
    expect(pack.memories).toContainEqual(
      expect.objectContaining({
        memory: sales.id,
        contested: false,
        supersededBy: support.id,
        supersededAt,
      })
    );
  });

  it.each([
    {
      scenario: "both managers when only the team sees the dispute",
      left: [memoryFinding(alice, bob)],
      right: [
        memoryFinding(
          { ...alice, contested: true },
          { ...bob, about: "E_contact", contested: true }
        ),
      ],
      about: "E_contact",
      attribute: "manager",
      ids: ["m0", "m1"],
    },
    {
      scenario: "a linked report and the rival found on its original card",
      left: [memoryFinding({ ...sales, linkedAbout: "E_contact" })],
      right: [
        memoryFinding(
          { ...sales, contested: true },
          { ...support, contested: true }
        ),
      ],
      about: "E_ref",
      attribute: "role",
      ids: ["m1", "m2"],
    },
    {
      scenario: "a shared report and personal corrections on two cards",
      left: [
        memoryFinding({ ...sales, about: "A" }),
        memoryFinding({
          ...foundReport("p1", "privateA", "Support"),
          linkedAbout: "A",
        }),
      ],
      right: [
        memoryFinding({ ...sales, about: "B" }),
        memoryFinding({
          ...foundReport("p2", "privateB", "Finance"),
          linkedAbout: "B",
        }),
      ],
      about: "A",
      attribute: "role",
      ids: ["m1", "p1", "p2"],
    },
    {
      scenario: "distinct reports linked by the same personal correction",
      left: [memoryFinding({ ...sales, about: "A" }), correction("A")],
      right: [memoryFinding({ ...support, about: "B" }), correction("B")],
      about: "A",
      attribute: "role",
      ids: ["m1", "m2", "p1"],
    },
    {
      scenario: "two reports when the personal correction agrees with one",
      left: [
        memoryFinding({ ...sales, about: "A", words: 2 }),
        correction("A", "Sales"),
      ],
      right: [
        memoryFinding({ ...support, about: "B" }),
        correction("B", "Sales"),
      ],
      about: "A",
      attribute: "role",
      ids: ["m1", "m2", "p1"],
    },
    {
      scenario:
        "a report and its correction when only one search finds the report",
      left: [memoryFinding({ ...sales, about: "B" }), correction("B")],
      right: [memoryFinding(), correction("A")],
      about: "B",
      attribute: "role",
      ids: ["m1", "p1"],
    },
    {
      scenario: "two reports that each move cards and share a correction",
      left: [
        memoryFinding({ ...sales, about: "A" }, { ...support, about: "C" }),
        correction("A"),
      ],
      right: [
        memoryFinding({ ...sales, about: "D" }, { ...support, about: "B" }),
        correction("B"),
      ],
      about: "A",
      attribute: "role",
      ids: ["m1", "m2", "p1"],
    },
  ])(
    "packs and withholds $scenario together in either order",
    ({ left, right, about, attribute, ids }) => {
      for (const [findings, other] of [
        [left, right],
        [right, left],
      ] as const) {
        const pack = (tokens: number) =>
          packAcross(attribute, tokens, findings, {
            question: attribute,
            findings: other,
          });
        const whole = pack(1800);
        const memories = whole.memories.map((memory) => memory.memory);
        expect(memories.toSorted()).toStrictEqual(ids.toSorted());
        expect(whole.contested).toStrictEqual([{ about, attribute, memories }]);
        const cost = whole.memories.reduce(
          (sum, memory) => sum + packMemoryTokens(memory),
          0
        );
        expect(pack(cost - 1).memories).toStrictEqual([]);
        const kept = findingsWithout(
          { question: attribute, checked: ["drawing:"] },
          findings,
          (source) => source === "drawing:m1",
          other
        );
        expect(
          kept.flatMap((item) => Object.values(item.memories).flat())
        ).toStrictEqual([]);
      }
    }
  );
});

const paths = (store: string) => {
  const finding = memoryFinding();
  for (let i = 0; i < 4; i += 1) {
    const id = `${store}${i}`;
    finding.memories.entities.push(
      { ...foundReport(id, id, id), priority: 2 },
      {
        ...foundReport(`${id}a`, `${id}a`, `${id}a`),
        step: 1,
        bridge: id,
        priority: 2,
      }
    );
  }
  return finding;
};

describe("directed recall across stores", () => {
  const bridge = { ...foundReport("B", "A", "b".repeat(400)), priority: 2 };
  const first = {
    ...foundReport("O1", "W", "One"),
    contested: true,
    step: 1,
    bridge: "B",
    priority: 2,
  };
  const second = { ...foundReport("O2", "W", "Two"), contested: true, step: 1 };

  it("leaves a dispute out when the team relation does not fit", () => {
    const finding = memoryFinding();
    finding.memories.entities = [bridge, first, second];
    const packed = packAcross("role", 30, [finding]);
    expect(packed.memories).toStrictEqual([]);
    expect(packed.truncated).toBeTruthy();
    expect(packAcross("role", 300, [finding]).memories).toHaveLength(3);
  });

  it("keeps every side of an independent word match when its neighbour is withheld", () => {
    const finding = memoryFinding({ ...second, step: 0 });
    finding.memories.entities = [bridge, first];
    const kept = findingsWithout(
      { question: "role", checked: ["drawing:"] },
      [finding],
      (source) => source === "drawing:B"
    );
    const pack = packAcross("role", 30, kept);
    expect(pack.contested).toStrictEqual([
      { about: "W", attribute: "role", memories: ["O2", "O1"] },
    ]);
    expect(pack.memories.map((memory) => memory.contested)).toStrictEqual([
      true,
      true,
    ]);
  });

  it("keeps a company rival to a personal correction when only its bridge is withheld", () => {
    const company = memoryFinding();
    company.memories.entities = [bridge, { ...first, contested: false }];
    const personal = memoryFinding({
      ...foundReport("O2", "private", "Two"),
      linkedAbout: "W",
    });
    const kept = findingsWithout(
      { question: "role", checked: ["drawing:"] },
      [company, personal],
      (source) => source === "drawing:B"
    );
    expect(kept[0]?.memories.rivals).toStrictEqual([
      { ...foundReport("O1", "W", "One"), step: 1 },
    ]);
    const pack = packAcross("role", 30, kept);
    expect(
      pack.memories.map(({ memory, contested }) => [memory, contested])
    ).toStrictEqual([
      ["O2", true],
      ["O1", true],
    ]);
  });

  it("packs a direct word match independently of a longer relation", () => {
    const direct = foundReport("O", "W", "One");
    const finding = memoryFinding(direct);
    finding.memories.entities = [
      bridge,
      { ...direct, step: 1, bridge: "B", priority: 2 },
    ];
    expect(statementsOf(packAcross("role", 30, [finding]))).toStrictEqual([
      "One",
    ]);
  });

  it("packs each relation next to its answer before the two stores exhaust the cut", () => {
    const statements = statementsOf(
      packAcross("role", 1000, [paths("a"), paths("b")])
    );
    expect(statements).toHaveLength(recallLimit);
    expect(statements.filter((_, i) => i % 2 === 1)).toStrictEqual(
      statements.filter((_, i) => i % 2 === 0).map((id) => `${id}a`)
    );
  });
});

describe("reader evidence for directed paths", () => {
  it("uses only cleared sources to judge whether a name is ordinary prose", async () => {
    const group = unique("company");
    const reader = readerOf("ann", group);
    const question = "review drift";
    await remember(
      audience(group),
      [{ key: "a", kind: "project", names: ["Drift"] }],
      [fact("a", "Glacier")]
    );
    const request = {
      question,
      reader,
      budget: { tokens: 1800 },
      checked: ["drawing:"],
    };
    const before = await shared().find(request);
    await shared().addSource({
      source: unique("drawing:review"),
      access: audience(group),
      text: "The boats drift in open water. ".repeat(100),
      change: crypto.randomUUID(),
    });
    const after = await shared().find(request);
    const kept = findingsWithout(request, [after], () => true);
    expect(statementsOf(packAcross(question, 1800, kept))).toStrictEqual(
      statementsOf(packAcross(question, 1800, [before]))
    );
  });

  it("pins a personal relation only on the answer reached through it", async () => {
    const person = unique("ann");
    const own = env.BRAIN_STORE.getByName(`person:${person}`);
    const linked = crypto.randomUUID();
    const prefix = "shared:";
    const { memories } = await own.addMemories({
      change: crypto.randomUUID(),
      access: { kind: "owner", person },
      entities: [
        {
          key: "a",
          kind: "routine",
          identifiers: [{ type: "ref", value: prefix + linked }],
        },
        { key: "w", kind: "workflow", names: ["Billing"] },
        { key: "p", kind: "person", names: ["Bob"] },
      ],
      memories: [
        fact("a", "Invoicing", { attribute: "uses", object: "w" }, person),
        fact("w", "Bob", { attribute: "owner", object: "p" }, person),
      ],
    });
    const result = await own.find({
      reader: readerOf(person),
      question: "Who owns the workflow used by Acme?",
      budget: { tokens: 1800 },
      links: { prefix, ranked: [linked], others: [] },
    });
    expect(
      result.memories.entities.map((hit) => [
        hit.statement,
        hit.via?.map((item) => item.memory),
      ])
    ).toStrictEqual([
      ["Invoicing", undefined],
      ["Bob", [memories[0]]],
    ]);
  });

  it("judges the latest role across many aliases of a related person", async () => {
    const group = unique("team");
    const reader = readerOf("ann", group);
    const people = Array.from({ length: 24 }, (_, i) => ({
      key: `p${i}`,
      kind: "person" as const,
      identifiers: [
        { type: "email" as const, value: `alias${i}@example.test` },
      ],
    }));
    await remember(
      audience(group),
      [{ key: "a", kind: "customer", names: ["Acme"] }, ...people],
      [
        fact("a", "Assigned", { attribute: "account_owner", object: "p0" }),
        ...Array.from({ length: 12 }, (_, i) => fact("a", `Detail ${i}`)),
        ...people.map(({ key }) =>
          fact(key, `Earlier ${key}`, { attribute: "role", value: key })
        ),
      ]
    );
    await remember(
      audience(group),
      [
        {
          key: "p",
          kind: "person",
          identifiers: people
            .slice(0, 14)
            .flatMap((person) => person.identifiers),
        },
      ],
      [fact("p", "Directory")]
    );
    await remember(
      audience(group),
      [
        {
          key: "p",
          kind: "person",
          identifiers: people.slice(13).flatMap((person) => person.identifiers),
        },
      ],
      [
        fact("p", "Head of purchasing", {
          attribute: "role",
          value: "Purchasing",
        }),
      ]
    );
    await expect(
      byEntitiesOf(reader, "What is the role of the account owner for Acme?")
    ).resolves.toContain("Head of purchasing");
  });
});

describe("directed graph answers", () => {
  it("ranks a named customer's status before a related project's status", async () => {
    const group = unique("team");
    await remember(
      audience(group),
      [
        { key: "c", kind: "customer", names: ["Acme"] },
        { key: "p", kind: "project", names: ["Billing"] },
      ],
      [
        fact("c", "Active", { attribute: "status", value: "Active" }),
        fact("p", "Pending", { attribute: "status", value: "Pending" }),
        fact("p", "Commissioned", { attribute: "customer", object: "c" }),
      ]
    );
    const result = await recallAs(
      readerOf("ann", group),
      "What is Acme's status?"
    );
    expect(statementsOf(result)[0]).toBe("Active");
  });

  it("chooses the latest of many standing requirements", async () => {
    const group = unique("team");
    const reader = readerOf("ann", group);
    const { entities } = await remember(
      audience(group),
      [
        { key: "c", kind: "customer", names: ["Riverside"] },
        { key: "p", kind: "project", names: ["Acme"] },
      ],
      [
        fact("p", "Commissioned", { attribute: "customer", object: "c" }),
        ...Array.from({ length: 25 }, (_, i) =>
          fact("c", `Earlier ${i}`, {
            attribute: "requirement",
            value: `Earlier ${i}`,
          })
        ),
        ...Array.from({ length: 15 }, (_, i) => fact("p", `Detail ${i}`)),
      ]
    );
    await remember(
      audience(group),
      [{ key: "c", kind: "customer", id: entities.c ?? "" }],
      [fact("c", "Newest", { attribute: "requirement", value: "Newest" })],
      reader
    );
    await expect(
      byEntitiesOf(reader, "What is the requirement for Acme?")
    ).resolves.toContain("Newest");
  });

  it.each(["workflows", "werkstromen", "Arbeitsabläufe", "flux", "flujos"])(
    "prioritizes %s among more than six relations",
    async (kind) => {
      const group = unique("team");
      const reader = readerOf("ann", group);
      const { entities } = await remember(
        audience(group),
        [
          { key: "a", kind: "routine", names: ["Acme"] },
          { key: "w", kind: "workflow", names: ["Billing"] },
          { key: "p", kind: "person", names: ["Bob"] },
        ],
        [
          fact("a", "Invoicing", { attribute: "uses", object: "w" }),
          fact("w", "Bob", { attribute: "owner", object: "p" }),
        ]
      );
      const tools = Array.from({ length: 8 }, (_, i) => ({
        key: `t${i}`,
        kind: "tool" as const,
        names: [word()],
      }));
      await remember(
        audience(group),
        [{ key: "a", kind: "routine", id: entities.a ?? "" }, ...tools],
        [
          ...tools.map(({ key }) =>
            fact("a", key, { attribute: "uses", object: key })
          ),
          ...Array.from({ length: 12 }, (_, i) => fact("a", `Detail ${i}`)),
        ],
        reader
      );
      await expect(
        byEntitiesOf(reader, `Who owns the ${kind} used by Acme?`)
      ).resolves.toContain("Bob");
    }
  );

  it("reserves the owner ahead of more uses on a neighbour", async () => {
    const group = unique("team");
    const reader = readerOf("ann", group);
    const { entities } = await remember(
      audience(group),
      [
        { key: "a", kind: "tool", names: ["Acme"] },
        { key: "r", kind: "routine", names: ["Billing"] },
        { key: "p", kind: "person", names: ["Bob"] },
      ],
      [
        fact("r", "Invoicing", { attribute: "uses", object: "a" }),
        fact("r", "Bob", { attribute: "owner", object: "p" }),
        ...Array.from({ length: 12 }, (_, i) => fact("a", `Detail ${i}`)),
      ]
    );
    const tools = Array.from({ length: 5 }, (_, i) => ({
      key: `t${i}`,
      kind: "tool" as const,
      names: [word()],
    }));
    await remember(
      audience(group),
      [{ key: "r", kind: "routine", id: entities.r ?? "" }, ...tools],
      tools.map(({ key }) =>
        fact("r", key, { attribute: "uses", object: key })
      ),
      reader
    );
    await expect(
      byEntitiesOf(reader, "Who owns the routine that uses Acme?")
    ).resolves.toContain("Bob");
  });
});

describe("recall through memories", () => {
  // A restricted bridge must neither change a public search nor leave a
  // free-standing answer when the bridge is withheld before packing.
  it("keeps the complete readable path to a workflow owner ahead of newer direct facts", async () => {
    const company = unique("company");
    const finance = unique("finance");
    const reader = readerOf("ann", company, finance);
    const question = "Who owns the workflow used by Acme?";
    const bridge = "Invoicing runs the billing process";
    const owner = "Bob is responsible";
    const { entities } = await remember(
      audience(company),
      [
        { key: "a", kind: "routine", names: ["Acme"] },
        { key: "w", kind: "workflow", names: ["Billing Workflow"] },
        { key: "b", kind: "person", names: ["Bob"] },
      ],
      [
        fact("w", owner, { attribute: "owner", object: "b" }),
        fact("a", "Reconciliation", {
          attribute: "purpose",
          value: "Reconciliation",
        }),
      ]
    );
    const routine = {
      key: "a",
      kind: "routine" as const,
      id: entities.a ?? "",
    };
    const publicReader = readerOf("pat", company);
    const before = await recallAs(publicReader, question);
    const version = await shared().addSource({
      source: unique("drawing:bridge"),
      text: bridge,
      change: crypto.randomUUID(),
      access: audience(finance),
    });
    await remember(
      audience(finance),
      [routine, { key: "w", kind: "workflow", id: entities.w ?? "" }],
      [
        fact("a", bridge, {
          attribute: "uses",
          object: "w",
          basis: { kind: "source", ...version, quote: bridge },
        }),
      ],
      reader
    );
    await expect(recallAs(publicReader, question)).resolves.toStrictEqual(
      before
    );
    await remember(
      audience(company),
      [routine],
      Array.from({ length: 25 }, (_, i) => fact("a", `Unrelated detail ${i}`)),
      reader
    );
    const pack = await recallAs(reader, question);
    expect({
      first: statementsOf(pack).slice(0, 2),
      count: pack.memories.length,
      publicOwner: statementsOf(
        await recallAs(publicReader, question)
      ).includes(owner),
    }).toStrictEqual({
      first: [bridge, owner],
      count: recallLimit,
      publicOwner: false,
    });
    expect(
      statementsOf(await recallAs(reader, "What is Acme's purpose?"))[0]
    ).toBe("Reconciliation");
    const answer = pack.memories.find(({ statement }) => statement === owner);
    if (!answer) {
      throw new Error("Missing answer");
    }
    const small = await recallAs(reader, question, {
      tokens: packMemoryTokens(answer),
    });
    expect(statementsOf(small)).not.toContain(owner);
    const finding = await shared().find({
      reader,
      question,
      budget: { tokens: 2000 },
    });
    const remaining = findingsWithout(
      { question, checked: ["drawing:"] },
      [finding],
      () => true
    );
    expect(
      remaining[0]?.memories.entities.map(({ statement }) => statement)
    ).not.toContain(owner);
  });

  it("follows an incoming customer relation to a project's requested attribute", async () => {
    const group = unique("team");
    const reader = readerOf("ann", group);
    const { entities } = await remember(
      audience(group),
      [
        { key: "c", kind: "customer", names: ["Polaris"] },
        { key: "p", kind: "project", names: ["Launch"] },
      ],
      [
        fact("p", "Launch is for Polaris", {
          attribute: "customer",
          object: "c",
        }),
        fact("p", "Due in May", { attribute: "deadline", value: "May" }),
      ]
    );
    await remember(
      audience(group),
      [{ key: "c", kind: "customer", id: entities.c ?? "" }],
      Array.from({ length: 25 }, (_, i) => fact("c", `Detail ${i}`)),
      reader
    );
    await expect(
      byEntitiesOf(reader, "Project deadline for polaris?")
    ).resolves.toStrictEqual(
      expect.arrayContaining(["Launch is for Polaris", "Due in May"])
    );
  });

  it("uses only the reader's current identity evidence on the far end of an account relation", async () => {
    const company = unique("company");
    const team = unique("team");
    const reader = readerOf("ann", company, team);
    const email = { type: "email" as const, value: `${word()}@example.test` };
    const ref = { type: "ref" as const, value: unique("crm:report") };
    const name = word();
    const question = `What is the role of the account owner for ${name}?`;
    await remember(
      audience(company),
      [
        { key: "a", kind: "customer", names: [name] },
        { key: "p", kind: "person", identifiers: [email] },
      ],
      [
        fact("a", "Assigned to Lee", {
          attribute: "account_owner",
          object: "p",
        }),
        ...Array.from({ length: 25 }, (_, i) => fact("a", `Detail ${i}`)),
      ]
    );
    const role = "Head of purchasing";
    await remember(
      audience(company),
      [{ key: "p", kind: "person", identifiers: [ref] }],
      [
        fact("p", role, {
          attribute: "role",
          value: role,
          validFrom: new Date("2090-01-01"),
        }),
      ]
    );
    const link = await remember(
      audience(team),
      [{ key: "p", kind: "person", identifiers: [email, ref] }],
      [fact("p", "Directory", {}, "ann")]
    );
    const at = async (as: Reader, year: number) =>
      statementsOf(
        await recallAs(as, question, { asOf: new Date(Date.UTC(year, 0, 1)) })
      );
    await expect(at(reader, 2089)).resolves.not.toContain(role);
    await expect(at(readerOf("pat", company), 2091)).resolves.not.toContain(
      role
    );
    await expect(at(reader, 2091)).resolves.toStrictEqual(
      expect.arrayContaining(["Assigned to Lee", role])
    );
    await shared().retireMemory({
      reader,
      memory: link.memories[0] ?? "",
      writer: "ann",
      change: crypto.randomUUID(),
    });
    await expect(at(reader, 2091)).resolves.not.toContain(role);
  });

  it("finds documented names in comparisons, lists and multilingual questions", async () => {
    const group = unique("team");
    const reader = readerOf("ann", group);
    const people = ["Alice", "Bob", "Carol", "Will", "Can", "May", "김민준"];
    const names = [
      ...people,
      "Acme",
      "Zoom",
      "SAP",
      "KPN",
      "AWS",
      "Outlook",
      "Atlas",
      "Phoenix",
      "Stripe",
      "Support",
      "Notes",
      "Help",
      "Notizen",
      "Drift",
      "eBay",
      "iPhone",
    ];
    await remember(
      audience(group),
      names.map((name) => ({
        key: name,
        kind: people.includes(name) ? "person" : "customer",
        names: [name],
      })),
      names.map((name) => fact(name, name))
    );
    const add = async (text: string) =>
      await shared().addSource({
        source: unique("drawing:report"),
        change: crypto.randomUUID(),
        access: audience(group),
        text,
      });
    const check = async (questions: Record<string, string[]>) => {
      await Promise.all(
        Object.entries(questions).map(async ([question, expected]) => {
          const hits = await byEntitiesOf(reader, question);
          expect.soft(hits.toSorted(), question).toStrictEqual(expected);
        })
      );
    };
    await check({ "support handles tickets?": ["Support"] });
    await add("Please support upgrades and support migrations.");
    await check({
      "Support handles refunds?": ["Support"],
      "Will you check?": [],
      "Can we meet?": [],
      "May I ask?": [],
      "Thanks! Will you check?": [],
      "Who is Will?": ["Will"],
      '"Will" handles tickets': ["Will"],
      "Will's manager?": ["Will"],
      "Hi, Bob handles refunds?": ["Bob"],
      "Quick question. Acme owns what?": ["Acme"],
      "FYI: Acme is delayed": ["Acme"],
      "Ask the team: Bob, Alice, and Carol.": ["Alice", "Bob", "Carol"],
      "Was macht Alice bei uns?": ["Alice"],
      "Ist Acme ein Kunde?": ["Acme"],
      "Wer ist Bob in unserem Team?": ["Bob"],
      "Was Bob in an office?": ["Bob"],
      "Will Bob also join?": ["Bob"],
      "So Alice was there?": ["Alice"],
      "Wie was Bob in dat project?": ["Bob"],
      "who owns customer acme?": ["Acme"],
      "tell me about project phoenix": ["Phoenix"],
      "who is in team atlas?": ["Atlas"],
      "status of supplier kpn?": ["KPN"],
      "compare acme with stripe": ["Acme", "Stripe"],
      "sync zoom with outlook": ["Outlook", "Zoom"],
      "pair sap with aws": ["AWS", "SAP"],
      "what's our zoom licence": ["Zoom"],
      "what is our acme contract?": ["Acme"],
      "who is our lead alice?": ["Alice"],
      "the customer atlas uses sap": ["Atlas", "SAP"],
    });
    await Promise.all(
      Array.from(
        { length: 5 },
        async (_, i) =>
          await add(
            `Bob and 김민준 introduced Acme to Zoom and SAP at event ${i}.`
          )
      )
    );
    await check({
      "who owns acme?": ["Acme"],
      "who owns zoom?": ["Zoom"],
      "what's our sap licence": ["SAP"],
      "who manages bob?": ["Bob"],
      "Who is 김민준?": ["김민준"],
    });
    await Promise.all(
      Array.from(
        { length: 5 },
        async (_, i) =>
          await add(
            `Acme contract ${i}. Visit drift.com or email help@drift.example. See https://docs.example/drift.`
          )
      )
    );
    await add("Our eBay store ships daily. New iPhone rollout.");
    await add("The eBay team manages our iPhone fleet.");
    await add("We sell iPhone cases on eBay.");
    await add("check ebay for stock.");
    await add("list it on ebay.");
    await add("pinged bob, waiting on bob. pinged acme, waiting on acme.");
    await check({
      "who runs our eBay store?": ["eBay"],
      "who runs our ebay store?": ["eBay"],
      "eBay handles shipping?": ["eBay"],
      "who manages our iPhone fleet?": ["iPhone"],
      "what's the acme status?": ["Acme"],
      "who owns acme?": ["Acme"],
      "who manages bob?": ["Bob"],
      "review drift": ["Drift"],
    });
    await Promise.all(
      Array.from(
        { length: 3 },
        async (_, i) =>
          await add(
            `We support release ${i}. These notes help us. Bitte notizen prüfen. Discuss acme tomorrow.`
          )
      )
    );
    await add("check ebay for shipping.");
    await check({
      "ebay handles shipping?": [],
      "eBay handles shipping?": ["eBay"],
      "Wer betreut unser eBay Konto?": ["eBay"],
      "who owns acme?": ["Acme"],
      "How do I support the rollout?": [],
      "Notes are needed": [],
      "Help me with this": [],
      "Kannst du unsere Notizen prüfen?": [],
      "Support the rollout": [],
      "Who leads Support?": ["Support"],
      "Support team": ["Support"],
      "Support's queue?": ["Support"],
      '"support" handles tickets': ["Support"],
      '"Support" handles tickets': ["Support"],
      "Hi, Support handles refunds?": ["Support"],
      "FYI: Support is delayed": ["Support"],
      "Check logs; Support handles refunds?": ["Support"],
      "Quick question. Support the rollout": [],
      "red blue orange green silver gold black white bronze purple pink yellow amber grey teal crimson violet support":
        [],
    });
  });

  it("distinguishes naming cues from compounds, clauses and German prose", async () => {
    const group = unique("team");
    const reader = readerOf("ann", group);
    const names = [
      "Support",
      "IT",
      "Will",
      "Sales",
      "Finance",
      "SAP",
      "KPN",
      "AWS",
      "ING",
      "DHL",
      "Zoom",
      "Notizen",
      "Hilfe",
      "Bericht",
      "Notes",
      "Status",
      "App",
      "Team",
      "Term",
      "Mark",
      "Page",
      "Outlook",
      "Word",
      "Forms",
      "Lists",
      "Teams",
    ];
    await remember(
      audience(group),
      names.map((name) => ({
        key: name,
        kind: name === "Will" ? "person" : "customer",
        names: [name],
      })),
      names.map((name) => fact(name, name))
    );
    await shared().addSource({
      source: unique("drawing:guide"),
      change: crypto.randomUUID(),
      access: audience(group),
      text: "# FAQ\nWe support long term projects. Read the team notes and app status. Siehe hilfe: notizen und bericht.\n\n# Index\nCheck team status, project notes and app support. Search term: hilfe, notizen, bericht.",
    });
    const questions = [
      "How do I support the rollout?",
      "Can you check the project notes?",
      "Ask the team. Notes are needed.",
      "Kannst du unsere Notizen prüfen?",
      "Ich brauche deine Hilfe mit dem Bericht.",
      "Ich brauche Hilfe mit dem Bericht.",
      "customer status",
      "team app",
      "long term support",
      "what's our sap licence",
      "kpn contract",
      "aws ing dhl",
      "who owns zoom?",
      "What is IT's policy?",
      "Support's queue?",
      "Who leads Support?",
      "Sales pipeline for Q3?",
      "Finance approves what?",
      "Will’s manager?",
      '"Support" handles tickets',
      "who owns mark page outlook word forms lists teams?",
    ];
    const answers = await Promise.all(
      questions.map(async (question) => await byEntitiesOf(reader, question))
    );
    expect(answers.map((hits) => hits.toSorted())).toStrictEqual([
      [],
      [],
      [],
      [],
      [],
      ["Hilfe"],
      [],
      [],
      [],
      ["SAP"],
      ["KPN"],
      ["AWS", "DHL", "ING"],
      ["Zoom"],
      ["IT"],
      ["Support"],
      ["Support"],
      ["Sales"],
      ["Finance"],
      ["Will"],
      ["Support"],
      ["Forms", "Lists", "Mark", "Outlook", "Page", "Teams", "Word"],
    ]);
  });

  it("judges ordinary usage from readable prose alone", async () => {
    const company = unique("company");
    const hidden = unique("team");
    const reader = readerOf("ann", company);
    const question = "review drift";
    await remember(
      audience(company),
      [{ key: "a", kind: "project", names: ["Drift"] }],
      [fact("a", "Glacier")]
    );
    const before = await recallAs(reader, question);
    expect(statementsOf(before)).toStrictEqual(["Glacier"]);
    await shared().addSource({
      source: unique("drawing:report"),
      change: crypto.randomUUID(),
      access: audience(hidden),
      text: "The boats drift in open water. ".repeat(100),
    });
    await expect(recallAs(reader, question)).resolves.toStrictEqual(before);
    await expect(
      byEntitiesOf(readerOf("pat", company, hidden), question)
    ).resolves.toStrictEqual([]);
  });

  it("distinguishes ordinary words from explicit names and lowercase proper names", async () => {
    const group = unique("team");
    const reader = readerOf("ann", group);
    const names = [
      "Support",
      "Sales",
      "Notes",
      "Ops",
      "IT",
      "Eva",
      "Bob",
      "Ada",
      "Utrecht",
      "Amersfoort",
      "Polaris",
      "Acme",
      "The",
      "Legal",
      "Customer Service",
      "Google",
      "Amsterdam",
      "Office",
      "Finance",
      "Notas",
      "Notities",
      "Notizen",
      "Assistance",
    ];
    await remember(
      audience(group),
      names.map((name, i) => ({
        key: name,
        kind: i >= 5 && i <= 7 ? ("person" as const) : ("customer" as const),
        names: [name],
        ...(name === "Support" && {
          identifiers: [{ type: "email" as const, value: "help@example.com" }],
        }),
      })),
      names.map((name) => fact(name, name))
    );
    // Supply the ordinary usages in the reader's own corpus. The
    // names alone give no evidence of how these words are used.
    await shared().addSource({
      source: unique("drawing:glossary"),
      change: crypto.randomUUID(),
      access: audience(group),
      text: "# Directory\nThe finance office offers legal assistance. See the notas, notities and notizen. We support sales notes and ops.\n\n# Contacts\nFor legal assistance, contact the finance office. Ask ops for support with sales notes, notas, notities and notizen.",
    });
    const ask = async (question: string) =>
      await byEntitiesOf(reader, question);
    const questions = [
      "Can you check our sales notes?",
      "I need support with this. Legal help with it?",
      "Support the ops per second calculation",
      "What does Support handle?",
      "support team",
      "IT and OPS",
      "help@example.com",
      "customer service",
      "who is eva? bob ada utrecht amersfoort polaris acme",
      "google amsterdam",
      "office finance notas notities notizen assistance",
      "when will it start?",
    ];
    const found = await Promise.all(questions.map(ask));
    expect(found.map((hits) => hits.toSorted())).toStrictEqual([
      [],
      [],
      [],
      ["Support"],
      ["Support"],
      ["IT", "Ops"],
      ["Support"],
      ["Customer Service"],
      ["Acme", "Ada", "Amersfoort", "Bob", "Eva", "Polaris", "Utrecht"],
      ["Amsterdam", "Google"],
      [],
      [],
    ]);
  });

  // GRA-1742's first criterion: the supplier, without the word.
  it("finds the supplier a named person relates to, without the word in it", async () => {
    const group = unique("team");
    const reader = readerOf(unique("ann"), group);
    const [person, supplier] = [word(), word()];
    await remember(
      audience(group),
      [
        { key: "p", kind: "person", names: [person] },
        { key: "s", kind: "supplier", names: [`${supplier} Metals`] },
      ],
      [
        fact("p", `${person} looks after the steel orders`, {
          attribute: "owns",
          object: "s",
        }),
        fact("s", "Deliveries of steel bars arrive every Tuesday"),
      ]
    );
    const question = `the supplier ${person} mentioned`;

    await expect(byEntitiesOf(reader, question)).resolves.toStrictEqual([
      `${person} looks after the steel orders`,
      "Deliveries of steel bars arrive every Tuesday",
    ]);
    expect(statementsOf(await recallAs(reader, question))).toContain(
      "Deliveries of steel bars arrive every Tuesday"
    );
  });

  // Threat 5: relations the reader may not read are never followed.
  it("never steps along a relation the reader may not read", async () => {
    const group = unique("team");
    const reader = readerOf(unique("ann"), group);
    const [person, hiddenName] = [word(), word()];
    const { entities } = await remember(
      audience(group),
      [{ key: "p", kind: "person", names: [person] }],
      [
        fact("p", `${person} works in purchasing`, {
          attribute: "role",
          value: "Buyer",
        }),
      ]
    );
    const before = await recallAs(reader, person);
    const hiddenGroup = unique("hidden");
    await remember(
      audience(hiddenGroup),
      [
        { key: "p", id: entities.p ?? "", kind: "person", names: [person] },
        { key: "s", kind: "supplier", names: [hiddenName] },
      ],
      [
        fact("p", `${person} secretly owns ${hiddenName}`, {
          attribute: "owns",
          object: "s",
        }),
        fact("s", `${hiddenName} is in trouble`),
      ],
      readerOf(unique("maker"), group, hiddenGroup)
    );

    await expect(recallAs(reader, person)).resolves.toStrictEqual(before);
    expect(statementsOf(before)).toStrictEqual([
      `${person} works in purchasing`,
    ]);
  });

  // GRA-1742's third criterion: a hub is not stepped through.
  it("finds a hub's own facts but never steps through it", async () => {
    const group = unique("team");
    const reader = readerOf(unique("ann"), group);
    const hub = word();
    const spokes = Array.from({ length: hubRelationsMax + 1 }, () => word());
    await remember(
      audience(group),
      [
        { key: "h", kind: "tool", names: [hub] },
        ...spokes.map((spoke, index) => ({
          key: `s${index}`,
          kind: "person" as const,
          names: [spoke],
        })),
      ],
      [
        fact("h", `${hub} is the company's ledger`, {
          attribute: "purpose",
          value: "Ledger",
        }),
        ...spokes.map((spoke, index) =>
          fact(`s${index}`, `${spoke} uses ${hub}`, {
            attribute: "owns",
            object: "h",
          })
        ),
        ...spokes.map((spoke, index) =>
          fact(`s${index}`, `${spoke} sits in Rotterdam`)
        ),
      ]
    );
    await expect(
      byEntitiesOf(reader, `what is ${hub} for`)
    ).resolves.toStrictEqual([`${hub} is the company's ledger`]);
  });

  // A memory's statement first, then its quote, then the passage around it.
  it("packs a memory's statement, then its quote, then its passage, as the budget allows", async () => {
    const group = unique("team");
    const reader = readerOf(unique("ann"), group);
    const name = word();
    const text = `Minutes. ${name} agreed to pay within thirty days of delivery. Other business followed.`;
    const version = await shared().addSource({
      source: unique("minutes"),
      change: crypto.randomUUID(),
      text,
      access: audience(group),
    });
    const quote = `${name} agreed to pay within thirty days of delivery.`;
    await remember(
      audience(group),
      [{ key: "c", kind: "customer", names: [name] }],
      [
        {
          about: "c",
          type: "decision",
          statement: `${name} pays in thirty days`,
          speaker: { kind: "outside" },
          basis: { kind: "source", ...version, quote },
        },
      ]
    );
    const whole = await recallAs(reader, `${name} payment`);
    const [memory] = whole.memories;
    const memories = await shared().recall({
      question: `${name} minutes`,
      reader,
      budget: { tokens: 800 },
      only: "memories",
    });
    expect(memories.items).toStrictEqual([]);
    expect(memories.notFound).toStrictEqual(["minutes"]);
    expect(memories.memories).toStrictEqual([{ ...memory, context: null }]);

    // Room for the statement and its citation, not for the quote.
    const statementOnly =
      memory === undefined
        ? 1
        : packMemoryTokens({ ...memory, quote: null, context: null }) + 2;
    const tight = await recallAs(reader, `${name} payment`, {
      tokens: statementOnly,
    });

    expect({
      whole: {
        statement: memory?.statement,
        quote: memory?.quote,
        context: memory?.context,
        source: memory?.source,
      },
      tight: {
        quote: tight.memories[0]?.quote,
        truncated: tight.truncated,
      },
    }).toStrictEqual({
      whole: {
        statement: `${name} pays in thirty days`,
        quote,
        context: { position: 0, text },
        source: version,
      },
      tight: { quote: null, truncated: true },
    });
  });

  it("deduplicates a leading memory only after widening its cited passage", async () => {
    const group = unique("team");
    const reader = readerOf(unique("ann"), group);
    const name = word();
    const alias = word();
    const statement = `${name} delivers on Fridays.`;
    const text = `${name} accepts orders. ${statement}`;
    const version = await shared().addSource({
      source: unique("minutes"),
      change: crypto.randomUUID(),
      text,
      access: audience(group),
    });
    await remember(
      audience(group),
      [{ key: "c", kind: "customer", names: [name, alias] }],
      [
        fact("c", statement, {
          basis: { kind: "source", ...version, quote: statement },
        }),
      ]
    );
    const asked = {
      question: name,
      reader,
      mode: "automatic" as const,
      budget: { tokens: 3000 },
    };
    // Words and entity name rank the memory ahead of its source. The
    // opening excerpt alone does not include the sentence it quotes.
    const pack = await shared().recall(asked);
    expect(pack.items).toMatchObject([
      { ...version, position: 0, text, whole: true },
    ]);
    expect(pack.memories).toMatchObject([
      { statement, source: version, quote: null, context: null },
    ]);
    expect(pack.truncated).toBeFalsy();

    // A separate passage search may be withdrawn. Repack the independently
    // readable alias result with its original quote and surrounding text.
    const literal = {
      ...asked,
      checked: [version.source],
      only: "passages" as const,
    };
    const passages = [await shared().find(literal)];
    const byAlias = [await shared().find({ ...asked, question: alias })];
    const repack = (gone: boolean) =>
      packAcross(alias, 3000, byAlias, {
        question: name,
        findings: findingsWithout(literal, passages, () => gone),
      });
    expect(repack(false).memories).toMatchObject([
      { quote: null, context: null },
    ]);
    expect(repack(true).memories).toMatchObject([
      { quote: statement, context: { text, position: 0 } },
    ]);
  });

  it("returns ranked sources for a repeated status without carrying extra copies as possible rivals", async () => {
    const group = unique("team");
    const name = word();
    const access = audience(group);
    const quote = "Renewing";
    const versions = await Promise.all(
      Array.from(
        { length: recallLimit + 2 },
        async () =>
          await shared().addSource({
            source: unique("minutes"),
            change: crypto.randomUUID(),
            text: `Minutes. ${quote}.`,
            access,
          })
      )
    );
    const { entities } = await remember(
      access,
      [{ key: "c", kind: "customer", names: [name] }],
      versions.map((version) =>
        fact("c", quote, {
          attribute: "status",
          value: quote,
          basis: { kind: "source", ...version, quote },
        })
      )
    );
    const request = {
      links: "shared" as const,
      reader: readerOf(unique("ann"), group),
      question: name,
      budget: { tokens: 20_000 },
    };
    const { memories } = await shared().find(request);
    expect(memories.entities).toHaveLength(recallLimit);
    expect(
      memories.entities.every(
        ({ context }) => context?.text === `Minutes. ${quote}.`
      )
    ).toBeTruthy();
    expect(memories.rivals).toStrictEqual([]);
    // Once the status no longer ranks, only one quoted counterpart is needed.
    await remember(
      access,
      [{ key: "c", kind: "customer", id: entities.c ?? "", names: [name] }],
      Array.from({ length: recallLimit }, (_, index) =>
        fact("c", `Order ${index}`)
      )
    );
    const later = await shared().find(request);
    expect(later.memories.rivals).toMatchObject([
      { value: quote, quote, context: null },
    ]);
  });

  // Contract v4: an instruction is its writer's own item, said to be one.
  it("gives an instruction in its writer's own store, as an instruction", async () => {
    const writer = unique("ann");
    const name = word();
    // An instruction is its writer's alone: only their own store keeps it.
    const own = env.BRAIN_STORE.getByName(`person:${writer}`);
    await own.addMemories({
      change: crypto.randomUUID(),
      access: { kind: "owner", person: writer },
      entities: [{ key: "p", kind: "person", names: [name] }],
      memories: [
        {
          about: "p",
          attribute: "instruction",
          value: "Answer in Dutch",
          type: "instruction",
          statement: `${name} wants answers in Dutch`,
          speaker: { kind: "internal", person: writer },
          basis: { kind: "writer", writer },
        },
      ],
    });
    const pack = await own.recall({
      question: `${name} answers`,
      reader: readerOf(writer),
      budget: { tokens: 20_000 },
    });

    expect(
      pack.memories.map(({ type, writer: by }) => ({ type, by }))
    ).toStrictEqual([{ type: "instruction", by: writer }]);
  });

  // Contested facts carried in the pack, both sides.
  it("carries both sides of a contested fact the reader may read", async () => {
    const group = unique("team");
    const reader = readerOf(unique("ann"), group);
    const name = `${word()} ${word()}`;
    await remember(
      audience(group),
      [{ key: "c", kind: "customer", names: [name] }],
      [
        fact(
          "c",
          `${name} renews in March`,
          { attribute: "renewal_date", value: "March" },
          "crm"
        ),
      ]
    );
    await remember(
      audience(group),
      [{ key: "c", kind: "customer", names: [name] }],
      [
        fact(
          "c",
          `The renewal is due in June`,
          { attribute: "renewal_date", value: "June" },
          "ledger"
        ),
      ]
    );
    const pack = await recallAs(reader, `${name} renews`);

    expect(pack.contested).toHaveLength(1);
    expect(pack.contested[0]?.memories).toHaveLength(2);
    expect(statementsOf(pack).toSorted()).toStrictEqual(
      [`${name} renews in March`, "The renewal is due in June"].toSorted()
    );
  });

  it.each([
    ["shared", false],
    ["personal", false],
    ["shared", true],
    ["personal", true],
    ["team", true],
  ] as const)(
    "packs the %s rival with every report in either search order (company dispute %s)",
    async (rival, disputed) => {
      const company = unique("company");
      const team = unique("team");
      const person = unique("reader");
      const name = `${word()} ${word()}`;
      const topic = word();
      const email = { type: "email" as const, value: `${word()}@example.test` };
      const ref = { type: "ref" as const, value: unique("crm:report") };
      const sales = fact("p", "Sales", { attribute: "role", value: "Sales" });
      const contact = await remember(
        audience(company),
        [{ key: "p", kind: "person", names: [name], identifiers: [email] }],
        [rival === "shared" ? sales : fact("p", "Contact")]
      );
      const report = await remember(
        audience(company),
        [{ key: "p", kind: "person", identifiers: [ref] }],
        [
          fact(
            "p",
            `Purchasing ${topic}`,
            { attribute: "role", value: "Purchasing" },
            "crm"
          ),
        ]
      );
      if (disputed) {
        await remember(
          audience(company),
          [{ key: "p", kind: "person", identifiers: [ref] }],
          [
            fact(
              "p",
              "Operations",
              { attribute: "role", value: "Operations" },
              "operations"
            ),
          ]
        );
      }
      if (rival === "team") {
        await remember(
          audience(team),
          [{ key: "p", kind: "person", identifiers: [email] }],
          [sales]
        );
      }
      await remember(
        audience(team),
        [{ key: "p", kind: "person", identifiers: [email, ref] }],
        [fact("p", "Directory")]
      );
      const budget = { tokens: 1800 };
      const findings = [
        await shared().find({
          reader: readerOf(person, company, team),
          question: name,
          budget,
        }),
      ];
      if (rival === "personal") {
        const own = env.BRAIN_STORE.getByName(`person:${person}`);
        const prefix = "shared:";
        const linked = contact.entities.p ?? "";
        await own.addMemories({
          change: crypto.randomUUID(),
          access: { kind: "owner", person },
          entities: [
            {
              key: "p",
              kind: "person",
              identifiers: [{ type: "ref", value: prefix + linked }],
            },
          ],
          memories: [sales],
        });
        findings.push(
          await own.find({
            reader: readerOf(person),
            question: name,
            budget,
            links: { prefix, ranked: [linked], others: [] },
          })
        );
      }
      const second = await shared().find({
        reader: readerOf(person, company),
        question: topic,
        budget,
      });
      const byName = { question: name, findings };
      const byWords = { question: topic, findings: [second] };
      for (const [first, next] of [
        [byName, byWords],
        [byWords, byName],
      ] as const) {
        const pack = (tokens: number) =>
          packAcross(next.question, tokens, next.findings, first);
        const whole = pack(budget.tokens);
        const hit = whole.memories.find((m) => m.memory === report.memories[0]);
        if (!hit) {
          throw new Error("Missing purchasing report");
        }
        expect(hit.about).toBe(
          next === byWords ? report.entities.p : contact.entities.p
        );
        const roles = whole.memories.filter((m) => m.attribute === "role");
        expect(roles.map((m) => m.statement).toSorted()).toStrictEqual([
          ...(disputed ? ["Operations"] : []),
          hit.statement,
          "Sales",
        ]);
        expect(whole.contested).toStrictEqual([
          {
            about: contact.entities.p,
            attribute: "role",
            memories: roles.map((m) => m.memory),
          },
        ]);
        const tight =
          roles.reduce((sum, role) => sum + packMemoryTokens(role), 0) - 1;
        expect(
          pack(tight).memories.filter((m) => m.attribute === "role")
        ).toStrictEqual([]);
      }
    }
  );

  // A contested fact is packed with every side or none: never some of its
  // sides listed as the whole fact. At every budget, alone and with
  // another memory competing for the room.
  it.each([
    ["alone", false],
    ["with another memory competing", true],
  ] as const)(
    "packs every side of a contested fact or none, %s",
    async (_case, competing) => {
      const group = unique("team");
      const reader = readerOf(unique("ann"), group);
      const name = `${word()} ${word()}`;
      const sides = [
        ["crm", "March"],
        ["ledger", "June"],
        ["sheet", "September"],
      ] as const;
      for (const [writer, month] of sides) {
        // oxlint-disable-next-line no-await-in-loop -- one lineage each
        await remember(
          audience(group),
          [{ key: "c", kind: "customer", names: [name] }],
          [
            fact(
              "c",
              `${name} renews in ${month}`,
              { attribute: "renewal_date", value: month },
              writer
            ),
          ]
        );
      }
      if (competing) {
        await remember(
          audience(group),
          [{ key: "c", kind: "customer", names: [name] }],
          [fact("c", `${name} renews its contract with care`)]
        );
      }
      const question = `${name} renews`;
      const whole = await recallAs(reader, question);
      // The pack fits memories best first, each if it fits in what is
      // left, so it can change only where the budget reaches the sum of
      // some of the memories it weighs (these have no quote or context, so
      // each weighs as it stands in the whole pack). Every such sum, one
      // below and one above, from 1 to the whole pack, covers every budget
      // in between: the pack is the same from one to the next.
      const sums = [0];
      for (const memory of whole.memories) {
        const size = packMemoryTokens(memory);
        sums.push(...sums.map((sum) => sum + size));
      }
      const all = Math.max(...sums);
      const budgets = new Set(
        sums
          .flatMap((sum) => [sum - 1, sum, sum + 1])
          .filter((tokens) => tokens >= 1 && tokens <= all)
      );
      const facts = new Set<number>();
      const broken: string[] = [];
      for (const tokens of budgets) {
        // oxlint-disable-next-line no-await-in-loop -- one budget at a time
        const pack = await recallAs(reader, question, { tokens });
        const held = pack.memories.filter(
          ({ attribute }) => attribute === "renewal_date"
        );
        facts.add(held.length);
        const listed = pack.contested.map(({ memories }) => memories.length);
        const spent = pack.memories.reduce(
          (sum, memory) => sum + packMemoryTokens(memory),
          0
        );
        if (
          ![0, sides.length].includes(held.length) ||
          JSON.stringify(listed) !==
            JSON.stringify(held.length === 0 ? [] : [sides.length]) ||
          spent > tokens ||
          (held.length === 0 && !pack.truncated)
        ) {
          broken.push(
            `${tokens}: ${held.length} sides, listed ${listed.join("+")}`
          );
        }
      }

      expect(whole.contested[0]?.memories).toHaveLength(sides.length);
      expect({
        broken,
        facts: [...facts].toSorted((x, y) => x - y),
      }).toStrictEqual({
        broken: [],
        facts: [0, sides.length],
      });
    }
  );

  // A packed memory holding a word or a quoted part has it found.
  it("says a word or quoted part a packed memory holds was found", async () => {
    const group = unique("g");
    const [x, y, absent] = [word(), word(), word()];
    await remember(
      audience(group),
      [{ key: "c", kind: "customer", names: [word()] }],
      [fact("c", `The code is ${x} ${y} today`)]
    );
    const pack = await recallAs(
      readerOf(unique("ann"), group),
      `"${x} ${y}" ${absent}`
    );

    expect({
      memories: statementsOf(pack),
      notFound: pack.notFound,
    }).toStrictEqual({
      memories: [`The code is ${x} ${y} today`],
      notFound: [absent],
    });
  });

  it.each(["incoming", "outgoing"])(
    "counts repeated %s reports on one visible card once and stops at a genuine hub",
    async (direction) => {
      const group = unique("team");
      const extra = unique("team");
      const reader = readerOf(unique("member"), group);
      const both = readerOf(unique("member"), group, extra);
      const name = word();
      const { entities } = await remember(
        audience(group),
        [{ key: "card", kind: "person", names: [name] }],
        [fact("card", "Works in sales")]
      );
      const card = {
        key: "card",
        kind: "person" as const,
        id: entities.card ?? "",
      };
      const report = (key: string) =>
        direction === "incoming"
          ? fact(key, "Reports to", { object: "card" })
          : fact("card", "Reports to", { object: key });
      const anna = `Anna Smit ${word()}`;
      for (let index = 0; index <= hubRelationsMax; index += 1) {
        // oxlint-disable-next-line no-await-in-loop -- successive reports from one writer
        await remember(
          audience(group),
          [card, { key: "other", kind: "person", names: [anna] }],
          [report("other")],
          reader
        );
      }
      const others = Array.from({ length: hubRelationsMax }, (_, index) => ({
        key: `other${index}`,
        kind: "person" as const,
        names: [word()],
      }));
      await remember(
        audience(extra),
        [card, ...others],
        others.map(({ key }) => report(key)),
        both
      );
      await expect(byEntitiesOf(reader, name)).resolves.toStrictEqual([
        "Reports to",
        "Works in sales",
      ]);
      await expect(byEntitiesOf(both, name)).resolves.toStrictEqual([
        "Works in sales",
      ]);
    }
  );

  // GRA-1742's third criterion: a hub counts current relations only.
  it("counts a hub by its current relations alone, not those ended or out of use", async () => {
    const group = unique("team");
    const reader = readerOf(unique("ann"), group);
    const tool = word();
    const owners = Array.from({ length: hubRelationsMax }, () => word());
    const users = Array.from({ length: hubRelationsMax - 1 }, () => word());
    // One more user, resting on a roster that a later version no longer
    // says it of: out of use (GRA-1915), so no current relation either.
    const outUser = word();
    const people = [...owners, ...users, outUser];
    const roster = unique("roster");
    const said = `${outUser} uses the tool.`;
    const first = await shared().addSource({
      source: roster,
      change: crypto.randomUUID(),
      text: `Roster. ${said}`,
      access: audience(group),
    });
    // One writer names each owner in turn: each new owner ends the one
    // before, so of the owners one is current; with the users, the tool has
    // exactly `hubRelationsMax` current relations.
    await remember(
      audience(group),
      [
        { key: "t", kind: "tool", names: [tool] },
        ...people.map((one, index) => ({
          key: `p${index}`,
          kind: "person" as const,
          names: [one],
        })),
      ],
      [
        ...owners.map((one, index) =>
          fact(
            "t",
            `${one} owns the tool`,
            {
              attribute: "owner",
              object: `p${index}`,
            },
            "registry"
          )
        ),
        ...users.map((one, index) =>
          fact(`p${owners.length + index}`, `${one} uses the tool`, {
            attribute: "owns",
            object: "t",
          })
        ),
        fact(`p${owners.length + users.length}`, `${outUser} uses the tool`, {
          attribute: "owns",
          object: "t",
          basis: { kind: "source", ...first, quote: said },
        }),
      ]
    );
    await shared().addSource({
      source: roster,
      change: crypto.randomUUID(),
      text: "Roster.",
      access: audience(group),
    });
    // Not a hub: the list is filled with the tool's current relations
    // alone (a hub's relations are never found), none of an owner ended
    // nor the one out of use.
    const current = new Set([
      `${owners.at(-1) ?? ""} owns the tool`,
      ...users.map((one) => `${one} uses the tool`),
    ]);
    const found = await byEntitiesOf(reader, `who looks after ${tool}`);

    expect({
      count: found.length,
      unknown: found.filter((statement) => !current.has(statement)),
    }).toStrictEqual({ count: recallLimit, unknown: [] });
  });

  // "As of" reads the memories' two clocks.
  it("reads memories as they were believed and true as of a moment", async () => {
    const group = unique("team");
    const reader = readerOf(unique("ann"), group);
    const name = word();
    const before = new Date();
    await remember(
      audience(group),
      [{ key: "c", kind: "customer", names: [name] }],
      [fact("c", `${name} opened an office`)]
    );

    expect(
      statementsOf(
        await recallAs(reader, name, { asOf: new Date(before.getTime() - 1) })
      )
    ).toStrictEqual([]);
    expect(statementsOf(await recallAs(reader, name))).toStrictEqual([
      `${name} opened an office`,
    ]);
  });
});

describe("recall through memories, hidden versus absent", () => {
  // Threat 5: a reader's pack and finding, then hidden memories, names,
  // relations and contested values added on the same entities and words,
  // enough to make a hub of the named person if they counted; the second
  // answers must be byte for byte the first.
  it("gives a reader the pack of a store without what is hidden from them", async () => {
    const [seen, hiddenGroup] = [unique("seen"), unique("hidden")];
    const reader = readerOf(unique("ann"), seen);
    const [person, supplier, topic] = [word(), word(), word()];
    const { entities } = await remember(
      audience(seen),
      [
        { key: "p", kind: "person", names: [person] },
        { key: "s", kind: "supplier", names: [supplier] },
      ],
      [
        fact(
          "p",
          `${person} buys ${topic}`,
          { attribute: "role", value: "Buyer" },
          "crm"
        ),
        fact("p", `${person} orders from them`, {
          attribute: "owns",
          object: "s",
        }),
        fact("s", `Deliveries of ${topic} arrive on Tuesday`),
      ]
    );
    const question = `what does ${person} buy, ${topic}`;
    const ask = async () => ({
      pack: await recallAs(reader, question),
      found: await shared().find({
        question,
        reader,
        budget: { tokens: 20_000 },
      }),
    });
    const before = await ask();
    const others = Array.from({ length: hubRelationsMax + 1 }, () => word());
    await remember(
      audience(hiddenGroup),
      [
        {
          key: "p",
          id: entities.p ?? "",
          kind: "person",
          names: [`${person} Secret`],
        },
        { key: "s", id: entities.s ?? "", kind: "supplier", names: [supplier] },
        ...others.map((one, index) => ({
          key: `o${index}`,
          kind: "supplier" as const,
          names: [one],
        })),
        // Names the question holds whole, as written and bare, and one
        // beginning with all its words: sought, never found.
        {
          key: "q",
          kind: "customer",
          names: [`does ${person} buy`, `${person} buy,`, topic],
        },
        { key: "r", kind: "customer", names: [`${question} too`] },
      ],
      [
        fact("q", `${person} buy is a secret customer`),
        fact("r", "The whole question is a secret customer"),
        fact(
          "p",
          `${person} buys ${topic} in secret`,
          { attribute: "role", value: "Spy" },
          "other"
        ),
        fact("s", `${topic} from ${supplier} is late`),
        ...others.map((one, index) =>
          fact("p", `${person} also buys ${topic} from ${one}`, {
            attribute: "owns",
            object: `o${index}`,
          })
        ),
      ],
      readerOf(unique("maker"), seen, hiddenGroup)
    );

    await expect(ask()).resolves.toStrictEqual(before);
    expect(statementsOf(before.pack).toSorted()).toStrictEqual(
      [
        `${person} buys ${topic}`,
        `${person} orders from them`,
        `Deliveries of ${topic} arrive on Tuesday`,
      ].toSorted()
    );
  });

  // A name only a hidden memory gave, of an entity a readable memory is
  // about under no name the reader may read: the question naming it finds
  // nothing along entities, as if that name did not exist.
  it("never finds an entity by a name only a memory hidden from the reader gave", async () => {
    const [seen, hiddenGroup] = [unique("seen"), unique("hidden")];
    const name = `${word()} holding`;
    const { entities } = await remember(
      audience(hiddenGroup),
      [{ key: "e", kind: "customer", names: [name] }],
      [fact("e", "A secret customer")]
    );
    await remember(
      audience(seen),
      [{ key: "e", id: entities.e ?? "", kind: "customer", names: [] }],
      [fact("e", "Pays on time")],
      readerOf(unique("maker"), hiddenGroup, seen)
    );

    await expect(
      byEntitiesOf(readerOf(unique("ann"), seen), `who is ${name}`)
    ).resolves.toStrictEqual([]);
  });

  // A forgotten memory names nothing, as for a find (memories.ts
  // `retiredSql`): the usual reason to forget is a wrong link, so a
  // question by that name must not pull in what others said of it.
  it("finds an entity by a name only a forgotten memory gave no more", async () => {
    const group = unique("group");
    const reader = readerOf(unique("ann"), group);
    const [namer, other] = [unique("namer"), unique("other")];
    const name = `${word()} holdings`;
    const named = await remember(
      audience(group),
      [{ key: "e", kind: "customer", names: [name] }],
      [fact("e", "Named by the namer", {}, namer)]
    );
    await remember(
      audience(group),
      [{ key: "e", id: named.entities.e ?? "", kind: "customer", names: [] }],
      [fact("e", "Pays on time", {}, other)],
      reader
    );
    const before = await byEntitiesOf(reader, `what about ${name}`);
    await shared().retireMemory({
      memory: named.memories[0] ?? "",
      reader: { person: namer, groups: [group] },
      writer: namer,
      change: "retire",
    });

    expect({
      before: before.toSorted(),
      after: await byEntitiesOf(reader, `what about ${name}`),
    }).toStrictEqual({
      before: ["Named by the namer", "Pays on time"],
      after: [],
    });
  });
});

/** A relation from `from` to `to`, under `attribute`. */
const relation = (
  from: string,
  to: string,
  statement: string,
  attribute = "owns"
) => fact(from, statement, { attribute, object: to });

/** What the entities way found for `question`, as `step|statement`, by step then statement. */
const stepsOf = async (reader: Reader, question: string): Promise<string[]> => {
  const finding = await shared().find({
    question,
    reader,
    budget: { tokens: 20_000 },
  });
  return finding.memories.entities
    .map(({ step, statement }) => `${step}|${statement}`)
    .toSorted((a, b) => (a < b ? -1 : 1));
};

describe("recall through memories, the walk's rule", () => {
  // A relation whose two ends the walk reached is a memory about both:
  // at the nearer end's step, or the other end's when the nearer is a
  // hub. A relation leading to an entity not reached is not returned.
  it("gives a hub's relation to an entity reached at the other end's step", async () => {
    const group = unique("team");
    const reader = readerOf(unique("ann"), group);
    const [n, h, x] = [word(), word(), word()];
    const spokes = Array.from({ length: hubRelationsMax + 1 }, () => word());
    await remember(
      audience(group),
      [
        { key: "n", kind: "customer", names: [n] },
        { key: "h", kind: "tool", names: [h] },
        { key: "x", kind: "person", names: [x] },
        ...spokes.map((one, index) => ({
          key: `s${index}`,
          kind: "person" as const,
          names: [one],
        })),
      ],
      [
        fact("h", "H own fact"),
        ...spokes.map((_, index) =>
          relation("h", `s${index}`, `spoke ${index} uses H`, "used_by")
        ),
        relation("n", "x", "N knows X", "contact"),
        relation("h", "x", "X uses H", "used_by"),
        fact("x", "X fact"),
      ]
    );

    await expect(stepsOf(reader, `${n} ${h}`)).resolves.toStrictEqual([
      "0|H own fact",
      "0|N knows X",
      "1|X fact",
      "1|X uses H",
    ]);
  });

  it("gives a relation between a hub and an entity two steps out, at the far step", async () => {
    const group = unique("team");
    const reader = readerOf(unique("ann"), group);
    const [n, h, w, z] = [word(), word(), word(), word()];
    const spokes = Array.from({ length: hubRelationsMax + 1 }, () => word());
    await remember(
      audience(group),
      [
        { key: "n", kind: "person", names: [n] },
        { key: "h", kind: "tool", names: [h] },
        { key: "w", kind: "customer", names: [w] },
        { key: "z", kind: "person", names: [z] },
        ...spokes.map((one, index) => ({
          key: `s${index}`,
          kind: "person" as const,
          names: [one],
        })),
      ],
      [
        ...spokes.map((_, index) =>
          relation("h", `s${index}`, `spoke ${index} uses H`, "used_by")
        ),
        relation("n", "h", "N uses H"),
        relation("n", "w", "N knows W"),
        relation("w", "z", "W knows Z", "contact"),
        relation("h", "z", "Z uses H", "used_by"),
        fact("z", "Z fact"),
      ]
    );

    await expect(stepsOf(reader, n)).resolves.toStrictEqual([
      "0|N knows W",
      "0|N uses H",
      "1|W knows Z",
      "2|Z fact",
      "2|Z uses H",
    ]);
  });

  it("gives a relation between two entities two steps out, and none leading a third", async () => {
    const group = unique("team");
    const reader = readerOf(unique("ann"), group);
    const [n, w, z, z2, q] = [word(), word(), word(), word(), word()];
    await remember(
      audience(group),
      [
        { key: "n", kind: "person", names: [n] },
        { key: "w", kind: "customer", names: [w] },
        { key: "z", kind: "person", names: [z] },
        { key: "z2", kind: "person", names: [z2] },
        { key: "q", kind: "customer", names: [q] },
      ],
      [
        relation("n", "w", "N knows W"),
        relation("w", "z", "W knows Z", "contact"),
        relation("w", "z2", "W knows Z2", "contact"),
        relation("z", "q", "Z knows Q, a third step out"),
        relation("z", "z2", "Z manages Z2", "manager"),
        fact("q", "Q fact, three out"),
      ]
    );

    await expect(stepsOf(reader, n)).resolves.toStrictEqual([
      "0|N knows W",
      "1|W knows Z",
      "1|W knows Z2",
      "2|Z manages Z2",
    ]);
  });
});

/** A seeded generator: the same draws for the same seed. */
const drawsOf = (seed: number) => {
  let state = seed;
  return (bound: number): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state % bound;
  };
};

/** A memory of a scenario, as the plain walk below reads it. */
interface Planned {
  statement: string;
  about: string;
  object?: string;
  add: number;
  visible: boolean;
  id: string;
}

/**
 * The entities way written out plainly, over the memories `planned` the
 * reader may read: reach from `named` one or two steps through entities
 * that aren't hubs; every fact of an entity reached, and every relation
 * whose two ends were reached, at the step of its nearer end (of its
 * other end when the nearer is a hub); nearest step first, then the
 * newest add, then by id from the last; at most `recallLimit`.
 */
const plainWalk = (planned: readonly Planned[], named: readonly string[]) => {
  const seen = planned.filter(({ visible }) => visible);
  const relationsOf = (key: string) =>
    seen.filter(
      ({ about, object }) =>
        object !== undefined && (about === key || object === key)
    );
  const hub = (key: string) => relationsOf(key).length > hubRelationsMax;
  const steps = new Map(named.map((key) => [key, 0]));
  for (let step = 0; step < stepsMax; step += 1) {
    // A snapshot: what this step adds is the next step's.
    const atStart = [...steps.entries()];
    for (const [key, at] of atStart) {
      if (at === step && !hub(key)) {
        for (const { about, object } of relationsOf(key)) {
          for (const end of [about, object ?? about]) {
            if (!steps.has(end)) {
              steps.set(end, step + 1);
            }
          }
        }
      }
    }
  }
  const stepOf = ({ about, object }: Planned): number | undefined => {
    const here = steps.get(about);
    if (object === undefined) {
      return here;
    }
    const there = steps.get(object);
    if (here === undefined || there === undefined) {
      return undefined;
    }
    const [near, nearAt, farAt] =
      here <= there ? [about, here, there] : [object, there, here];
    return nearAt < farAt && hub(near) ? farAt : nearAt;
  };
  return seen
    .flatMap((memory) => {
      const step = stepOf(memory);
      return step === undefined ? [] : [{ memory, step }];
    })
    .toSorted(
      (a, b) =>
        a.step - b.step ||
        b.memory.add - a.memory.add ||
        (a.memory.id < b.memory.id ? 1 : -1)
    )
    .slice(0, recallLimit)
    .map(({ memory, step }) => `${step}|${memory.statement}`);
};

/** A scenario's entity's kind, by its key. */
const kindOf = (key: string) =>
  key.startsWith("c") ? ("customer" as const) : ("person" as const);

/** The attribute a planned relation is filed under: a person's relation to themselves is `manager`. */
const attributeOf = (about: string, object: string): string => {
  if (about === object) {
    return "manager";
  }
  return about.startsWith("c") ? "contact" : "owns";
};

/** A planned memory as the add takes it. */
const toMemory = ({ about, object, statement }: Omit<Planned, "id">) =>
  object === undefined
    ? fact(about, statement)
    : fact(about, statement, { attribute: attributeOf(about, object), object });

describe("recall through memories, against a plain walk", () => {
  // Seeded scenarios: people and customers, a hub, random relations and
  // facts in two readable adds, and hidden ones between them (relations,
  // facts, and more than a hub's worth on one person). The entities way,
  // through the store's `find`, must give exactly what the plain walk
  // above gives over what the reader may read.
  it.each([1, 2, 3, 4, 5, 6])(
    "matches the plain walk (seed %i)",
    async (seed) => {
      const draw = drawsOf(seed);
      const [seenGroup, hiddenGroup] = [unique("seen"), unique("hidden")];
      const reader = readerOf(unique("ann"), seenGroup);
      const maker = readerOf(unique("maker"), seenGroup, hiddenGroup);
      const people = Array.from({ length: 6 }, (_, index) => `p${index}`);
      const customers = Array.from({ length: 6 }, (_, index) => `c${index}`);
      const spokes = Array.from(
        { length: hubRelationsMax + 1 },
        (_, index) => `s${index}`
      );
      const names = new Map(
        [...people, ...customers, ...spokes].map((key) => [key, word()])
      );
      const planned: Planned[] = [];
      const known = new Map<string, string>();
      const pairs = new Set<string>();
      const randomRelations = (
        count: number,
        add: number,
        visible: boolean
      ) => {
        const made: Omit<Planned, "id">[] = [];
        for (let index = 0; index < count; index += 1) {
          const person = people[draw(people.length)] ?? "p0";
          const customer = customers[draw(customers.length)] ?? "c0";
          const owns = draw(2) === 0;
          const [about, object] = owns
            ? [person, customer]
            : [customer, person];
          if (!pairs.has(`${about} ${object}`)) {
            pairs.add(`${about} ${object}`);
            made.push({
              statement: `${names.get(about)} ${owns ? "owns" : "contacts"} ${names.get(object)} ${add}`,
              about,
              object,
              add,
              visible,
            });
          }
        }
        return made;
      };
      // A person related to themselves (GRA-1742: a relation is a memory
      // about both its ends, here one): once a person, as `manager` holds
      // one value.
      const selfRelation = (add: number) => {
        const person = people[draw(people.length)] ?? "p0";
        if (pairs.has(`${person} ${person}`)) {
          return [];
        }
        pairs.add(`${person} ${person}`);
        return [
          {
            statement: `${names.get(person)} manages themselves ${add}`,
            about: person,
            object: person,
            add,
            visible: true,
          },
        ];
      };
      const randomFacts = (add: number, visible: boolean) =>
        [...people, ...customers]
          .filter(() => draw(3) === 0)
          .map((about) => ({
            statement: `${names.get(about)} note ${add} ${draw(1000)}`,
            about,
            add,
            visible,
          }));
      const add = async (
        memories: Omit<Planned, "id">[],
        group: string,
        first: boolean
      ) => {
        const keys = [
          ...new Set(
            memories.flatMap(({ about, object }) => [about, object ?? about])
          ),
        ];
        const { memories: ids, entities } = await remember(
          audience(group),
          keys.map((key) => ({
            key,
            ...(known.has(key) ? { id: known.get(key) ?? "" } : {}),
            kind: kindOf(key),
            names: [names.get(key) ?? ""],
          })),
          memories.map(toMemory),
          first ? undefined : maker
        );
        for (const [key, id] of Object.entries(entities)) {
          known.set(key, id);
        }
        for (const [index, memory] of memories.entries()) {
          planned.push({ ...memory, id: ids[index] ?? "" });
        }
      };
      // The first add makes every entity, the hub's spokes among them.
      await add(
        [
          ...[...people, ...customers].map((about) => ({
            statement: `${names.get(about)} exists`,
            about,
            add: 1,
            visible: true,
          })),
          ...spokes.map((spoke, index) => ({
            statement: `${names.get("c0")} contacts spoke ${index}`,
            about: "c0",
            object: spoke,
            add: 1,
            visible: true,
          })),
          ...randomRelations(10, 1, true),
          ...selfRelation(1),
          ...randomFacts(1, true),
        ],
        seenGroup,
        true
      );
      const hiddenCustomers = Array.from(
        { length: hubRelationsMax + 1 },
        (_, index) => `ch${index}`
      );
      for (const key of hiddenCustomers) {
        names.set(key, word());
      }
      await add(
        [
          ...randomRelations(6, 2, false),
          ...randomFacts(2, false),
          ...hiddenCustomers.map((customer) => ({
            statement: `${names.get("p1")} hidden owns ${names.get(customer)}`,
            about: "p1",
            object: customer,
            add: 2,
            visible: false,
          })),
        ].map((memory) => ({ ...memory, visible: false })),
        hiddenGroup,
        false
      );
      await add(
        [
          ...randomRelations(5, 3, true),
          ...selfRelation(3),
          ...randomFacts(3, true),
        ],
        seenGroup,
        false
      );
      const asked = [
        ...new Set([
          [...people, ...customers][draw(12)] ?? "p0",
          ...(draw(2) === 0
            ? [[...people, ...customers][draw(12)] ?? "c0"]
            : []),
        ]),
      ];
      const finding = await shared().find({
        question: asked.map((key) => names.get(key)).join(" and "),
        reader,
        budget: { tokens: 20_000 },
      });

      expect(
        finding.memories.entities.map(
          ({ step, statement }) => `${step}|${statement}`
        )
      ).toStrictEqual(plainWalk(planned, asked));
    }
  );
});

/** A CJK character of its own, by index. */
const cjk = (index: number) => String.fromCodePoint(0x4e_00 + index);

describe("recall through memories, long questions", () => {
  // A question at the contract's 2,000 characters answers, whatever its
  // words: what the question may name an entity by grows with its words,
  // never with every run of them (review round 6 of #2209).

  it.each([
    [
      "500 numbers",
      (name: string) =>
        `${name} ${Array.from({ length: 500 }, (_, index) => `${1000 + index}`).join(" ")}`,
    ],
    [
      "short words",
      (name: string) =>
        `${name} ${Array.from(
          { length: 700 },
          (_, index) =>
            `${["de", "het", "en", "ik", "je", "we", "op", "in", "is", "om"][index % 10]}${String.fromCodePoint(97 + (index % 26))}`
        ).join(" ")}`,
    ],
    [
      "1,000 spaced CJK characters",
      (name: string) =>
        `${name} ${Array.from({ length: 1000 }, (_, index) => cjk(index)).join(" ")}`,
    ],
    [
      "667 CJK characters with commas",
      (name: string) =>
        `${name} ${Array.from({ length: 667 }, (_, index) => `${cjk(index)},`).join(" ")}`,
    ],
  ] as const)(
    "answers a question of %s at 2,000 characters",
    async (_shape, ask) => {
      const group = unique("team");
      const reader = readerOf(unique("ann"), group);
      const name = word();
      await remember(
        audience(group),
        [{ key: "a", kind: "person", names: [name] }],
        [fact("a", `${name} keeps a note`)]
      );
      const question = ask(name).slice(0, 2000);
      const pack = await recallAs(reader, question);

      expect({
        length: question.length,
        found: statementsOf(pack).includes(`${name} keeps a note`),
      }).toStrictEqual({ length: 2000, found: true });
    }
  );
});

/**
 * Whether the question names `folded` (a folded name), written out
 * plainly: the name, between spaces, is in the question's words folded
 * as written or without the punctuation at either end of each word.
 */
const namesPlainly = (question: string, folded: string): boolean => {
  const words = question.split(/\s+/u).filter((one) => one.length > 0);
  const bare = words.map((one) =>
    one.replaceAll(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, "")
  );
  const written = ` ${foldName(words.join(" "))} `;
  const stripped = ` ${foldName(bare.join(" "))} `;
  return (
    hasTellingWord(folded) &&
    (written.includes(` ${folded} `) || stripped.includes(` ${folded} `))
  );
};

describe("recall through memories, the names a question holds", () => {
  // Punctuation between the two first words of a name: "Jan, de Vries"
  // holds "Jan de Vries" without its comma, and "Jan" and "de Vries" as
  // written; never "Jan Vries".
  it("finds a name whose first two words a comma parts in the question", async () => {
    const group = unique("team");
    const reader = readerOf(unique("ann"), group);
    const names = ["Jan", "Jan de", "Jan de Vries", "de Vries", "Jan Vries"];
    await remember(
      audience(group),
      names.map((name, index) => ({
        key: `n${index}`,
        kind: "person" as const,
        names: [name],
      })),
      names.map((name, index) => fact(`n${index}`, `named ${name}`))
    );
    const finding = await shared().find({
      question: "Jan, de Vries",
      reader,
      budget: { tokens: 20_000 },
    });

    expect(
      finding.memories.entities.map(({ statement }) => statement).toSorted()
    ).toStrictEqual(
      [
        "named Jan",
        "named Jan de",
        "named Jan de Vries",
        "named de Vries",
      ].toSorted()
    );
  });

  // A name of three words whose third begins with the last code point
  // (U+10FFFF) begins with its first two and a space as any other.
  it("finds a name of more than two words whatever its next character", async () => {
    const group = unique("team");
    const reader = readerOf(unique("ann"), group);
    const name = `${word()} ${word()} \u{10FFFF}${word()}`;
    await remember(
      audience(group),
      [{ key: "n", kind: "person", names: [name] }],
      [fact("n", "named at the last code point")]
    );

    await expect(byEntitiesOf(reader, `who is ${name}`)).resolves.toStrictEqual(
      ["named at the last code point"]
    );
  });

  // The entities way finds the entities a question names by a seek on
  // their names' first words; it must find exactly those the plain test
  // above finds, over generated names and questions: accents, marks that
  // fold into a space ("x´y" is "x y"), punctuation, scripts, case.
  const tokens = [
    "Anna",
    "anna",
    "O'Brien",
    "Jean-Luc",
    "Müller",
    "Muller",
    "Zoë",
    "Straße",
    "東京",
    "東京タワー",
    "(Acme)",
    "Acme,",
    "Inc.",
    "e.g.",
    "x´y",
    "x",
    "y",
    "ﬁne",
    "İstanbul",
    "a",
    "b",
    "&",
    "C++",
    "'s",
    "Jan",
    "Jan,",
    "de",
    "Vries",
    "de.",
  ];

  it.each([1, 2, 3, 4, 5])(
    "finds exactly the telling names a question holds (seed %i)",
    async (seed) => {
      const draw = drawsOf(seed);
      const pick = () => tokens[draw(tokens.length)] ?? "a";
      const phrase = (most: number) =>
        Array.from({ length: 1 + draw(most) }, pick).join(
          draw(2) === 0 ? " " : "  "
        );
      const differences: string[] = [];
      for (let round = 0; round < 12; round += 1) {
        const group = unique("team");
        const reader = readerOf(unique("ann"), group);
        const question = phrase(8);
        // Names of one, two and three words sharing the question's first
        // words, as written and without their punctuation, and two more.
        const asked = question.split(/\s+/u).filter((one) => one.length > 0);
        const start = draw(Math.max(1, asked.length));
        const runs = [1, 2, 3].map((length) =>
          asked.slice(start, start + length)
        );
        const names = [
          ...runs.map((run) => run.join(" ")),
          ...runs.map((run) =>
            run
              .map((one) =>
                one.replaceAll(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, "")
              )
              .join(" ")
          ),
          ...Array.from({ length: 2 }, () => phrase(3)),
        ].filter((name) => /\S/u.test(name));
        // oxlint-disable-next-line no-await-in-loop -- one scenario at a time
        await remember(
          audience(group),
          names.map((name, index) => ({
            key: `n${index}`,
            kind: "customer" as const,
            names: [name],
          })),
          names.map((_, index) => fact(`n${index}`, `name ${index}`))
        );
        // oxlint-disable-next-line no-await-in-loop -- one scenario at a time
        const finding = await shared().find({
          question,
          reader,
          budget: { tokens: 20_000 },
        });
        const found = finding.memories.entities
          .map(({ statement }) => statement)
          .toSorted();
        const expected = names
          .flatMap((name, index) =>
            namesPlainly(question, foldName(name)) ? [`name ${index}`] : []
          )
          .toSorted();
        if (JSON.stringify(found) !== JSON.stringify(expected)) {
          differences.push(
            JSON.stringify({ question, names, found, expected })
          );
        }
      }

      expect(differences).toStrictEqual([]);
    }
  );
});

// Confirmations only count as the reader can see them at the requested
// moment. A new rival can invalidate even the reader's own confirmation.
const dispute = async (count = 2) => {
  const group = unique("team");
  const ada = { person: unique("ada"), groups: [group] };
  const bea = { person: unique("bea"), groups: [group] };
  const [topic, name] = [word(), word()];
  const { memories, entities } = await remember(
    audience(group),
    [{ key: "a", kind: "customer", names: [name] }],
    Array.from({ length: count }, (_, index) =>
      fact(
        "a",
        `The ${topic} depot has status ${index}`,
        {
          attribute: "status",
          value: String(index),
        },
        unique("writer")
      )
    )
  );
  const ids = memories.toSorted().toReversed();
  const lower = ids.at(-1) ?? "";
  const initial = await recallAs(ada, topic);
  const before = initial.memories[0]?.learnedAt;
  if (!before) {
    throw new Error("Missing disputed memory");
  }
  for (const memory of ids) {
    // oxlint-disable-next-line no-await-in-loop -- confirm each side in order
    await expect(
      shared().confirmMemory({ memory, reader: memory === lower ? ada : bea })
    ).resolves.toBe("done");
  }
  return {
    ada,
    bea,
    group,
    topic,
    name,
    entity: entities.a ?? "",
    ids,
    lower,
    before,
  };
};

const idsOf = (pack: Pack) => pack.memories.map(({ memory }) => memory);

describe("ordering confirmed memories", () => {
  it("puts the reader's confirmation first at both the words and entities cutoffs", async () => {
    const { ada, bea, topic, name, ids, lower, before } = await dispute(
      recallLimit + 1
    );
    for (const reader of [ada, bea]) {
      const expected = (reader === ada ? [lower, ...ids] : ids).slice(
        0,
        recallLimit
      );
      const request = {
        reader,
        question: `${topic} ${name}`,
        budget: { tokens: 20_000 },
      };
      const automatic = { ...request, companyGroups: reader.groups };
      // The company entity cut must use the private reader's ordering,
      // but never a confirmation made after the requested moment.
      // oxlint-disable-next-line no-await-in-loop -- check each reader's cut
      const [explicit, current, historical] = await Promise.all([
        shared().find(request),
        shared().find(automatic),
        shared().find({ ...automatic, asOf: before }),
      ]);
      for (const { memories } of [explicit, current]) {
        expect(memories.words.map(({ id }) => id)).toStrictEqual(expected);
        expect(memories.entities.map(({ id }) => id)).toStrictEqual(expected);
      }
      expect(historical.memories.entities.map(({ id }) => id)).toStrictEqual(
        ids.slice(0, recallLimit)
      );
    }
  });

  it("prefers newer confirmed evidence until it expires, even after the reader confirms an older side", async () => {
    const group = unique("team");
    const ada = { person: unique("ada"), groups: [group] };
    const bea = { person: unique("bea"), groups: [group] };
    const [topic, route, name] = [word(), word(), word()];
    const until = new Date(Date.now() + 60_000);
    const first = await remember(
      audience(group),
      [{ key: "a", kind: "customer", names: [name] }],
      [
        fact(
          "a",
          `The ${topic} depot accepts ${route}`,
          { attribute: "status", value: "open" },
          unique("writer")
        ),
      ]
    );
    const second = await remember(
      audience(group),
      [{ key: "a", kind: "customer", id: first.entities.a ?? "" }],
      [
        fact(
          "a",
          `The ${topic} depot is closed`,
          { attribute: "status", value: "closed", validUntil: until },
          unique("writer")
        ),
      ]
    );
    const [older = ""] = first.memories;
    const [newer = ""] = second.memories;
    await expect(
      shared().confirmMemory({ reader: bea, memory: newer })
    ).resolves.toBe("done");
    await expect(
      shared().confirmMemory({ reader: ada, memory: older })
    ).resolves.toBe("done");
    expect(idsOf(await recallAs(ada, topic))).toStrictEqual([newer, older]);
    expect(idsOf(await recallAs(ada, `${topic} ${route}`))).toStrictEqual([
      older,
      newer,
    ]);
    expect(idsOf(await recallAs(ada, topic, { asOf: until }))).toStrictEqual([
      older,
    ]);
  });

  it("uses the latest visible confirmation when someone else confirms the same side", async () => {
    const { ada, bea, topic, lower, ids } = await dispute();
    const first = await recallAs(ada, topic);
    await expect(
      shared().confirmMemory({ reader: bea, memory: lower })
    ).resolves.toBe("done");
    const next = await recallAs(ada, topic);
    expect(idsOf(first)).toStrictEqual(ids.toReversed());
    expect(idsOf(next)).toStrictEqual(ids);
  });

  it("returns to stable order before confirmation and when a new rival invalidates both confirmations", async () => {
    const { ada, group, topic, name, ids, lower, entity, before } =
      await dispute();
    const order = async (question: string, asOf?: Date) => {
      const pack = await recallAs(ada, question, asOf ? { asOf } : {});
      return pack.memories
        .filter(({ memory }) => ids.includes(memory))
        .map(({ memory, confirmed }) => [memory, confirmed]);
    };
    const stable = ids.map((id) => [id, false]);
    const personal = ids.toReversed().map((id) => [id, true]);
    await expect(order(topic, before)).resolves.toStrictEqual(stable);
    const read = await shared().readMemories({ reader: ada, entity });
    const at = read.memories.find(({ id }) => id === lower)?.confirmed?.at;
    if (!at) {
      throw new Error("Missing confirmation");
    }
    await expect(
      shared().confirmMemory({ reader: ada, memory: lower })
    ).resolves.toBe("done");
    await expect(order(topic, at)).resolves.toStrictEqual(personal);
    await remember(
      audience(group),
      [{ key: "a", kind: "customer", id: entity }],
      [
        fact(
          "a",
          `The ${topic} depot is on hold`,
          { attribute: "status", value: "hold" },
          unique("writer")
        ),
      ]
    );
    await expect(order(topic)).resolves.toStrictEqual(stable);
    await expect(order(name, at)).resolves.toStrictEqual(personal);
  });
});
