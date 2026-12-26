import type { NewEntity, NewMemory, Reader } from "@grasp-os/brain/contract";
import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  questionMaxLength,
  recallLimit,
  valueMaxLength,
} from "../src/contract.ts";
import { maxIdentityRows, memoryProjection } from "../src/identity.ts";
import { foldName } from "../src/words.ts";
import {
  audience,
  fact,
  readerOf,
  word,
  remember,
  readableIds,
} from "./entity-helpers.ts";
import { recallFrom, recallInChat } from "./recalls.ts";
import { countSqlReads } from "./rows-read.ts";

// What reading memories costs the store, against what the question is not
// about. Statements over memories (memories.ts `memoriesSql`) and the
// entities way (recall-memories.ts) read the memories they are asked
// about, through the indexes: never a scan of the whole table, so other
// memories, readable or hidden, cost a read nothing. Held by cost, as
// recall-cost.test.ts holds the search ways: the rows the store's SQL
// reads, as workerd counts them (each cursor's `rowsRead`), through the
// store's public methods, must stay flat as unrelated memories are added:
// within `seekMargin` rows, what an index seek touches more as the trees
// grow deeper (measured: 3 rows after 1,000 memories, 3 after 2,000),
// where a scan of them would read a row or more for each. And the entities
// way reads no further step once the nearer steps fill its list: facts
// added two steps out cost it nothing either. An add links its names by
// their exact names (identity.ts): what it reads is the
// same however many names the store holds.

/** The shared store, from empty storage, its SQL's reads counted. */
const countedStore = async () => {
  await reset();
  const stub = env.BRAIN_STORE.getByName("brain");
  const { measureSql, rowsReadBy } = await countSqlReads(stub);
  return { stub, rowsReadBy, measureSql };
};

type Store = Awaited<ReturnType<typeof countedStore>>["stub"];

/**
 * Rows an index seek may read more as the indexes grow deeper: a scan of
 * what was added would read 1,000 or more here, a hub's relations 4,900,
 * the far step's read 60.
 */
const seekMargin = 8;

/**
 * How many unrelated memories or names the tests grow the store to, in
 * all, a step at a time: a scan of them would read a row or more for
 * each, past `seekMargin` a hundred times over at the first step already.
 */
const grownSizes = [1000, 3000];

/**
 * Rows the walk over the question's words may read a step (a run of
 * them): the run's next word, the probe of the index of names for a name
 * beginning with the run, and the seek of the run, with what the other
 * ways read more for a long question (measured: 3.5 to 4 rows a step).
 */
const rowsPerStep = 5;

/** Whether `rows` is within `seekMargin` of `alone`, and never fewer. */
const flat = (alone: number, rows: number): boolean =>
  rows >= alone && rows - alone <= seekMargin;

/**
 * Adds `count` memories about entities of their own, each with a name of
 * its own unless given a shared single word, readable by `group`,
 * a hundred an add.
 */
const unrelated = async (
  stub: Store,
  group: string,
  count: number,
  name?: string
): Promise<void> => {
  for (let start = 0; start < count; start += 100) {
    const keys = Array.from({ length: 100 }, (_, index) => `u${index}`);
    // oxlint-disable-next-line no-await-in-loop -- one add at a time
    await stub.addMemories({
      change: crypto.randomUUID(),
      access: audience(group),
      entities: keys.map((key) => ({
        key,
        kind: "person",
        names: [name ?? word()],
      })),
      memories: keys.map((key) => fact(key, `unrelated ${start} ${key}`)),
    });
  }
};

/**
 * The rows `ask` reads alone, then with `sizes` (in all) unrelated
 * memories, half readable by `group` and half hidden from the reader.
 */
const rowsAsUnrelatedGrow = async (
  stub: Store,
  rowsReadBy: (ask: () => Promise<unknown>) => Promise<number>,
  group: string,
  ask: () => Promise<unknown>
): Promise<number[]> => {
  const hidden = `hidden-${crypto.randomUUID()}`;
  const rows = [await rowsReadBy(ask)];
  let have = 0;
  for (const size of grownSizes) {
    // oxlint-disable-next-line no-await-in-loop -- one size at a time
    await unrelated(stub, group, (size - have) / 2);
    // oxlint-disable-next-line no-await-in-loop -- one size at a time
    await unrelated(stub, hidden, (size - have) / 2);
    have = size;
    // oxlint-disable-next-line no-await-in-loop -- one size at a time
    rows.push(await rowsReadBy(ask));
  }
  return rows;
};

/**
 * Adds `count` relations of the hub `hub` (an existing person's or
 * customer's id) to entities of their own: from it (`out`, a person who
 * owns customers) or to it (`in`, people who own the customer), 99 an
 * add.
 */
const hubRelations = async (
  stub: Store,
  group: string,
  maker: Reader,
  hub: { id: string; kind: "person" | "customer" },
  count: number,
  direction: "out" | "in"
): Promise<void> => {
  for (let start = 0; start < count; start += 99) {
    const keys = Array.from(
      { length: Math.min(99, count - start) },
      (_, index) => `o${index}`
    );
    // oxlint-disable-next-line no-await-in-loop -- one add at a time
    await stub.addMemories({
      change: crypto.randomUUID(),
      access: audience(group),
      reader: maker,
      entities: [
        {
          key: "h",
          id: hub.id,
          kind: hub.kind,
          names: ["Central office"],
          identifiers: [{ type: "email", value: "office@hub.test" }],
        },
        ...keys.map((key) => ({
          key,
          kind:
            direction === "out" ? ("customer" as const) : ("person" as const),
          names: [],
        })),
      ],
      memories: keys.map((key, index) =>
        direction === "out"
          ? fact("h", `the hub owns ${start + index}`, {
              attribute: "owns",
              object: key,
            })
          : fact(key, `${start + index} owns the hub`, {
              attribute: "owns",
              object: "h",
            })
      ),
    });
  }
};

/** Adds `memories` about `entities` to `stub`, readable by `group`. */
const add = async (
  stub: Store,
  group: string,
  entities: NewEntity[],
  memories: NewMemory[]
) =>
  await stub.addMemories({
    change: crypto.randomUUID(),
    access: audience(group),
    entities,
    memories,
  });

/** A find of `question` as `reader`. */
const finding = async (stub: Store, reader: Reader, question: string) =>
  await stub.find({ question, reader, budget: { tokens: 20_000 } });

const namedPerson = (key: string, ...names: string[]): NewEntity => ({
  key,
  kind: "person",
  names,
});

const account = (key: string): NewEntity => ({
  key,
  kind: "customer",
  names: [],
});

const interleavedRelations = async (
  kind: "connected" | "independent" | "paired" | "oversized"
) => {
  const { stub, measureSql } = await countedStore();
  const group = "team:gaps";
  const reader = readerOf("member", group);
  const name = "Jan Smit";
  const pins: string[] = [];
  const batches = { connected: 4, independent: 4, paired: 6, oversized: 8 }[
    kind
  ];
  for (let batch = 0; batch < batches; batch += 1) {
    const keys = Array.from({ length: 100 }, (_, index) => `p${index}`);
    const nameFor = (key: string) => {
      if (kind === "paired" || kind === "oversized") {
        return `${name} ${batch % 2}`;
      }
      return kind === "connected" ? name : `${name} ${batch} ${key}`;
    };
    // oxlint-disable-next-line no-await-in-loop -- interleave physical anchors
    const added = await add(
      stub,
      group,
      keys.map((key, index) => ({
        key,
        kind: "person",
        names: [index % 2 === 0 ? nameFor(key) : "Other"],
      })),
      keys.flatMap((key, index) =>
        index % 2 === 0
          ? [fact(key, "Supervises", { object: `p${index + 1}` })]
          : []
      )
    );
    pins.push(...added.memories);
  }
  const request = { name, reader };
  const find = async () => await stub.findEntities(request);
  const before = await find();
  // Complete the relations by id, each to an unrelated anchor in
  // a gap between two mentions. No pair of mentions is ever found.
  await runInDurableObject(stub, (_instance, state) => {
    state.storage.sql.exec(
      `INSERT INTO memories
        (id,entity,object,value_key,one_value,type,statement,writer,writer_subject,
        lineage,lineage_order,speaker,learned_at,readers)
        SELECT a.id||b.id,a.entity,t.entity,a.value_key||e.id,0,a.type,'Unrelated',
          a.writer,a.writer_subject,a.lineage,0,a.speaker,a.learned_at,a.readers
        FROM memories a JOIN entity_names n ON n.memory=a.row
        CROSS JOIN memories b JOIN entity_names t ON t.memory=b.row
        JOIN entities e ON e.row=t.entity
        WHERE n.value LIKE ? AND t.value='Other' AND t.entity<>a.object
          ${kind === "oversized" ? "AND n.value='Jan Smit 0' AND EXISTS (SELECT 1 FROM entity_names x WHERE x.memory=b.row AND x.value='Jan Smit 1')" : ""}`,
      `${name}%`
    );
  });
  return { stub, group, reader, pins, before, find, measureSql };
};

// Use the common directory's ids so the reports themselves add no
// private evidence. The second left report restates the first on an alias.
const teamReports = async (
  stub: Store,
  group: string,
  reader: Reader,
  writer: string
) => {
  const { entities } = await add(
    stub,
    group,
    [
      { key: "a", kind: "person", names: ["Jan Smit 0"] },
      { key: "b", kind: "person", names: ["Jan Smit 1"] },
      { key: "alias", kind: "person", names: ["Other spelling"] },
    ],
    [fact("a", "Directory"), fact("b", "Directory"), fact("alias", "Directory")]
  );
  await add(
    stub,
    group,
    [
      {
        key: "alias",
        kind: "person",
        id: entities.alias,
        names: ["Jan Smit 0"],
      },
    ],
    [fact("alias", "Spelling")]
  );
  return async (from: number, repeat = false) => {
    const left = from === 0;
    const a = repeat ? entities.alias : entities.a;
    return await stub.addMemories({
      change: crypto.randomUUID(),
      access: audience(left ? "left" : "right"),
      reader,
      entities: [
        { key: "a", kind: "person", id: left ? a : entities.b },
        { key: "b", kind: "person", id: left ? entities.b : a },
      ],
      memories: [fact("a", "Reports", { object: "b" }, writer)],
    });
  };
};

describe("what reading memories costs", () => {
  it("seeks a rare lowercase name through the reader's passage index", async () => {
    const { stub, rowsReadBy } = await countedStore();
    const access = audience("company");
    const reader = readerOf("ann", "company");
    await remember(
      access,
      [{ key: "a", kind: "project", names: ["Drift"] }],
      [fact("a", "Glacier")]
    );
    const addSource = async (source: string, text: string) =>
      await stub.addSource({ source, change: source, text, access });
    await addSource("drawing:one", "The boats drift offshore.");
    const measure = async () =>
      await rowsReadBy(async () => {
        const result = await stub.find({
          question: "drift",
          only: "memories",
          reader,
          budget: { tokens: 1800 },
        });
        expect(
          result.memories.entities.map(({ statement }) => statement)
        ).toStrictEqual(["Glacier"]);
      });
    const before = await measure();
    await addSource(
      "drawing:many",
      Array.from(
        { length: 1000 },
        (_, index) => `# Port ${index}\n\nHarbour instructions.`
      ).join("\n\n")
    );
    await expect(measure()).resolves.toBeLessThanOrEqual(before + seekMargin);
  });

  it("reuses identified relation ends per source audience or writer", async () => {
    const { stub } = await countedStore();
    const group = "team:sales";
    const reader = readerOf("member", group, "team:restricted");
    const name = "Jan de Vries";
    const email = { type: "email" as const, value: "jan@office.test" };
    const ref = { type: "ref" as const, value: "directory:jan" };
    const statements = [
      "Jan de Vries leads procurement",
      "Anna emailed Jan de Vries",
      "Jan de Vries runs forecasting",
    ];
    const { source, version } = await stub.addSource({
      source: "roster",
      change: "roster",
      access: audience(group),
      text: statements.join("\n"),
    });
    const restricted = await stub.addSource({
      source: "sales",
      change: "sales",
      access: audience("team:restricted"),
      text: statements.join("\n"),
    });
    const sample: string[] = [];
    for (let part = 0; part < 50; part += 1) {
      const keys = Array.from({ length: 90 }, (_, i) => `p${i}`);
      const alternate = part % 8 < 4;
      const identifiers = alternate ? [email, ref] : [ref, email];
      const versionOf = part % 4 === 0 ? restricted : { source, version };
      // oxlint-disable-next-line no-await-in-loop -- each batch asserts the same evidence again
      const added = await add(
        stub,
        group,
        [
          {
            key: "anna",
            kind: "person",
            names: ["Anna Smit"],
            identifiers: [{ type: "ref", value: "directory:anna" }],
          },
          ...keys.map((key, index) => ({
            key,
            kind: "person" as const,
            names: [alternate ? name : name.toUpperCase()],
            identifiers: index % 3 === 2 ? identifiers : [email],
          })),
        ],
        keys.map((key, index) => {
          const statement = statements[index % 3] ?? "";
          return fact(index % 3 === 1 ? "anna" : key, statement, {
            ...(index % 3 === 1 ? { object: key } : {}),
            basis:
              part % 4 < 2
                ? { kind: "source", ...versionOf, quote: statement }
                : { kind: "writer", writer: `app:${part % 4}` },
          });
        })
      );
      sample.push(...added.memories.slice(0, 3));
    }
    const anchors = await runInDurableObject(
      stub,
      (_instance, state) =>
        state.storage.sql
          .exec<{ total: number }>("SELECT count(*) AS total FROM entities")
          .one().total
    );
    const { entities } = await stub.findEntities({ reader, identifier: email });
    expect({ anchors, cards: entities.length }).toStrictEqual({
      // Anna and two signatures for Jan, in each of four scopes.
      anchors: 12,
      cards: 1,
    });
    const entity = entities[0]?.id ?? "";
    const card = await stub.readCard({ reader, entity });
    expect(card).not.toBeNull();
    const names = await stub.readEntityNames({ reader, entity });
    expect(names.names).toHaveLength(3);
    const held = await stub.readableMemories({ reader, memories: sample });
    expect(held.map((item) => item.object ?? item.about)).toStrictEqual(
      sample.map(() => entity)
    );
    const pack = await recallFrom(stub, {
      reader,
      question: name,
      budget: { tokens: 4000 },
    });
    expect(
      pack.memories.some(
        (item) => item.about === entity || item.object === entity
      )
    ).toBeTruthy();
  }, 120_000);

  it("ranks a word shared by more than 8,192 unrelated anchors", async () => {
    const { stub } = await countedStore();
    const group = "team:wide";
    await unrelated(stub, group, 8200);
    const pack = await recallFrom(stub, {
      reader: readerOf("member", group),
      question: "unrelated",
      budget: { tokens: 4000 },
    });
    expect(pack.memories.length).toBeGreaterThan(0);
    expect(pack.memories[0]?.statement).toContain("unrelated 8100");
  }, 120_000);

  it("skips identity walks for retired word matches", async () => {
    const { stub, measureSql } = await countedStore();
    const group = "team:retired";
    const reader = readerOf("writer", group);
    const report = await add(
      stub,
      group,
      [{ key: "p", kind: "person", names: ["Anna Smit"] }],
      [fact("p", "Forecasting")]
    );
    await stub.retireMemory({
      reader,
      writer: "writer",
      change: "retire",
      memory: report.memories[0] ?? "",
    });
    const ask = async () =>
      await measureSql(async () => {
        const result = await finding(stub, reader, "Forecasting");
        expect(result.memories.words).toStrictEqual([]);
      });
    const before = await ask();
    const keys = Array.from({ length: 100 }, (_, i) => `alias${i}`);
    await add(
      stub,
      group,
      keys.map((key) => ({ key, kind: "person", names: ["Anna Smit"] })),
      keys.map((key) => fact(key, "Directory"))
    );
    const after = await ask();
    expect(after.rows).toBeLessThanOrEqual(before.rows + seekMargin);
    expect(after.statements).toBeLessThanOrEqual(before.statements);
  });

  it("fills a writer page past replaced and restated memories on aliases", async () => {
    const { stub } = await countedStore();
    const group = "team:sales";
    const reader = readerOf("writer", group);
    const person = {
      key: "person",
      kind: "person" as const,
      names: ["Anna Smit"],
    };
    const report = fact("person", "Reports to", { object: "manager" });
    const manager = {
      key: "manager",
      kind: "person" as const,
      names: ["Jan de Vries"],
    };
    const first = await add(
      stub,
      group,
      [person, manager],
      [report, fact("person", "Old role")]
    );
    const middle = await add(
      stub,
      group,
      [person],
      [fact("person", "Works here")]
    );
    const latest = await add(stub, group, [person, manager], [report]);
    const replacement = await stub.addMemories({
      reader,
      change: crypto.randomUUID(),
      access: audience(group),
      entities: [{ ...person, id: first.entities.person }],
      memories: [
        fact("person", "New role", { replaces: first.memories.slice(1) }),
      ],
    });
    const request = { writer: "writer", reader };
    const page = await stub.listWritten({ ...request, limit: 1 });
    expect(page.memories.map(({ id }) => id)).toStrictEqual(middle.memories);
    const next = await stub.listWritten({
      ...request,
      limit: 2,
      after: page.next,
    });
    expect(next.memories.map(({ id }) => id)).toStrictEqual([
      ...latest.memories,
      ...replacement.memories,
    ]);
    expect(next.more).toBeFalsy();
    await stub.retireMemory({
      reader,
      writer: "writer",
      change: crypto.randomUUID(),
      memory: replacement.memories[0] ?? "",
      undo: true,
    });
    const undone = await stub.listWritten({ ...request, limit: 1 });
    expect(undone.memories.map(({ id }) => id)).toStrictEqual(
      first.memories.slice(1)
    );
  });

  it("skips a thousand superseded name-only anchors across writer batches", async () => {
    const { stub, measureSql } = await countedStore();
    const group = "team:aliases";
    const reader = readerOf("writer", group);
    const measure = async (parts: number) => {
      let latest: string | undefined;
      const keys = Array.from({ length: 100 }, (_, i) => `entry${i}`);
      for (let part = 0; part < parts; part += 1) {
        // oxlint-disable-next-line no-await-in-loop -- successive reports from one writer
        const batch = await add(
          stub,
          group,
          keys.map((key) => ({ key, kind: "person", names: ["Anna Smit"] })),
          keys.map((key) => fact(key, "Works here"))
        );
        latest = batch.memories.at(-1);
      }
      return await measureSql(async () => {
        const page = await stub.listWritten({
          writer: "writer",
          reader,
          limit: 1,
        });
        expect(page.memories.map(({ id }) => id)).toStrictEqual([latest]);
        expect(page.more).toBeFalsy();
      });
    };
    const few = await measure(2);
    const many = await measure(8);
    expect(many.rows).toBeLessThan(7 * few.rows);
    expect(many.statements).toBeLessThan(2 * few.statements);
  }, 120_000);

  it("pages a hub with more neighbours than one identity walk", async () => {
    const { stub, measureSql } = await countedStore();
    const group = "team:hub";
    const reader = readerOf("reader", group);
    const { entities } = await add(
      stub,
      group,
      [{ key: "h", kind: "person", names: ["Central office"] }],
      [fact("h", "Open")]
    );
    const hub = { id: entities.h ?? "", kind: "person" as const };
    const doc = await stub.addSource({
      source: "roster",
      change: "roster",
      access: audience(group),
      text: "Roster",
    });
    await add(
      stub,
      group,
      [{ key: "h", kind: "person", names: ["Central office"] }],
      [
        fact("h", "Roster", {
          basis: { kind: "source", ...doc, quote: "Roster" },
        }),
      ]
    );
    const history = async () => {
      const page = await stub.readVersionChange({ ...doc, reader });
      expect(page?.entities).toMatchObject([{ id: hub.id, firstSeen: false }]);
    };
    await hubRelations(stub, group, reader, hub, 100, "out");
    // Every relation repeats the hub's name. Deduct the cost of
    // choosing its earliest visible spelling, also paid by readEntity.
    const historyCost = async () => {
      const total = await measureSql(history);
      const naming = await measureSql(
        async () => await stub.readEntity({ reader, entity: hub.id })
      );
      return total.rows - naming.rows;
    };
    const before = await historyCost();
    await hubRelations(stub, group, reader, hub, 8100, "out");
    const after = await historyCost();
    expect(after).toBeLessThanOrEqual(before + seekMargin);
    const request = { entity: hub.id, reader, limit: 2 };
    const cost = await measureSql(async () => {
      const card = await stub.readCard(request);
      const first = await stub.readMemories(request);
      const next = await stub.readMemories({ ...request, after: first.next });
      expect(card?.relations.map(({ memory }) => memory.id)).toStrictEqual(
        first.memories.map(({ id }) => id)
      );
      expect(
        new Set([...first.memories, ...next.memories].map(({ id }) => id)).size
      ).toBe(4);
    });
    // Three reads, each scanning the repeated names and sorting the
    // card's own reports, but resolving only a page of opposite ends.
    // Measured with an alias: 247,515 rows and 60 statements in total.
    expect(cost.rows).toBeLessThan(3 * 8200 * 12);
    expect(cost.statements).toBeLessThan(3 * 24);
  }, 120_000);

  it("reads a writer page past a thousand restatements on one anchor", async () => {
    const { stub, measureSql } = await countedStore();
    const group = "team:sales";
    const reader = readerOf("writer", group);
    const person = {
      key: "a",
      kind: "person" as const,
      names: ["Anna Smit"],
      identifiers: [{ type: "ref" as const, value: "hr:anna" }],
    };
    const measure = async (batches: number) => {
      let last: string | undefined;
      for (let part = 0; part < batches; part += 1) {
        // oxlint-disable-next-line no-await-in-loop -- successive reports from one writer
        const added = await add(
          stub,
          group,
          [person],
          Array.from({ length: 100 }, () => fact("a", "Works here"))
        );
        last = added.memories.at(-1);
      }
      return await measureSql(async () => {
        const page = await stub.listWritten({
          writer: "writer",
          reader,
          limit: 1,
        });
        expect(page.memories.map(({ id }) => id)).toStrictEqual([last]);
        expect(page.more).toBeFalsy();
      });
    };
    const few = await measure(2);
    const many = await measure(8);
    expect(many.statements).toBeLessThan(2 * few.statements);
    expect(many.rows).toBeLessThan(7 * few.rows);
  });

  it("pages a writer's memories across more than 8,192 unrelated anchors", async () => {
    const { stub, rowsReadBy } = await countedStore();
    const group = "team:wide";
    await unrelated(stub, group, 200);
    const request = { writer: "writer", reader: readerOf("writer", group) };
    const first = await stub.listWritten({ ...request, limit: 1 });
    expect(first.memories).toHaveLength(1);
    expect(first.more).toBeTruthy();
    const read = async () =>
      await stub.listWritten({ ...request, limit: 1, after: first.next });
    const few = await rowsReadBy(read);
    await unrelated(stub, group, 8000);
    const many = await rowsReadBy(read);
    expect(flat(few, many)).toBeTruthy();
    const second = await stub.listWritten({
      ...request,
      limit: 1,
      after: first.next,
    });
    const both = await stub.listWritten({ ...request, limit: 2 });
    expect(both.memories).toHaveLength(2);
    expect([...first.memories, ...second.memories]).toStrictEqual(
      both.memories
    );
  }, 120_000);

  it("ranks more than 8,192 separate people matching one single-word name", async () => {
    const { stub } = await countedStore();
    const group = "team:wide";
    await unrelated(stub, group, 8200, "Jan");
    const pack = await recallFrom(stub, {
      reader: readerOf("member", group),
      question: "Jan",
      budget: { tokens: 4000 },
    });
    expect(pack.memories).toHaveLength(recallLimit);
    expect(pack.memories[0]?.statement).toContain("unrelated 8100");
  }, 120_000);

  it("keeps a retired bridge on its own card across split reads in either order", async () => {
    const { stub } = await countedStore();
    const group = "team:split";
    const reader = readerOf("member", group);
    const left = { type: "email" as const, value: "left@office.test" };
    const right = { type: "email" as const, value: "right@office.test" };
    const mention = async (statement: string, identifiers: (typeof left)[]) =>
      await add(
        stub,
        group,
        [{ key: "p", kind: "person", names: [], identifiers }],
        [fact("p", statement)]
      );
    await mention("Left", [left]);
    await mention("Right", [right]);
    const bridge = await mention("Together", [left, right]);
    const memory = bridge.memories[0] ?? "";
    await stub.retireMemory({
      reader,
      writer: "writer",
      change: "retire",
      memory,
    });
    // Force a split between the live holders. Only the batch seeded
    // with the retired mention can see both matches for its identifiers.
    await unrelated(stub, group, 8200);
    const result = await runInDurableObject(stub, (_instance, state) => {
      const { sql } = state.storage;
      const anchors = sql
        .exec<{ entity: number }>("SELECT entity FROM memories ORDER BY row")
        .toArray()
        .map(({ entity }) => entity);
      const [first, second, retired, ...others] = anchors;
      if (
        first === undefined ||
        second === undefined ||
        retired === undefined
      ) {
        throw new Error("Missing bridge or live holders");
      }
      const seeds = [first, retired, ...others, second];
      return [seeds, seeds.toReversed()].map(
        (batch) =>
          memoryProjection(
            sql,
            reader,
            Number.MAX_SAFE_INTEGER,
            batch,
            undefined,
            false
          )<{ entity: number }>(
            "SELECT entity FROM memories WHERE id=?",
            memory
          ).one().entity === retired
      );
    });
    expect(result).toStrictEqual([true, true]);
  }, 120_000);

  it("stops a walk with too many gaps between possible relation ends", async () => {
    const { before, find } = await interleavedRelations("connected");
    expect(before.entities).toHaveLength(1);
    await expect(find()).rejects.toThrow("Too many relation checks");
  });

  it("lists the safe prefix before a dense directory and takes back an unrelated report", async () => {
    const { stub, group } = await interleavedRelations("connected");
    const writer = "supervisor";
    const reader = readerOf(writer, group, "team");
    const request = { writer, reader, commonGroup: group };
    const role = async (name: string, team: string) =>
      await add(
        stub,
        team,
        [{ key: "p", kind: "person", names: [name] }],
        [fact("p", "Sales", { attribute: "role", value: "Sales" }, writer)]
      );
    const prefix = await role("Anna Smit", "team");
    await role("Jan Smit", "team");
    const target = await role("Tim Jones", group);
    const page = await stub.listWritten(request);
    expect([page.more, page.memories.map(({ id }) => id)]).toStrictEqual([
      true,
      prefix.memories,
    ]);
    const resume = async () =>
      await stub.listWritten({ ...request, after: page.next });
    await expect(resume()).rejects.toThrow("Too many relation checks");
    const retired = await stub.retireWritten({
      writer,
      memory: target.memories[0] ?? "",
      commonGroup: group,
      change: "withdraw",
    });
    expect(retired?.change).toBe("withdraw");
  });

  it.each(["shared", "separate", "reader only"])(
    "pages distinct destination sets within the writer relation budget (%s)",
    async (mode) => {
      const { stub, group, measureSql } = await interleavedRelations("paired");
      const writer = "supervisor";
      const reader = readerOf(writer, group, "left", "right");
      const commonGroup = mode === "separate" ? group : undefined;
      const teamReport =
        mode === "separate"
          ? await teamReports(stub, group, reader, writer)
          : undefined;
      const report = async (from: number, to: number) => {
        if (teamReport) {
          return await teamReport(from);
        }
        const team = from === 0 ? "left" : "right";
        return await add(
          stub,
          mode === "shared" ? group : team,
          [
            { key: "a", kind: "person", names: [`Jan Smit ${from}`] },
            { key: "b", kind: "person", names: [`Jan Smit ${to}`] },
          ],
          [fact("a", "Reports", { object: "b" }, writer)]
        );
      };
      const first = await report(0, 1);
      const second = await report(1, 0);
      // Either direction fits. A single projection of both would need
      // about 45,000 probes. Only advance using cursors the store returns.
      const read = async (limit?: number) => {
        const request = { writer, reader, limit, commonGroup };
        const page = await stub.listWritten(request);
        const next = await stub.listWritten({ ...request, after: page.next });
        return [
          page.more,
          page.memories.map(({ memory }) => memory?.id),
          next.more,
          next.memories.map(({ memory }) => memory?.id),
        ];
      };
      const expected = [true, first.memories, false, second.memories];
      const small = await measureSql(async () => {
        await expect(read(1)).resolves.toStrictEqual(expected);
      });
      const normal = await measureSql(async () => {
        await expect(read()).resolves.toStrictEqual(expected);
      });
      // With aliases only the reader sees, the larger page attempts
      // both reports before it knows where to stop. At most one extra
      // page's work across the two reads, even on this dense graph.
      expect(normal.rows).toBeLessThan(2 * small.rows);
      expect(normal.statements).toBeLessThan(2 * small.statements);
    }
  );

  it("resumes after a checked prefix of superseded relations without skipping a different audience", async () => {
    const { stub, group } = await interleavedRelations("paired");
    const writer = "supervisor";
    const reader = readerOf(writer, group, "left", "right");
    const report = await teamReports(stub, group, reader, writer);
    await report(0);
    const other = await report(1);
    const latest = await report(0, true);
    const request = { writer, reader, commonGroup: group };
    const first = await stub.listWritten(request);
    const second = await stub.listWritten({ ...request, after: first.next });
    const last = await stub.listWritten({ ...request, after: second.next });
    expect(
      [first, second, last].map(({ memories, more }) => [
        memories.map(({ id }) => id),
        more,
      ])
    ).toStrictEqual([
      [[], true],
      [other.memories, true],
      [latest.memories, false],
    ]);
  });

  it.each(["same", "other", "reader only"])(
    "stops before a relation whose second endpoint exceeds the identity limit (%s audience)",
    async (mode) => {
      const { stub } = await countedStore();
      const writer = "supervisor";
      // A report beyond the cursor can already supersede a copy on
      // an alias before it. Both endpoints still need a complete walk.
      const share = async () =>
        await add(
          stub,
          "company",
          [{ key: "p", kind: "person", names: ["Jill Jones"] }],
          [fact("p", "Renewed", {}, writer)]
        );
      await share();
      const keys = Array.from({ length: 50 }, (_, i) => `entry${i}`);
      const prefix = await add(
        stub,
        "company",
        keys.map((key) => ({ key, kind: "person", names: [key] })),
        keys.map((key) => fact(key, key, {}, writer))
      );
      const group = mode === "other" ? "team" : "company";
      const name = "Jan Smit";
      await add(
        stub,
        group,
        [
          { key: "p", kind: "person", names: ["Alice"] },
          { key: "q", kind: "person", names: [name] },
        ],
        [fact("p", "Reports", { object: "q" }, writer)]
      );
      await share();
      // Each directory sees a manageable cluster on write. Their
      // common reader sees all 10,000 live keys on the same walk.
      const audienceGroup = mode === "reader only" ? "team" : group;
      for (let part = 0; part < 5; part += 1) {
        const entries = Array.from(
          { length: 100 },
          (_, index) => `entry${index}`
        );
        // oxlint-disable-next-line no-await-in-loop -- independent directories
        await stub.addMemories({
          change: crypto.randomUUID(),
          access: {
            kind: "readers",
            groups: [audienceGroup, `directory-${part}`],
          },
          entities: entries.map((key) => ({
            key,
            kind: "person",
            names: [
              name,
              ...Array.from(
                { length: 19 },
                (_, i) => `Alias ${part} ${key} ${i}`
              ),
            ],
          })),
          memories: entries.map((key) => fact(key, "Directory")),
        });
      }
      const request = {
        writer,
        reader: readerOf(writer, "company", "team"),
        commonGroup: "company",
      };
      const page = await stub.listWritten(request);
      expect([page.more, page.memories.map(({ id }) => id)]).toStrictEqual([
        true,
        prefix.memories.toSorted(),
      ]);
      const resume = async () =>
        await stub.listWritten({ ...request, after: page.next });
      await expect(resume()).rejects.toThrow("Too many connected mentions");
    },
    120_000
  );

  it("refuses a single writer report when even one pair exceeds the probe budget", async () => {
    const { stub, group, reader } = await interleavedRelations("oversized");
    const writer = "supervisor";
    const other = "other";
    await add(
      stub,
      group,
      [
        { key: "a", kind: "person", names: ["Jan Smit 0"] },
        { key: "b", kind: "person", names: ["Jan Smit 1"] },
      ],
      [fact("a", "Reports", { object: "b" }, other)]
    );
    const keys = Array.from({ length: 50 }, (_, i) => `entry${i}`);
    const first = await add(
      stub,
      "company",
      keys.map((key) => ({ key, kind: "person", names: [key] })),
      keys.map((key) => fact(key, key, {}, writer))
    );
    await add(
      stub,
      group,
      [
        { key: "a", kind: "person", names: ["Jan Smit 0"] },
        { key: "b", kind: "person", names: ["Jan Smit 1"] },
      ],
      [fact("a", "Also reports", { object: "b" }, writer)]
    );
    const page = async () =>
      await stub.listWritten({ writer: other, reader, limit: 1 });
    await expect(page()).rejects.toThrow("Too many relation checks");
    const request = {
      writer,
      reader: readerOf(writer, group, "company"),
      commonGroup: "company",
    };
    const prefix = await stub.listWritten(request);
    expect([prefix.more, prefix.memories.map(({ id }) => id)]).toStrictEqual([
      true,
      first.memories.toSorted(),
    ]);
    const resume = async () =>
      await stub.listWritten({ ...request, after: prefix.next });
    await expect(resume()).rejects.toThrow("Too many relation checks");
  });

  it("splits independent relation checks and seeks only requested pairs beside an alias", async () => {
    const { stub, group, pins, reader } =
      await interleavedRelations("independent");
    const read = await stub.readableMemories({ reader, memories: pins });
    expect(read.map(({ memory }) => memory)).toStrictEqual(pins);
    await add(
      stub,
      group,
      [{ key: "p", kind: "person", names: ["Sam Bakker"] }],
      [fact("p", "Directory")]
    );
    const alias = await add(
      stub,
      group,
      [
        { key: "p", kind: "person", names: ["Sam Bakker"] },
        { key: "q", kind: "person", names: ["Chris"] },
      ],
      [fact("p", "Supervises", { object: "q" })]
    );
    const found = await finding(stub, reader, "Supervises");
    expect(found.memories.words.map(({ id }) => id)).toContain(
      alias.memories[0]
    );
  });

  it("seeks each requested relation independently when its subjects have aliases", async () => {
    const { stub, group, reader, pins } =
      await interleavedRelations("independent");
    for (let batch = 0; batch < 4; batch += 1) {
      const keys = Array.from({ length: 50 }, (_, index) => `p${2 * index}`);
      // oxlint-disable-next-line no-await-in-loop -- mirror the independent subjects in order
      await add(
        stub,
        group,
        keys.map((key) => ({
          key,
          kind: "person",
          names: [`Jan Smit ${batch} ${key}`],
        })),
        keys.map((key) => fact(key, "Directory"))
      );
    }
    const result = await finding(stub, reader, "Supervises");
    expect(result.memories.words.map(({ id }) => id)).toStrictEqual(
      pins.slice(-50).toSorted().toReversed().slice(0, recallLimit)
    );
  });

  it("checks unrelated counterpart witnesses across multiple identity walks", async () => {
    const { stub } = await countedStore();
    const group = "team:contacts";
    const reader = readerOf("member", group);
    const keys = Array.from({ length: 30 }, (_, index) => `p${index}`);
    let subjects: [string, string][] = [];
    for (let part = 0; part < 14; part += 1) {
      // oxlint-disable-next-line no-await-in-loop -- the last witnesses name the first cards
      const added = await add(
        stub,
        group,
        keys.map((key) => ({
          key,
          kind: "person",
          identifiers: [{ type: "ref", value: `directory:${key}` }],
          names: Array.from(
            { length: 20 },
            (_, i) => `${key} alias ${part} ${i}`
          ),
        })),
        keys.map((key) => fact(key, "Directory entry"))
      );
      subjects = keys.map((key, index) => [
        added.entities[key] ?? "",
        added.memories[index] ?? "",
      ]);
    }
    const result = await stub.counterparts({
      reader,
      subjects,
      at: new Date("2100-01-01"),
    });
    expect(
      new Map(
        result.subjects.map(({ entity, evidence }) => [entity, evidence.memory])
      )
    ).toStrictEqual(new Map(subjects));
  });

  it("pages unrelated people whose combined names exceed one identity walk", async () => {
    const { stub } = await countedStore();
    const group = word();
    const reader = readerOf("reader", group);
    const keys = Array.from({ length: 120 }, (_, i) => `person${i}`);
    const memories: string[] = [];
    for (let part = 0; part < 4; part += 1) {
      for (const batch of [keys.slice(0, 60), keys.slice(60)]) {
        // oxlint-disable-next-line no-await-in-loop -- keep each person's first mention before their aliases
        const added = await add(
          stub,
          group,
          batch.map((key) => ({
            key,
            kind: "person",
            identifiers: [{ type: "email", value: `${key}@office.test` }],
            names: Array.from(
              { length: 20 },
              (_, index) => `${key} alias ${part} ${index}`
            ),
          })),
          batch.map((key) => fact(key, `Mention ${part}`))
        );
        memories.push(...added.memories);
      }
    }
    const pins = await stub.readableMemories({ reader, memories });
    expect(pins.map(({ memory }) => memory)).toStrictEqual(memories);
    const wide = await stub.findEntities({ reader, limit: 100 });
    expect(wide.entities).toHaveLength(100);
    const page = await stub.findEntities({ reader, limit: 2 });
    expect(page.entities).toHaveLength(2);
    expect(page.more).toBeTruthy();
    const next = await stub.findEntities({
      reader,
      limit: 2,
      after: page.next,
    });
    expect(
      new Set([...page.entities, ...next.entities].map(({ id }) => id)).size
    ).toBe(4);
  });

  it("seeks the hub once per key from a different anchor", async () => {
    const { stub, rowsReadBy } = await countedStore();
    const group = word();
    const reader = readerOf("reader", group);
    const { entities } = await add(
      stub,
      group,
      [
        { key: "hub", kind: "person" },
        { key: "alias", kind: "person" },
      ],
      [fact("hub", "Headquarters"), fact("alias", "Office")]
    );
    const hub = { id: entities.hub ?? "", kind: "person" as const };
    const probe = async () =>
      await stub.addMemories({
        change: crypto.randomUUID(),
        access: audience(group),
        reader,
        entities: [
          {
            key: "alias",
            kind: "person",
            id: entities.alias ?? "",
            names: ["Central office"],
            identifiers: [{ type: "email", value: "office@hub.test" }],
          },
        ],
        memories: [fact("alias", "The office is open")],
      });
    await hubRelations(stub, group, reader, hub, 100, "out");
    const receipt = await probe();
    expect(receipt.entities.alias).toBe(hub.id);
    const few = await rowsReadBy(probe);
    await hubRelations(stub, group, reader, hub, 4900, "out");
    const many = await rowsReadBy(probe);
    expect(many).toBeLessThanOrEqual(few + seekMargin);
  });

  it("orders a late alias by its earliest visible mention across browse and search pages", async () => {
    const { stub } = await countedStore();
    const group = word();
    const reader = readerOf("reader", group);
    const identifier = { type: "email" as const, value: "first@example.test" };
    const first = await add(
      stub,
      group,
      [{ key: "first", kind: "person", identifiers: [identifier] }],
      [fact("first", "First contact")]
    );
    await unrelated(stub, group, 200);
    await add(
      stub,
      group,
      [{ key: "alias", kind: "person", identifiers: [identifier] }],
      [fact("alias", "Unrelated by name")]
    );
    const pages = async (search?: string) => {
      const request = {
        reader,
        kind: "person" as const,
        limit: 100,
        ...(search === undefined ? {} : { search }),
      };
      const one = await stub.findEntities(request);
      const two = await stub.findEntities({ ...request, after: one.next });
      const three = await stub.findEntities({ ...request, after: two.next });
      return [...one.entities, ...two.entities, ...three.entities].map(
        (entity) => entity.id
      );
    };
    const browse = await pages();
    expect(browse[0]).toBe(first.entities.first);
    expect(new Set(browse).size).toBe(201);
    await expect(pages("unrelated")).resolves.toStrictEqual(browse);
  });

  it("reads an entity's memories without reading other memories or names, readable or hidden", async () => {
    const { stub, rowsReadBy } = await countedStore();
    const group = `seen-${crypto.randomUUID()}`;
    const reader = readerOf("reader", group);
    const name = word();
    const { entities } = await add(
      stub,
      group,
      [{ key: "c", kind: "customer", names: [name] }],
      [
        fact("c", `${name} is a customer`),
        fact("c", `${name} renews in March`, {
          attribute: "renewal_date",
          value: "March",
        }),
      ]
    );
    const [alone, ...grown] = await rowsAsUnrelatedGrow(
      stub,
      rowsReadBy,
      group,
      async () => await stub.readMemories({ entity: entities.c ?? "", reader })
    );

    expect(grown.map((rows) => flat(alone ?? 0, rows))).toStrictEqual(
      grownSizes.map(() => true)
    );
    // Adding 3,000 memories, a hundred an add, takes its time.
  }, 120_000);

  it("judges a restatement by one seek, however many memories of the same words its lineage holds about other entities", async () => {
    const { stub, rowsReadBy } = await countedStore();
    const group = "alike-readers";
    const reader = readerOf("alike-reader", group);
    const said = "works from Delft";
    const { entities } = await add(
      stub,
      group,
      [{ key: "c", kind: "customer", names: ["Delftco"] }],
      [fact("c", said), fact("c", said)]
    );
    /** `count` memories of the same words, one an entity of its own, in the same lineage. */
    const alike = async (count: number) => {
      for (let start = 0; start < count; start += 100) {
        const keys = Array.from({ length: 100 }, (_, index) => `a${index}`);
        // oxlint-disable-next-line no-await-in-loop -- one add at a time
        await add(
          stub,
          group,
          keys.map((key, index) => ({
            key,
            kind: "customer",
            names: [`Other${start + index}`],
          })),
          keys.map((key) => fact(key, said))
        );
      }
    };
    const ask = async () =>
      await stub.readMemories({
        entity: entities.c ?? "",
        reader,
        history: true,
      });
    const rows = [await rowsReadBy(ask)];
    let have = 0;
    for (const size of [1000, 5000]) {
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      await alike(size - have);
      have = size;
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      rows.push(await rowsReadBy(ask));
    }
    const [alone, ...grown] = rows;

    expect(grown.map((read) => flat(alone ?? 0, read))).toStrictEqual([
      true,
      true,
    ]);
  }, 120_000);

  it("judges a restatement by its key, however many other facts its lineage holds about the same entity", async () => {
    const { stub, rowsReadBy } = await countedStore();
    const group = "restated-readers";
    const reader = readerOf("restated-reader", group);
    const said = "Acme ships through Brightwater";
    // A fact said twice by one writer about one customer: the earlier is
    // ended by the restatement, judged by its key.
    const { entities } = await add(
      stub,
      group,
      [{ key: "c", kind: "customer", names: ["Acme"] }],
      [fact("c", said), fact("c", said)]
    );
    const acme = entities.c ?? "";
    /** Other facts of the same writer about the same customer, each worded its own way, a hundred an add. */
    const otherFacts = async (from: number, to: number) => {
      for (let start = from; start < to; start += 100) {
        // oxlint-disable-next-line no-await-in-loop -- one add at a time
        await add(
          stub,
          group,
          [{ key: "c", id: acme, kind: "customer", names: [] }],
          Array.from({ length: 100 }, (_, index) =>
            fact("c", `Acme note ${start + index}`)
          )
        );
      }
    };
    // Recall by the one word only the fact and its restatement hold: the
    // two are found and each judged, every other fact of the customer left
    // unread unless judging reads them.
    const ask = async () =>
      await recallFrom(stub, {
        question: "brightwater",
        reader,
        budget: { tokens: 4000 },
      });
    const rows = [await rowsReadBy(ask)];
    let have = 0;
    for (const size of [500, 2000]) {
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      await otherFacts(have, size);
      have = size;
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      rows.push(await rowsReadBy(ask));
    }
    const [alone, ...grown] = rows;

    expect(grown.map((read) => flat(alone ?? 0, read))).toStrictEqual([
      true,
      true,
    ]);
  }, 120_000);

  it.each([
    ["a search", recallFrom],
    ["a chat's turn", recallInChat],
  ] as const)(
    "walks from a named entity in %s without reading other memories or names, readable or hidden",
    async (_name, asked) => {
      const { stub, rowsReadBy } = await countedStore();
      const group = `seen-${crypto.randomUUID()}`;
      const reader = readerOf("reader", "company", group);
      const [name, other] = [word(), word()];
      // The company's: a chat's turn walks on only over what all of it
      // may read.
      await add(
        stub,
        "company",
        [
          { key: "p", kind: "person", names: [name] },
          { key: "c", kind: "customer", names: [other] },
        ],
        [
          fact("p", `${name} buys steel`),
          fact("p", `${name} looks after the account`, {
            attribute: "owns",
            object: "c",
          }),
          fact("c", `${other} pays on time`),
        ]
      );
      // One of the team's first: the first memory of another set of readers
      // adds its own seeks, once. Then as many of the company's, as what is
      // walked, as hidden ones.
      await add(
        stub,
        group,
        [{ key: "u", kind: "person", names: [word()] }],
        [fact("u", "unrelated")]
      );
      const ask = async () =>
        await asked(stub, {
          question: name,
          reader,
          budget: { tokens: 20_000 },
        });
      const [alone, ...grown] = await rowsAsUnrelatedGrow(
        stub,
        rowsReadBy,
        "company",
        ask
      );
      const { memories } = await ask();

      // Only the walk finds this one: it doesn't hold the name.
      expect(memories.map(({ statement }) => statement)).toContain(
        `${other} pays on time`
      );
      expect(grown.map((rows) => flat(alone ?? 0, rows))).toStrictEqual(
        grownSizes.map(() => true)
      );
      // Adding 3,000 memories, a hundred an add, takes its time.
    },
    120_000
  );

  it.each(["in", "out", "both"])(
    "reads repeated reports (%s) in proportion to the witnesses",
    async (direction) => {
      const { stub, measureSql } = await countedStore();
      const group = "team:reports";
      const reader = readerOf("reader", group);
      const name = direction === "both" ? "Hans Jansen" : word();
      const { entities } = await add(
        stub,
        group,
        [{ key: "h", kind: "person", names: [name] }],
        [fact("h", "Works here")]
      );
      const ask = async () => {
        const result = await finding(stub, reader, name);
        expect(
          result.memories.entities.map(({ statement }) => statement)
        ).toStrictEqual(["Reports to", "Works here"]);
      };
      const measure = async (count: number) => {
        let latest: string | undefined;
        for (let index = 0; index < count; index += 1) {
          // oxlint-disable-next-line no-await-in-loop -- successive reports from one writer
          const added = await add(
            stub,
            group,
            [
              {
                key: "h",
                kind: "person",
                ...(direction === "both"
                  ? { names: [name] }
                  : { id: entities.h }),
              },
              { key: "a", kind: "person", names: ["Anna Smit"] },
            ],
            [
              direction === "in"
                ? fact("a", "Reports to", { object: "h" })
                : fact("h", "Reports to", { object: "a" }),
            ]
          );
          [latest] = added.memories;
        }
        const graph = await measureSql(ask);
        const words = await measureSql(async () => {
          const result = await finding(stub, reader, "Reports");
          expect(
            result.memories.words.map(({ statement }) => statement)
          ).toStrictEqual(["Reports to"]);
        });
        const writer = await measureSql(async () => {
          const page = await stub.listWritten({
            reader,
            writer: "writer",
            limit: 1,
          });
          expect(
            page.memories.map(({ memory }) => memory?.statement)
          ).toStrictEqual(["Works here"]);
          expect(page.more).toBeTruthy();
          const next = await stub.listWritten({
            reader,
            writer: "writer",
            limit: 1,
            after: page.next,
          });
          expect(next.memories.map(({ id }) => id)).toStrictEqual([latest]);
          expect(next.more).toBeFalsy();
        });
        return { graph, words, writer };
      };
      const few = await measure(60);
      const many = await measure(180);
      for (const way of ["graph", "words"] as const) {
        expect(many[way].statements).toBeLessThan(2 * few[way].statements);
        expect(many[way].rows).toBeLessThan(5 * few[way].rows);
      }
      // Four times the witnesses and two batches of discarded reports
      // per page. Scanning every alias per report grows more than 16x.
      expect(many.writer.rows).toBeLessThan(9 * few.writer.rows);
      expect(many.writer.statements).toBeLessThan(2 * few.writer.statements);
    }
  );

  it("keeps reachable facts when a neighbour's owner exceeds the identity budget", async () => {
    const { stub } = await countedStore();
    const group = "company";
    const reader = readerOf("member", group);
    const { memories } = await add(
      stub,
      group,
      [
        { key: "a", kind: "routine", names: ["Acme"] },
        { key: "w", kind: "workflow", names: ["Billing Workflow"] },
        { key: "p", kind: "person", names: ["Bob"] },
      ],
      [
        fact("w", "Handles billing", { attribute: "owner", object: "p" }),
        fact("a", "Invoicing", { attribute: "uses", object: "w" }),
        ...Array.from({ length: recallLimit }, (_, index) =>
          fact("a", `Detail ${index}`)
        ),
      ]
    );
    // Grow only the far endpoint beyond the limit. The ordinary walk
    // has enough direct facts to stop before reaching that endpoint.
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(
        `INSERT INTO entity_names(entity,memory,type,value,folded)
        SELECT m.object,m.row,'name','alias '||j.value,'alias '||j.value
        FROM memories m CROSS JOIN json_each(?) j WHERE m.id=?`,
        JSON.stringify(
          Array.from({ length: maxIdentityRows + 1 }, (_, i) => i)
        ),
        memories[0] ?? ""
      );
    });
    const result = await finding(
      stub,
      reader,
      "Who owns the workflow used by Acme?"
    );
    expect(result.memories.entities.map((hit) => hit.statement)).toContain(
      "Invoicing"
    );
  });

  // A hub the walk reaches: its relations pointing at it (`in`) or from it
  // (`out`, one writer's, each a value of one attribute), a step on (where
  // its relations are counted) and, out, two steps on (where they are
  // not), read a page of, never whole: the rows a walk reads with 100 of
  // them and with 5,000 are the same.
  it.each([
    ["in", 1],
    ["out", 1],
    ["out", 2],
  ] as const)(
    "reads a hub's relations (%s, step %i) by seek, never whole",
    async (direction, step) => {
      const { stub, rowsReadBy } = await countedStore();
      const group = `seen-${crypto.randomUUID()}`;
      const reader = readerOf("reader", group);
      const name = word();
      const hubKind = direction === "in" ? "customer" : "person";
      const { entities } = await add(
        stub,
        group,
        [
          { key: "a", kind: "person", names: [name] },
          // B leads to the hub only when the hub is two steps out.
          ...(step === 1
            ? []
            : [{ key: "b", kind: "customer" as const, names: [word()] }]),
          { key: "h", kind: hubKind, names: [word()] },
        ],
        step === 1
          ? [
              fact("a", `${name} uses the hub`, {
                // A person's relation to a person (the out hub) is `manager`.
                attribute: direction === "in" ? "owns" : "manager",
                object: "h",
              }),
              fact("h", "The hub is big"),
            ]
          : [
              fact("a", `${name} looks after B`, {
                attribute: "owns",
                object: "b",
              }),
              fact("b", "B is reached through the hub", {
                attribute: "contact",
                object: "h",
              }),
              fact("h", "The hub is big"),
            ]
      );
      const hub = { id: entities.h ?? "", kind: hubKind } as const;
      const ask = async () => await finding(stub, reader, name);
      const directed = async () =>
        await finding(stub, reader, `Who is the manager of ${name}?`);
      await hubRelations(stub, group, reader, hub, 100, direction);
      const alias = await add(
        stub,
        group,
        [
          {
            key: "alias",
            kind: hubKind,
            names: ["Head office"],
            identifiers: [{ type: "email", value: "office@hub.test" }],
          },
        ],
        [fact("alias", "Another office fact")]
      );
      const counterpart = async () => {
        const result = await stub.counterparts({
          reader,
          at: new Date("2100-01-01"),
          subjects: [[hub.id, alias.memories[0] ?? ""]],
        });
        expect(result.subjects.map(({ entity }) => entity)).toStrictEqual([
          hub.id,
        ]);
      };
      const small = await rowsReadBy(counterpart);
      const found = await ask();
      expect(found.memories.entities.length).toBeLessThanOrEqual(recallLimit);
      expect(
        found.memories.entities.map(({ statement }) => statement)
      ).toContain("Another office fact");
      const few = await rowsReadBy(ask);
      const fewDirected = await rowsReadBy(directed);
      await hubRelations(stub, group, reader, hub, 4900, direction);
      expect(flat(fewDirected, await rowsReadBy(directed))).toBeTruthy();
      const many = await rowsReadBy(ask);

      const large = await rowsReadBy(counterpart);
      expect(large).toBeLessThanOrEqual(small + seekMargin);
      expect(flat(few, many)).toBeTruthy();
    }
  );

  // What finding the entities a question names reads: a seek of each run
  // of the question's words that some name begins with, and of the next
  // run only while one does. Names that begin with the question's first
  // word, two or three of its words cost nothing: as a common first name,
  // or first and last name, shared by many, readable or hidden.
  it.each([
    ["the question's first word", 1],
    ["the question's first two words", 2],
    ["the question's first three words", 3],
  ] as const)(
    "finds the named entities among names beginning with %s",
    async (_shape, shared) => {
      const { stub, rowsReadBy } = await countedStore();
      const group = `seen-${crypto.randomUUID()}`;
      const hidden = `hidden-${crypto.randomUUID()}`;
      const reader = readerOf("reader", group);
      const [first, second, third, own] = [word(), word(), word(), word()];
      const name = `${first} ${second} ${third} ${own}`;
      await add(
        stub,
        group,
        [{ key: "a", kind: "person", names: [name] }],
        [fact("a", `${name} keeps a note`)]
      );
      const alike = () =>
        [...[first, second, third].slice(0, shared), word()].join(" ");
      const ask = async () => await finding(stub, reader, name);
      const rows = [await rowsReadBy(ask)];
      let have = 0;
      for (const size of grownSizes) {
        for (let start = have; start < size; start += 100) {
          const keys = Array.from({ length: 100 }, (_, index) => `n${index}`);
          // oxlint-disable-next-line no-await-in-loop -- one add at a time
          await add(
            stub,
            (start / 100) % 2 === 0 ? group : hidden,
            keys.map((key) => ({
              key,
              kind: "person" as const,
              names: [alike()],
            })),
            keys.map((key) => fact(key, `alike ${start} ${key}`))
          );
        }
        have = size;
        // oxlint-disable-next-line no-await-in-loop -- one size at a time
        rows.push(await rowsReadBy(ask));
      }
      const [alone = 0, ...grown] = rows;

      expect(grown.map((read) => flat(alone, read))).toStrictEqual(
        grownSizes.map(() => true)
      );
    },
    300_000
  );

  // The most the walk over the question's words can read: a step for each
  // run of words some name begins with, so at most every word times the
  // words of the longest name such a run begins, and one more. At the
  // contract's limits: the most words a question folds into (U+FDFA folds
  // into four words, three when written together: 2,000 of them, the most
  // characters a question has, give 6,001), against no name, against
  // hidden names of the most characters a name folds to that repeat its
  // words from each of its offsets, and the most one-letter words against
  // a hidden name of the most of them. A name the reader may not read
  // steers the walk as one they may: bounded so, never by the store.
  it.each([
    "no name",
    "hidden names at each offset",
    "a hidden name of one letter",
  ] as const)(
    "reads at most a step a word and name word for the question of the most words, against %s",
    async (shape) => {
      const { stub, rowsReadBy } = await countedStore();
      const group = `seen-${crypto.randomUUID()}`;
      const hidden = `hidden-${crypto.randomUUID()}`;
      const reader = readerOf("reader", group);
      const question =
        shape === "a hidden name of one letter"
          ? Array.from({ length: questionMaxLength / 2 }, () => "z").join(" ")
          : "\u{FDFA}".repeat(questionMaxLength);
      const words = foldName(question).split(" ");
      const names: string[] = [];
      if (shape === "hidden names at each offset") {
        for (let offset = 1; offset <= 3; offset += 1) {
          let name = words[offset] ?? "";
          for (const next of words.slice(offset + 1)) {
            if (name.length + 1 + next.length > valueMaxLength) {
              break;
            }
            name = `${name} ${next}`;
          }
          names.push(name);
        }
      }
      if (shape === "a hidden name of one letter") {
        names.push(
          Array.from({ length: (valueMaxLength + 1) / 2 }, () => "z").join(" ")
        );
      }
      const alone = await rowsReadBy(
        async () => await finding(stub, reader, "z")
      );
      if (names.length > 0) {
        await add(
          stub,
          hidden,
          names.map((name, index) => ({
            key: `n${index}`,
            kind: "person" as const,
            names: [name],
          })),
          names.map((_, index) => fact(`n${index}`, `named ${index}`))
        );
      }
      const rows = await rowsReadBy(
        async () => await finding(stub, reader, question)
      );
      const nameWords = Math.max(
        0,
        ...names.map((name) => name.split(" ").length)
      );

      expect(
        rows - alone <= rowsPerStep * words.length * (nameWords + 1)
      ).toBeTruthy();
    },
    120_000
  );

  it("reads no entity two steps out once the nearer steps fill the list", async () => {
    const { stub, rowsReadBy } = await countedStore();
    const group = `seen-${crypto.randomUUID()}`;
    const reader = readerOf("reader", group);
    const seed = `${word()} ${word()}`;
    const mids = Array.from({ length: 3 }, () => word());
    const fars = mids.map(() => word());
    const { entities } = await add(
      stub,
      group,
      [
        { key: "s", kind: "person", names: [seed] },
        ...mids.map((one, index) => ({
          key: `m${index}`,
          kind: "customer" as const,
          names: [one],
        })),
        ...fars.map((one, index) => ({
          key: `f${index}`,
          kind: "person" as const,
          names: [one],
        })),
      ],
      [
        ...mids.map((one, index) =>
          fact("s", `${seed} looks after ${one}`, {
            attribute: "owns",
            object: `m${index}`,
          })
        ),
        ...mids.flatMap((one, index) => [
          ...[1, 2, 3].map((note) => fact(`m${index}`, `${one} note ${note}`)),
          fact(`m${index}`, `${one} is reached through ${fars[index]}`, {
            attribute: "contact",
            object: `f${index}`,
          }),
        ]),
      ]
    );
    const statements = async () => {
      const found = await finding(stub, reader, seed);
      return found.memories.entities.map(({ statement }) => statement);
    };
    const before = await statements();
    const rowsBefore = await rowsReadBy(statements);
    // Facts two steps out, by the far entities' ids, giving no new name.
    await stub.addMemories({
      change: crypto.randomUUID(),
      access: audience(group),
      reader,
      entities: fars.map((_, index) => ({
        key: `f${index}`,
        id: entities[`f${index}`] ?? "",
        kind: "person" as const,
        names: [],
      })),
      memories: fars.flatMap((one, index) =>
        Array.from({ length: 20 }, (_, note) =>
          fact(`f${index}`, `${one} far note ${note}`)
        )
      ),
    });
    const after = await statements();
    const rowsAfter = await rowsReadBy(statements);

    expect({
      after,
      flat: flat(rowsBefore, rowsAfter),
      found: before.length,
    }).toStrictEqual({ after: before, flat: true, found: recallLimit });
  });

  it("links an add's names without reading other names or memories, readable or hidden", async () => {
    const { stub, rowsReadBy } = await countedStore();
    const group = `seen-${crypto.randomUUID()}`;
    const hidden = `hidden-${crypto.randomUUID()}`;
    /** An add of 100 entities, each with a new name of two words. */
    const named = async (readers: string) =>
      await add(
        stub,
        readers,
        Array.from({ length: 100 }, (_, index) => ({
          key: `n${index}`,
          kind: "person" as const,
          names: [`${word()} ${word()}`],
        })),
        Array.from({ length: 100 }, (_, index) =>
          fact(`n${index}`, `named ${index}`)
        )
      );
    const rows: number[] = [];
    let have = 0;
    for (const size of [100, ...grownSizes]) {
      for (let start = have; start < size; start += 100) {
        // oxlint-disable-next-line no-await-in-loop -- one add at a time
        await named((start / 100) % 2 === 0 ? group : hidden);
      }
      have = size;
      // oxlint-disable-next-line no-await-in-loop -- one size at a time
      rows.push(await rowsReadBy(async () => await named(group)));
    }
    const [alone = 0, ...grown] = rows;

    expect(grown.map((read) => flat(alone, read))).toStrictEqual([true, true]);
    // Adding 3,000 names, a hundred an add, takes its time.
  }, 120_000);

  // An entity named and found as a reader sees it (entities.ts `asSeen`,
  // its earliest name, read through the entity's own names), and the card
  // naming the entities it relates to: never every name in the store.
  it.each([
    ["reads an entity", "entity"],
    ["finds an entity by name", "name"],
    ["finds an entity by identifier", "identifier"],
    ["names a card's entities", "card"],
  ] as const)(
    "%s without reading other names, readable or hidden",
    async (_read, asked) => {
      const { stub, rowsReadBy } = await countedStore();
      const group = `seen-${crypto.randomUUID()}`;
      const hidden = `hidden-${crypto.randomUUID()}`;
      const reader = readerOf("reader", group);
      const name = `${word()} ${word()}`;
      const identifier = { type: "ref" as const, value: `crm:${word()}` };
      const { entities } = await add(
        stub,
        group,
        [
          {
            key: "c",
            kind: "customer",
            names: [name],
            identifiers: [identifier],
          },
          { key: "o", kind: "person", names: [`${word()} ${word()}`] },
        ],
        [
          fact("c", `${name} is a customer`),
          fact("o", `The owner looks after ${name}`, {
            attribute: "owns",
            object: "c",
          }),
        ]
      );
      const entity = entities.c ?? "";
      const reads = {
        entity: async () => await stub.readEntity({ entity, reader }),
        name: async () => await stub.findEntities({ name, reader }),
        identifier: async () => await stub.findEntities({ identifier, reader }),
        card: async () => await stub.readCard({ entity, reader }),
      };
      const rows: number[] = [];
      let have = 0;
      for (const size of [100, ...grownSizes]) {
        for (let start = have; start < size; start += 100) {
          const keys = Array.from({ length: 100 }, (_, index) => `n${index}`);
          // oxlint-disable-next-line no-await-in-loop -- one add at a time
          await add(
            stub,
            (start / 100) % 2 === 0 ? group : hidden,
            keys.map((key) => ({
              key,
              kind: "customer" as const,
              names: [`${word()} ${word()}`, word()],
              identifiers: [{ type: "ref" as const, value: `crm:${word()}` }],
            })),
            keys.map((key) => fact(key, `named ${start} ${key}`))
          );
        }
        have = size;
        // oxlint-disable-next-line no-await-in-loop -- one size at a time
        rows.push(await rowsReadBy(reads[asked]));
      }
      const [alone = 0, ...grown] = rows;

      expect(grown.map((read) => flat(alone, read))).toStrictEqual([
        true,
        true,
      ]);
    },
    120_000
  );

  // What a card rests on (cards.ts `restsOn`): a contested memory's rivals
  // are read once for its entity and attribute, however many of them the
  // page holds, never once each.
  it("reads a card's rivals once for its attribute, however many memories on the page are contested", async () => {
    const { stub, rowsReadBy } = await countedStore();
    const group = `seen-${crypto.randomUUID()}`;
    const reader = readerOf("reader", group);
    const extra: { contested: number; page: number; card: number }[] = [];
    for (const contested of [10, 50, 99]) {
      // Each its own writer's word on the one-value status, each another
      // value: every one contested by all the others.
      // oxlint-disable-next-line no-await-in-loop -- one entity at a time
      const { entities } = await add(
        stub,
        group,
        [{ key: "c", kind: "customer", names: [`${word()} ${word()}`] }],
        Array.from({ length: contested }, (_, at) =>
          fact(
            "c",
            `Status ${at}`,
            { attribute: "status", value: `Status ${at}` },
            `writer-${at}`
          )
        )
      );
      const entity = entities.c ?? "";
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const page = await rowsReadBy(
        async () => await stub.readMemories({ entity, reader })
      );
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const card = await rowsReadBy(
        async () => await stub.readCard({ entity, reader })
      );
      extra.push({ contested, page, card });
    }

    // Beyond its page, a card reads about one more read of the same
    // memories (their rivals), and its names: never one read a memory.
    expect(
      extra.map(({ contested, page, card }) => ({
        contested,
        withinOneMoreRead: card - page <= 2 * page,
      }))
    ).toStrictEqual(
      [10, 50, 99].map((contested) => ({ contested, withinOneMoreRead: true }))
    );
  });

  it.each([false, true])(
    "reads the current role over repeated source versions (aliases %s)",
    async (aliases) => {
      const { stub, measureSql } = await countedStore();
      const access = audience("finance");
      const reader = readerOf("reader", "finance");
      let entity: string | undefined;
      let version = 0;
      const measure = async (size: number) => {
        let latest: string | undefined;
        while (version < size) {
          version += 1;
          // oxlint-disable-next-line no-await-in-loop -- successive versions of the same source
          const doc = await stub.addSource({
            change: crypto.randomUUID(),
            source: "roles",
            text: `Team lead. Version ${version}.`,
            access,
          });
          // oxlint-disable-next-line no-await-in-loop -- draw the report from this version
          const added = await stub.addMemories({
            change: crypto.randomUUID(),
            access,
            reader,
            entities: [
              {
                key: "p",
                kind: "person",
                ...(!aliases && entity !== undefined
                  ? { id: entity }
                  : { names: ["Anna Smit"] }),
              },
            ],
            memories: [
              fact("p", "Team lead", {
                attribute: "role",
                value: "Lead",
                basis: { kind: "source", ...doc, quote: "Team lead" },
              }),
            ],
          });
          entity ??= added.entities.p;
          [latest] = added.memories;
        }
        const request = { reader, entity: entity ?? "", limit: 2 };
        const page = await measureSql(async () => {
          const result = await stub.readMemories(request);
          expect(result.memories.map(({ id }) => id)).toStrictEqual([latest]);
          expect(result.more).toBeFalsy();
        });
        const card = await measureSql(async () => {
          const result = await stub.readCard(request);
          expect(
            result?.attributes.flatMap(({ memories }) =>
              memories.map(({ id }) => id)
            )
          ).toStrictEqual([latest]);
        });
        return { page, card };
      };
      const few = await measure(250);
      const many = await measure(1000);
      // With four times the history, the number of statements stays
      // nearly flat, even with a fresh physical anchor each version.
      for (const way of ["page", "card"] as const) {
        expect(many[way].rows).toBeLessThan(5 * few[way].rows);
        expect(many[way].statements).toBeLessThan(2 * few[way].statements);
      }
    },
    120_000
  );

  it("reads the changed ownership on an alias independently of the source's other targets", async () => {
    const group = "team:accounts";
    const access = audience(group);
    const reader = readerOf("member", group);
    const measure = async (batches: number) => {
      const { stub, measureSql } = await countedStore();
      const hub = { key: "p", kind: "person" as const, names: ["Anna Smit"] };
      const { entities } = await add(
        stub,
        group,
        [hub],
        [fact("p", "Directory")]
      );
      const old = await stub.addSource({
        change: crypto.randomUUID(),
        source: "accounts",
        text: "Clients",
        access,
      });
      const owns = (doc: typeof old, object: string) =>
        fact("p", `Handles ${object}`, {
          attribute: "owns",
          object,
          basis: { kind: "source", ...doc, quote: "Clients" },
        });
      for (let part = 0; part < batches; part += 1) {
        const keys = Array.from({ length: 90 }, (_, i) => `client${part}x${i}`);
        // oxlint-disable-next-line no-await-in-loop -- batches of the same version
        await stub.addMemories({
          change: crypto.randomUUID(),
          reader,
          access,
          entities: [
            { key: "p", kind: "person", id: entities.p },
            ...keys.map(account),
          ],
          memories: keys.map((key) => owns(old, key)),
        });
      }
      const next = await stub.addSource({
        change: crypto.randomUUID(),
        source: "accounts",
        text: "Clients updated",
        access,
      });
      const latest = await add(
        stub,
        group,
        [hub, account("new")],
        [owns(next, "new")]
      );
      return await measureSql(async () => {
        const result = await stub.readVersionChange({ ...next, reader });
        expect(result?.memories.map(({ memory }) => memory.id)).toStrictEqual(
          latest.memories
        );
      });
    };
    const few = await measure(1);
    const many = await measure(10);
    // This stays at 572 rows for 90 and 900 earlier targets.
    expect(many.rows).toBeLessThanOrEqual(few.rows + seekMargin);
    expect(many.statements).toBeLessThanOrEqual(few.statements);
  });

  it("reads first mentions across a version's aliases", async () => {
    const access = audience("finance");
    const reader = readerOf("reader", "finance");
    const measure = async (size: number) => {
      const { stub, measureSql } = await countedStore();
      const doc = await stub.addSource({
        change: crypto.randomUUID(),
        source: "roles",
        text: "Team list",
        access,
      });
      const keys = Array.from({ length: size }, (_, i) => `entry${i}`);
      await stub.addMemories({
        change: crypto.randomUUID(),
        access,
        entities: keys.map((key) => ({
          key,
          kind: "person",
          names: ["Anna Smit"],
        })),
        memories: keys.map((key) =>
          fact(key, `Team entry ${key}`, {
            basis: { kind: "source", ...doc, quote: "Team list" },
          })
        ),
      });
      return await measureSql(async () => {
        const page = await stub.readVersionChange({ ...doc, reader, limit: 2 });
        expect(page?.entities.map(({ firstSeen }) => firstSeen)).toStrictEqual([
          true,
        ]);
      });
    };
    const few = await measure(20);
    const many = await measure(100);

    expect(many.rows).toBeLessThan(6 * few.rows);
  });

  it.each(["same", "company", "source"])(
    "judges equivalent group readers together when taking back shares (%s)",
    async (mode) => {
      const name = "Acme Corp";
      const measure = async (size: number) => {
        const { stub, measureSql } = await countedStore();
        const groups = Array.from({ length: size }, (_, i) => `group-${i}`);
        const access = { kind: "readers" as const, groups };
        if (mode === "source") {
          const doc = await stub.addSource({
            change: crypto.randomUUID(),
            source: "directory",
            text: "Directory",
            access,
          });
          await stub.addMemories({
            change: crypto.randomUUID(),
            access,
            entities: [{ key: "p", kind: "customer", names: [name] }],
            memories: [
              fact("p", "Directory", {
                basis: { kind: "source", ...doc, quote: "Directory" },
              }),
            ],
          });
        }
        const share = async (wide = false) =>
          await stub.addMemories({
            change: crypto.randomUUID(),
            access: wide ? audience("company") : access,
            entities: [{ key: "p", kind: "customer", names: [name] }],
            memories: [fact("p", "Renewed")],
          });
        const old = await share();
        const latest = await share(mode === "company");
        const reader = readerOf("writer", "group-0", "company");
        const cost = await measureSql(async () => {
          const page = await stub.listWritten({
            writer: "writer",
            reader,
            commonGroup: "company",
          });
          expect(page.memories.map(({ id }) => id)).toStrictEqual(
            latest.memories
          );
          await stub.retireWritten({
            writer: "writer",
            commonGroup: "company",
            memory: latest.memories[0] ?? "",
            change: crypto.randomUUID(),
          });
        });
        await expect(
          stub.readableMemories({
            reader,
            memories: [...old.memories, ...latest.memories],
          })
        ).resolves.toStrictEqual([]);
        return cost;
      };
      const few = await measure(2);
      const many = await measure(4000);
      expect(many.rows).toBeLessThanOrEqual(few.rows + seekMargin);
      expect(many.statements).toBeLessThanOrEqual(few.statements + 2);
    },
    120_000
  );

  it("takes back a company report independently of namesakes outside its writer's audiences", async () => {
    const { stub, measureSql } = await countedStore();
    const writer = "directory";
    const share = async () =>
      await add(
        stub,
        "company",
        [{ key: "p", kind: "person", names: ["Anna Smit"] }],
        [fact("p", "Directory", {}, writer)]
      );
    const measure = async (memory: string) =>
      await measureSql(async () => {
        const retired = await stub.retireWritten({
          writer,
          memory,
          commonGroup: "company",
          change: crypto.randomUUID(),
        });
        expect(retired).not.toBeNull();
      });
    const first = await share();
    const alone = await measure(first.memories[0] ?? "");
    const second = await share();
    for (let i = 0; i < 82; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- independent groups, each well below one walk
      await unrelated(stub, `private-${i}`, 100, "Anna Smit");
    }
    const many = await measure(second.memories[0] ?? "");
    expect(many.rows).toBeLessThanOrEqual(alone.rows + seekMargin);
    expect(many.statements).toBeLessThanOrEqual(alone.statements);
  }, 120_000);

  it("resumes a writer page when many audiences reach the cumulative identity budget", async () => {
    const { stub, measureSql } = await countedStore();
    const keys = Array.from({ length: 100 }, (_, i) => `alias${i}`);
    const name = "Anna Smit";
    const person: NewEntity = { key: "p", kind: "person", names: [name] };
    const directory = await add(
      stub,
      "company",
      [person],
      [fact("p", "Directory", {}, "directory")]
    );
    for (let i = 0; i < 14; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- batches of directory aliases
      await add(
        stub,
        "company",
        keys.map((key) => ({ ...person, key })),
        keys.map((key) => fact(key, "Directory", {}, "directory"))
      );
    }
    const ids = [];
    const writer = "writer";
    const reader = readerOf(writer, "company");
    for (const group of keys) {
      // oxlint-disable-next-line no-await-in-loop -- successive reports to distinct teams
      const old = await stub.addMemories({
        reader,
        change: crypto.randomUUID(),
        access: audience(group),
        entities: [{ key: "p", kind: "person", id: directory.entities.p }],
        memories: [fact("p", "Works here")],
      });
      ids.push(...old.memories);
    }
    const request = {
      writer,
      reader: readerOf(writer),
      commonGroup: "company",
    };
    const first = await stub.listWritten(request);
    const last = await stub.listWritten({ ...request, after: first.next });
    const rows = [...first.memories, ...last.memories];
    expect([
      first.more,
      last.more,
      rows.map(({ id }) => id),
      rows.every(({ memory }) => memory === null),
    ]).toStrictEqual([true, false, ids, true]);
    // All teams used the very same directory id. A company restatement
    // of that fact can prove the match for them together.
    const latest = await add(
      stub,
      "company",
      [person],
      [fact("p", "Works here")]
    );
    const cost = await measureSql(
      async () =>
        await stub.retireWritten({
          writer,
          memory: latest.memories[0] ?? "",
          commonGroup: "company",
          change: "take-back",
        })
    );
    expect(cost.statements).toBeLessThan(30);
    await expect(
      stub.readableMemories({
        reader: readerOf(writer, "company", ...keys),
        memories: [...ids, ...latest.memories],
      })
    ).resolves.toStrictEqual([]);
  }, 120_000);

  it.each(["new identifiers", "repeats", "mixed keys"])(
    "checks team mentions as both directories grow (%s)",
    async (mode) => {
      const measure = async (count: number) => {
        const { stub, measureSql } = await countedStore();
        const name = "Jan Smit";
        const directory = async (group: string) => {
          const team = group === "team";
          const entries = Array.from({ length: count }, (_, i): NewEntity => {
            const index = team ? count - 1 - i : i;
            // Seek the last witness first. In the mixed case every key
            // exists, but no company anchor holds the last two together.
            const names = [name];
            if (mode !== "new identifiers") {
              names.push(`Office ${index}`);
              if (mode === "mixed keys" && team && i === count - 1) {
                names.push("Office 1");
              }
            }
            return {
              key: `person${i}`,
              kind: "person",
              names,
              identifiers:
                team && mode === "new identifiers"
                  ? [{ type: "ref", value: `directory:${i}` }]
                  : [],
            };
          });
          await add(
            stub,
            group,
            entries,
            entries.map(({ key }) => fact(key, "Directory", {}, "directory"))
          );
        };
        await directory("company");
        await directory("team");
        const share = async () =>
          await add(
            stub,
            "company",
            [{ key: "p", kind: "person", names: [name] }],
            [fact("p", "Renewed")]
          );
        const old = await share();
        const latest = await share();
        const kept = mode === "repeats" ? [] : old.memories;
        const writer = "writer";
        const reader = readerOf(writer, "company");
        const commonGroup = "company";
        const listing = await measureSql(async () => {
          const page = await stub.listWritten({ writer, reader, commonGroup });
          expect(page.memories.map(({ id }) => id)).toStrictEqual([
            ...kept,
            ...latest.memories,
          ]);
        });
        const withdrawal = await measureSql(
          async () =>
            await stub.retireWritten({
              writer,
              commonGroup,
              memory: latest.memories[0] ?? "",
              change: "withdraw",
            })
        );
        const remaining = await stub.readableMemories({
          reader,
          memories: [...old.memories, ...latest.memories],
        });
        expect(remaining.map(({ memory }) => memory)).toStrictEqual(kept);
        return [listing, withdrawal];
      };
      const few = await measure(10);
      const many = await measure(100);
      for (const [index, cost] of many.entries()) {
        expect(cost.rows).toBeLessThan(12 * (few[index]?.rows ?? 0));
        expect(cost.statements).toBeLessThanOrEqual(
          few[index]?.statements ?? 0
        );
      }
    }
  );

  it.each(["partial", "split", "complete", "identified"])(
    "keeps roles distinct for an audience seeing an ambiguous alias (%s)",
    async (mode) => {
      const { stub: store } = await countedStore();
      const commonGroup = "company";
      const writer = "writer";
      const member = readerOf(writer, commonGroup, "sales");
      const all = readerOf(writer, commonGroup, "sales", "finance");
      const company = readerOf(writer, commonGroup);
      const names = ["Name One", "Shared Nick", "Name Two"];
      const entity = (labels: string[] = names): NewEntity => ({
        key: "p",
        kind: "person",
        names: labels,
      });
      const team = await remember(
        audience("sales"),
        [entity(mode === "complete" ? names : names.slice(0, 2))],
        [fact("p", "Team entry", {}, "directory")]
      );
      if (mode === "split") {
        await remember(
          audience("finance"),
          [{ ...entity(["Name Two"]), id: team.entities.p }],
          [fact("p", "Extra label", {}, "directory")],
          all
        );
      }
      for (const name of ["One", "Two", "Three"]) {
        // oxlint-disable-next-line no-await-in-loop -- independent directory entries in order
        await remember(
          audience(commonGroup),
          [
            {
              ...entity(
                mode === "identified" && name === "One"
                  ? names
                  : [`Name ${name}`]
              ),
              identifiers: [
                { type: "email", value: `${name.toLowerCase()}@example.test` },
              ],
            },
          ],
          [fact("p", `Holder ${name}`, {}, "directory")]
        );
      }
      if (mode !== "identified") {
        await remember(
          audience(commonGroup),
          [entity()],
          [fact("p", "Company entry", {}, "directory")]
        );
      }
      const role = async (labels: string[], value: string) =>
        await remember(
          audience(commonGroup),
          [entity(labels)],
          [fact("p", value, { attribute: "role", value })]
        );
      const first = await role(["Shared Nick"], "Sales");
      const next = await role(
        mode === "identified" ? ["Name One"] : ["Name Three", "Shared Nick"],
        "Operations"
      );

      const view = async (reader: typeof member) => {
        const [mention] = await store.readableMemories({
          reader,
          memories: first.memories,
        });
        const result = await store.readMemories({
          reader,
          entity: mention?.about ?? "",
          attribute: "role",
        });
        return result.memories.map((m) => m.statement);
      };
      const views = await Promise.all([company, member, all].map(view));
      const before = await store.listWritten({
        writer,
        reader: member,
        commonGroup,
      });
      await store.retireWritten({
        writer,
        memory: next.memories[0] ?? "",
        change: "withdraw",
        commonGroup,
      });
      const after = await readableIds(store, {
        reader: member,
        memories: [...first.memories, ...next.memories],
      });
      const survives = mode === "partial" || mode === "split";
      expect({
        views,
        listed: before.memories.map(({ id }) => id),
        after,
      }).toStrictEqual({
        views: [
          ["Operations"],
          [survives ? "Sales" : "Operations"],
          [mode === "partial" ? "Sales" : "Operations"],
        ],
        listed: survives
          ? [...first.memories, ...next.memories]
          : next.memories,
        after: survives ? first.memories : [],
      });
    }
  );

  it("keeps both roles when a team repeats the names of one end of a relation", async () => {
    const { stub } = await countedStore();
    const commonGroup = "company";
    const writer = "writer";
    const reader = readerOf(writer, commonGroup, "sales");
    const aliases = ["Beta One", "Shared Nick"];
    await add(
      stub,
      commonGroup,
      [
        {
          ...namedPerson("one", "Alpha One", "Beta One"),
          identifiers: [{ type: "email", value: "one@x" }],
        },
        {
          ...namedPerson("two", "Gamma Two"),
          identifiers: [{ type: "email", value: "two@x" }],
        },
        namedPerson("alpha", "Alpha One"),
        namedPerson("beta", ...aliases),
        namedPerson("gamma", "Gamma Two", "Shared Nick"),
      ],
      [
        fact("one", "First contact", {}, "directory"),
        fact("two", "Second contact", {}, "directory"),
        fact(
          "alpha",
          "Reports to Beta",
          { attribute: "manager", object: "beta" },
          "directory"
        ),
        fact("gamma", "Second contact's alias", {}, "directory"),
      ]
    );
    const role = async (name: string, value: string) =>
      await add(
        stub,
        commonGroup,
        [namedPerson("p", name)],
        [fact("p", value, { attribute: "role", value })]
      );
    const first = await role("Shared Nick", "Sales");
    const next = await role("Gamma Two", "Operations");
    // The relation keeps Beta apart from Alpha. The team entry can join
    // Alpha instead, leaving two possible holders of Shared Nick.
    await add(
      stub,
      "sales",
      [namedPerson("p", ...aliases)],
      [fact("p", "Team entry", {}, "directory")]
    );
    const memories = [...first.memories, ...next.memories];
    const visible = await stub.readableMemories({ reader, memories });
    expect(new Set(visible.map(({ about }) => about)).size).toBe(2);
    const listed = await stub.listWritten({ writer, reader, commonGroup });
    await stub.retireWritten({
      writer,
      commonGroup,
      memory: next.memories[0] ?? "",
      change: "withdraw",
    });
    expect({
      listed: listed.memories.map(({ id }) => id),
      remaining: await readableIds(stub, { reader, memories }),
    }).toStrictEqual({ listed: memories, remaining: first.memories });
  });

  it.each(["identified", "name-only"])(
    "keeps both roles when an earlier team entry repeats another witness (%s) beside a relation",
    async (mode) => {
      const { stub } = await countedStore();
      const commonGroup = "company";
      const writer = "writer";
      const reader = readerOf(writer, commonGroup, "sales");
      const identified = mode === "identified";
      const names = ["Beta One", "Gamma One"];
      const identifiers = [{ type: "email" as const, value: "one@x" }];
      await add(
        stub,
        "sales",
        [namedPerson("p", ...(identified ? ["Beta One"] : names))],
        [fact("p", "Team entry", {}, "directory")]
      );
      await add(
        stub,
        commonGroup,
        [
          namedPerson(
            "gamma",
            "Gamma One",
            ...(identified ? ["Shared Nick"] : [])
          ),
          namedPerson("beta", "Beta One"),
        ],
        [
          fact(
            "gamma",
            "Reports to Beta",
            { attribute: "manager", object: "beta" },
            "directory"
          ),
        ]
      );
      if (identified) {
        await add(
          stub,
          commonGroup,
          [{ ...namedPerson("p", ...names), identifiers }],
          [fact("p", "Company entry", {}, "directory")]
        );
      }
      const role = async (person: NewEntity, value: string) =>
        await add(
          stub,
          commonGroup,
          [person],
          [fact("p", value, { attribute: "role", value })]
        );
      const first = await role(
        identified
          ? namedPerson("p", "Shared Nick")
          : namedPerson("p", ...names),
        "Sales"
      );
      const next = await role(
        identified
          ? { ...namedPerson("p"), identifiers }
          : namedPerson("p", "Gamma One"),
        "Operations"
      );
      const memories = [...first.memories, ...next.memories];
      const visible = await stub.readableMemories({ reader, memories });
      expect(new Set(visible.map(({ about }) => about)).size).toBe(2);
      const listed = await stub.listWritten({ writer, reader, commonGroup });
      await stub.retireWritten({
        writer,
        commonGroup,
        memory: next.memories[0] ?? "",
        change: "withdraw",
      });
      expect({
        listed: listed.memories.map(({ id }) => id),
        remaining: await readableIds(stub, { reader, memories }),
      }).toStrictEqual({ listed: memories, remaining: first.memories });
    }
  );

  it("pages from a relationship through independent reports with large team directories", async () => {
    const { stub, measureSql } = await countedStore();
    const commonGroup = "company";
    const writer = "writer";
    const reader = readerOf(writer, commonGroup);
    const entries = Array.from({ length: 3 }, (_, i): NewEntity => ({
      key: `p${i}`,
      kind: i === 1 ? "customer" : "person",
      names: Array.from(
        { length: 20 },
        (_label, j) => `Directory ${i} label ${j}`
      ),
    }));
    const first = fact("p0", "Manages the customer", {
      attribute: "owns",
      object: "p1",
    });
    const old = await add(stub, commonGroup, entries, [
      first,
      fact("p2", "Directory", {}, "directory"),
    ]);
    const latest = await add(stub, commonGroup, entries.slice(0, 2), [first]);
    const expected = [...latest.memories];
    // Each group of three comes after the last in cursor order.
    for (let i = 0; i < 8; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- successive writer reports
      const current = await add(
        stub,
        commonGroup,
        entries,
        entries.map(({ key }) => fact(key, `Report ${key} ${i}`))
      );
      expected.push(...current.memories.toSorted());
    }
    const grow = async (sizes: number[]) => {
      for (const entry of entries) {
        for (const size of sizes) {
          const directory = Array.from({ length: size }, (_, i) => ({
            ...entry,
            key: `d${i}`,
          }));
          // oxlint-disable-next-line no-await-in-loop -- independent team directories
          await add(
            stub,
            `team-${size}`,
            directory,
            directory.map(({ key }) => fact(key, "Directory", {}, "directory"))
          );
        }
      }
    };
    await grow([100, 100, 10]);
    const page = async (after?: { memory: string; learnedAt: Date }) =>
      await stub.listWritten({ writer, reader, commonGroup, after });
    const listing = async (rows: number, statements: number) => {
      let result: Awaited<ReturnType<typeof page>> | undefined;
      const cost = await measureSql(async () => {
        result = await page();
      });
      if (!result) {
        throw new Error("Missing first page");
      }
      const ids = result.memories.map(({ id }) => id);
      let cursor = result.next;
      const firstCursor = cursor;
      let pages = 1;
      while (cursor) {
        // oxlint-disable-next-line no-await-in-loop -- follow the returned cursor
        const next = await page(cursor);
        expect(next.next).not.toStrictEqual(cursor);
        ids.push(...next.memories.map(({ id }) => id));
        cursor = next.next;
        pages += 1;
        if (pages > expected.length + 1) {
          throw new Error("Writer page stalled");
        }
      }
      expect(ids).toStrictEqual(expected);
      expect(cost.rows).toBeLessThan(rows);
      expect(cost.statements).toBeLessThan(statements);
      return firstCursor;
    };
    // Three proofs of 4,200 keys fit together. At 5,600 each the
    // first attempt must split, even though each relation still fits.
    await expect(listing(800_000, 40)).resolves.toBeUndefined();
    await grow([70]);
    await expect(listing(5_000_000, 140)).resolves.toBeDefined();
    await stub.retireWritten({
      writer,
      commonGroup,
      memory: latest.memories[0] ?? "",
      change: "withdraw",
    });
    await expect(
      readableIds(stub, { reader, memories: old.memories.slice(0, 1) })
    ).resolves.toStrictEqual([]);
  }, 120_000);

  it("keeps an unproved copy without splitting another writer match on the page", async () => {
    const { stub } = await countedStore();
    const names = Array.from({ length: 20 }, (_, i) => `Office ${i}`);
    const report = async (labels: string[]) =>
      await add(
        stub,
        "company",
        [{ key: "p", kind: "person", names: labels }],
        [fact("p", "Renewed")]
      );
    const old = await report(names);
    const independent = ["Other Contact"];
    const earlier = await report(independent);
    const latest = await report(names);
    const other = await report(independent);
    // Each directory fits separately. Proving every team mention a
    // harmless repeat would require checking 10,000 live keys.
    for (let i = 0; i < 5; i += 1) {
      const people = Array.from({ length: 100 }, (_, j): NewEntity => ({
        key: `p${j}`,
        kind: "person",
        names,
      }));
      // oxlint-disable-next-line no-await-in-loop -- independent team directories
      await add(
        stub,
        `team-${i}`,
        people,
        people.map(({ key }) => fact(key, "Directory", {}, "directory"))
      );
    }
    const writer = "writer";
    const reader = readerOf(writer, "company");
    const commonGroup = "company";
    const list = async () => {
      const page = await stub.listWritten({ writer, reader, commonGroup });
      return page.memories.map(({ id }) => id);
    };
    await expect(list()).resolves.toStrictEqual([
      ...old.memories,
      ...latest.memories,
      ...other.memories,
    ]);
    const withdraw = async (id: string | undefined) =>
      await stub.retireWritten({
        writer,
        commonGroup,
        memory: id ?? "",
        change: crypto.randomUUID(),
      });
    await withdraw(latest.memories[0]);
    await withdraw(other.memories[0]);
    await expect(list()).resolves.toStrictEqual(old.memories);
    const remaining = await stub.readableMemories({
      reader,
      memories: [...old.memories, ...earlier.memories],
    });
    expect(remaining.map(({ memory }) => memory)).toStrictEqual(old.memories);
  });

  it("checks a directory entry repeated by a team once across all of its keys", async () => {
    const email = { type: "email" as const, value: "jan@example.test" };
    const measure = async (parts: number) => {
      const { stub, measureSql } = await countedStore();
      const directory = async (group: string) => {
        const card = await add(
          stub,
          group,
          [{ key: "p", kind: "person", identifiers: [email] }],
          [fact("p", "Directory", {}, "directory")]
        );
        for (let part = 0; part < parts; part += 1) {
          // oxlint-disable-next-line no-await-in-loop -- independent batches on this physical card
          await add(
            stub,
            group,
            [
              {
                key: "p",
                kind: "person",
                id: card.entities.p,
                names: Array.from(
                  { length: 20 },
                  (_, i) => `Office ${part} ${i}`
                ),
              },
            ],
            [fact("p", `List ${part}`, {}, "directory")]
          );
        }
      };
      await directory("company");
      await directory("team");
      const share = async () =>
        await add(
          stub,
          "company",
          [{ key: "p", kind: "person", names: ["Office 0 0"] }],
          [fact("p", "Renewed")]
        );
      const old = await share();
      const latest = await share();
      const reader = readerOf("writer", "company");
      const cost = await measureSql(async () => {
        const page = await stub.listWritten({
          writer: "writer",
          reader,
          commonGroup: "company",
        });
        expect(page.memories.map(({ id }) => id)).toStrictEqual(
          latest.memories
        );
        await stub.retireWritten({
          writer: "writer",
          memory: latest.memories[0] ?? "",
          change: "take-back",
          commonGroup: "company",
        });
      });
      await expect(
        stub.readableMemories({
          reader,
          memories: [...old.memories, ...latest.memories],
        })
      ).resolves.toStrictEqual([]);
      return cost;
    };
    const few = await measure(2);
    const many = await measure(20);
    expect(many.rows).toBeLessThan(12 * few.rows);
    expect(many.statements).toBeLessThanOrEqual(few.statements);
  });

  it.each(["same", "distinct"])(
    "takes back a repeated share beside many private name repeats (%s anchor)",
    async (mode) => {
      const measure = async (count: number) => {
        const { stub, measureSql } = await countedStore();
        const person: NewEntity = {
          key: "p",
          kind: "person",
          names: ["Anna Smit"],
        };
        const share = async () =>
          await add(
            stub,
            "company",
            [person],
            [fact("p", "Renewed", {}, "publisher")]
          );
        const old = await share();
        const latest = await share();
        const reader = readerOf("publisher", "company");
        if (mode === "same") {
          const copy = await add(
            stub,
            "private",
            [person],
            [fact("p", "Directory")]
          );
          for (let part = 0; part < count / 100; part += 1) {
            // oxlint-disable-next-line no-await-in-loop -- batches of mentions of the same anchor
            await add(
              stub,
              "private",
              [{ ...person, id: copy.entities.p }],
              Array.from({ length: 100 }, (_, i) =>
                fact("p", `Mention ${part} ${i}`)
              )
            );
          }
        } else {
          await unrelated(stub, "private", count, "Anna Smit");
        }
        const cost = await measureSql(async () => {
          const page = await stub.listWritten({
            writer: "publisher",
            reader,
            commonGroup: "company",
          });
          expect(page.memories.map(({ id }) => id)).toStrictEqual(
            latest.memories
          );
          await stub.retireWritten({
            writer: "publisher",
            memory: latest.memories[0] ?? "",
            change: "take-back",
            commonGroup: "company",
          });
        });

        await expect(
          stub.readableMemories({
            reader,
            memories: [...old.memories, ...latest.memories],
          })
        ).resolves.toStrictEqual([]);
        return cost;
      };
      const few = await measure(300);
      const many = await measure(3000);
      expect(many.rows).toBeLessThan(11 * few.rows);
      expect(many.statements).toBeLessThanOrEqual(few.statements);
    },
    120_000
  );

  it.each([false, true])(
    "takes back a company role across unrelated team roles (team bridge %s)",
    async (bridge) => {
      const measure = async (teams: number) => {
        const { stub, measureSql } = await countedStore();
        const name = "Anna Smit";
        const keys = Array.from({ length: 100 }, (_, i) => `alias${i}`);
        for (let part = 0; part < (bridge ? 14 : 1); part += 1) {
          // oxlint-disable-next-line no-await-in-loop -- independent batches on the same logical card
          await add(
            stub,
            "company",
            keys.map((key) => ({ key, kind: "person", names: [name] })),
            keys.map((key) => fact(key, "Directory", {}, "directory"))
          );
        }
        const role = fact("p", "Sales", { attribute: "role", value: "Sales" });
        const groups = Array.from({ length: teams }, (_, i) => `team-${i}`);
        const unrelatedIds = [];
        for (const group of groups) {
          const person: NewEntity = {
            key: "p",
            kind: "person",
            names: [`Someone ${group}`],
          };
          // oxlint-disable-next-line no-await-in-loop -- each earlier copy belongs to a different audience
          const report = await add(
            stub,
            group,
            [person],
            bridge ? [role, fact("p", "Profile", {}, "directory")] : [role]
          );
          unrelatedIds.push(report.memories[0] ?? "");
        }
        const expected = [];
        if (bridge) {
          const identifiers = [
            { type: "ref" as const, value: "directory:local" },
          ];
          const earlier = await add(
            stub,
            "sales",
            [{ key: "p", kind: "person", identifiers }],
            [role]
          );
          expected.push(...earlier.memories);
          await add(
            stub,
            "sales",
            [{ key: "p", kind: "person", names: [name], identifiers }],
            [fact("p", "Team directory", {}, "directory")]
          );
        }
        const target = await add(
          stub,
          "company",
          [{ key: "p", kind: "person", names: [name] }],
          [fact("p", "Director", { attribute: "role", value: "Director" })]
        );
        const cost = await measureSql(async () => {
          const retired = await stub.retireWritten({
            writer: "writer",
            memory: target.memories[0] ?? "",
            change: "take-back",
            commonGroup: "company",
          });
          expect(retired?.change).toBe("take-back");
        });
        const reader = readerOf("writer", "company", "sales", ...groups);
        const remaining = await stub.readableMemories({
          reader,
          memories: [...expected, ...target.memories, ...unrelatedIds],
        });
        expect(remaining.map(({ memory }) => memory)).toStrictEqual(
          unrelatedIds
        );
        return cost;
      };
      const few = await measure(1);
      const many = await measure(100);
      expect(many.statements).toBeLessThanOrEqual(few.statements + 2);
      expect(many.rows).toBeLessThan(few.rows + 100 * 50);
    },
    120_000
  );

  it("takes back a team role connected to a company share by the team's own directory", async () => {
    const { stub } = await countedStore();
    const first = { type: "ref" as const, value: "directory:local" };
    const other = { type: "ref" as const, value: "directory:company" };
    const role = async (group: string, value: string, id: typeof first) =>
      await add(
        stub,
        group,
        [{ key: "p", kind: "person", identifiers: [id] }],
        [fact("p", value, { attribute: "role", value })]
      );
    const old = await role("sales", "Sales", first);
    await add(
      stub,
      "sales",
      [{ key: "p", kind: "person", identifiers: [first, other] }],
      [fact("p", "Directory", {}, "directory")]
    );
    const latest = await role("company", "Director", other);
    expect(old.entities.p).not.toBe(latest.entities.p);
    const reader = readerOf("member", "company", "sales");
    const page = await stub.listWritten({
      writer: "writer",
      reader,
      commonGroup: "company",
    });
    expect(page.memories.map(({ id }) => id)).toStrictEqual(latest.memories);
    await stub.retireWritten({
      writer: "writer",
      memory: latest.memories[0] ?? "",
      commonGroup: "company",
      change: crypto.randomUUID(),
    });
    await expect(
      stub.readableMemories({
        reader,
        memories: [...old.memories, ...latest.memories],
      })
    ).resolves.toStrictEqual([]);
  });

  it("takes back a company share independently of the writer's unrelated history", async () => {
    const person = {
      key: "p",
      kind: "person" as const,
      names: ["Anna Smit"],
    };
    const measure = async (size: number) => {
      const { stub, measureSql } = await countedStore();
      const first = await add(
        stub,
        "sales",
        [person],
        [fact("p", "Works here")]
      );
      await unrelated(stub, "sales", size);
      for (let part = 0; part < size; part += 100) {
        // oxlint-disable-next-line no-await-in-loop -- batches of older notes on the same anchor
        await add(
          stub,
          "sales",
          [{ key: "p", kind: "person", id: first.entities.p }],
          Array.from({ length: 100 }, (_, i) =>
            fact("p", `Other note ${part + i}`)
          )
        );
      }
      const latest = await add(
        stub,
        "company",
        [person],
        [fact("p", "Works here")]
      );
      const cost = await measureSql(
        async () =>
          await stub.retireWritten({
            memory: latest.memories[0] ?? "",
            writer: "writer",
            commonGroup: "company",
            change: crypto.randomUUID(),
          })
      );
      await expect(
        stub.readableMemories({
          memories: [...first.memories, ...latest.memories],
          reader: readerOf("member", "company", "sales"),
        })
      ).resolves.toStrictEqual([]);
      return cost;
    };
    const few = await measure(0);
    const many = await measure(1000);
    expect(many.rows).toBeLessThanOrEqual(few.rows + seekMargin);
    expect(many.statements).toBeLessThanOrEqual(few.statements);
  });

  it.each(["scalar", "object"])(
    "keeps a version's %s anchor independent of its own managers",
    async (mode) => {
      const { stub, measureSql } = await countedStore();
      const group = "team:directory";
      const access = audience(group);
      const reader = readerOf("member", group);
      const doc = await stub.addSource({
        change: crypto.randomUUID(),
        source: "staff",
        text: "Sales",
        access,
      });
      const hub = { key: "p", kind: "person" as const, names: ["Anna Smit"] };
      // Give the hub a prior mention so firstSeen needn't rule out
      // every later mention to establish that this one came first.
      await add(stub, group, [hub], [fact("p", "Directory")]);
      const report = await add(
        stub,
        group,
        mode === "scalar"
          ? [hub]
          : [hub, { key: "q", kind: "person", names: ["Jan Smit"] }],
        [
          fact(mode === "scalar" ? "p" : "q", "Sales", {
            basis: { kind: "source", ...doc, quote: "Sales" },
            ...(mode === "scalar"
              ? { attribute: "role", value: "Sales" }
              : { attribute: "manager", object: "p" }),
          }),
        ]
      );
      const read = async () =>
        await measureSql(async () => {
          const result = await stub.readVersionChange({ ...doc, reader });
          expect(result?.memories.map(({ memory }) => memory.id)).toStrictEqual(
            report.memories
          );
        });
      const grow = async (n: number) => {
        const keys = Array.from({ length: n }, (_, i) => `q${i}`);
        await stub.addMemories({
          reader,
          access,
          change: crypto.randomUUID(),
          entities: [
            { key: "p", kind: "person", id: report.entities.p },
            ...keys.map((key) => ({
              key,
              kind: "person" as const,
              names: [`Manager ${key}`],
            })),
          ],
          memories: keys.map((key) =>
            fact("p", "Manager", { attribute: "manager", object: key })
          ),
        });
      };
      await grow(1);
      const few = await read();
      await grow(99);
      const many = await read();
      expect(many.rows).toBeLessThanOrEqual(few.rows + seekMargin);
      expect(many.statements).toBeLessThanOrEqual(few.statements);
    }
  );

  it("seeks far apart scalar targets on aliases across a version change", async () => {
    const person = {
      key: "p",
      kind: "person" as const,
      names: ["Anna Smit"],
    };
    const measure = async (batches: number) => {
      const { stub, measureSql } = await countedStore();
      const group = "sales";
      const access = audience(group);
      const reader = readerOf("reader", group);
      const first = await add(stub, group, [person], [fact("p", "Directory")]);
      const source = async (text: string) =>
        await stub.addSource({
          change: crypto.randomUUID(),
          source: "skills",
          text,
          access,
        });
      const old = await source("Skills");
      const skill = (doc: typeof old, value: string) =>
        fact("p", value, {
          attribute: "expertise",
          value,
          basis: { kind: "source", ...doc, quote: "Skills" },
        });
      for (let part = 0; part < batches; part += 1) {
        // oxlint-disable-next-line no-await-in-loop -- batches of the same version
        await stub.addMemories({
          reader,
          access,
          change: crypto.randomUUID(),
          entities: [{ key: "p", kind: "person", id: first.entities.p }],
          memories: Array.from({ length: 100 }, (_, i) =>
            skill(old, `Middle ${part} ${i}`)
          ),
        });
      }
      const next = await source("Skills updated");
      const latest = await add(
        stub,
        group,
        [person],
        [skill(next, "Accounting"), skill(next, "Zoology")]
      );
      return await measureSql(async () => {
        const result = await stub.readVersionChange({ ...next, reader });
        expect(
          result?.memories.map(({ memory }) => memory.id).toSorted()
        ).toStrictEqual(latest.memories.toSorted());
      });
    };
    const few = await measure(1);
    const many = await measure(10);
    expect(many.rows).toBeLessThanOrEqual(few.rows + seekMargin);
    expect(many.statements).toBeLessThanOrEqual(few.statements);
  });
});
