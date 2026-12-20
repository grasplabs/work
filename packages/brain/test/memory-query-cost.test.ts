import { reset } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";

import { recallLimit } from "../src/contract.ts";
import {
  audience,
  fact,
  readerOf,
  remember,
  shared,
} from "./entity-helpers.ts";
import { countRowsRead } from "./rows-read.ts";

const reader = { person: "reader", groups: ["sales", "office"] };
const mention = async (group: string, value: string) =>
  await remember(
    audience(group),
    [
      {
        key: "p",
        kind: "person",
        names: ["Alex Jones"],
        identifiers: [{ type: "email", value: "alex@example.test" }],
      },
    ],
    [fact("p", `Works in ${value}`, { attribute: "location", value }, group)]
  );

const directory = async (group: string, count: number, distinct = false) => {
  let latest: string[] = [];
  for (let start = 0; start < count; start += 100) {
    const keys = Array.from({ length: 100 }, (_, i) => `person${start + i}`);
    // oxlint-disable-next-line no-await-in-loop -- each batch has its own learned time
    const added = await remember(
      audience(group),
      keys.map((key) => ({ key, kind: "person", names: [`Employee ${key}`] })),
      keys.map((key) =>
        fact(key, `Engineer ${key}`, {
          attribute: "role",
          value: distinct ? `role-${key}` : "engineer",
        })
      )
    );
    latest = added.memories;
  }
  return latest;
};

const managerReport = async (group: string) =>
  await remember(
    audience(group),
    [
      {
        key: "p",
        kind: "person",
        identifiers: [{ type: "ref", value: "directory:alex" }],
      },
      { key: "boss", kind: "person", names: [`Director ${group}`] },
    ],
    [
      fact(
        "p",
        "Reports to the director",
        { attribute: "manager", object: "boss" },
        group
      ),
    ]
  );

describe("memory query costs", () => {
  it("finds a manager dispute across two aliases and on the requested alias", async () => {
    await reset();
    const first = await managerReport("office");
    const second = await managerReport("sales");
    expect(first.entities.p).not.toBe(second.entities.p);
    const store = shared();
    for (const entity of [undefined, second.entities.p]) {
      // oxlint-disable-next-line no-await-in-loop -- check both addresses of this fact
      const { facts } = await store.listContested({ reader, entity });
      expect(facts).toMatchObject([
        {
          about: entity ?? first.entities.p,
          attribute: "manager",
          memories: [
            { id: second.memories[0], object: second.entities.boss },
            { id: first.memories[0], object: first.entities.boss },
          ],
        },
      ]);
    }
  });

  // All roles in one write share a timestamp. Break the tie by word
  // coverage so the current role lands inside the first batch at both
  // sizes or outside it at both, regardless of the generated IDs.
  it.each(["robotics senior", "robotics apprentice"])(
    "keeps reads linear when only one role in the history survives a search for %s",
    async (question) => {
      await reset();
      const store = shared();
      const person = {
        key: "p",
        kind: "person" as const,
        names: ["Taylor Jones"],
      };
      const measure = await countRowsRead(store);
      const addRoles = async (part: number, id?: string) =>
        await remember(
          audience("sales"),
          [{ ...person, id }],
          Array.from({ length: 100 }, (_, i) =>
            fact(
              "p",
              `Robotics ${i === 99 ? "senior" : "apprentice"} ${part} ${i}`,
              {
                attribute: "role",
                value: `role-${part}-${i}`,
              }
            )
          ),
          reader
        );
      const read = async (added: string[]) =>
        await measure(async () => {
          const { memories } = await store.find({
            reader,
            question,
            budget: { tokens: 2000 },
          });
          expect(memories.words.map((m) => m.id)).toStrictEqual(
            added.slice(-1)
          );
        });
      const first = await addRoles(0);
      const few = await read(first.memories);
      await addRoles(1, first.entities.p);
      await addRoles(2, first.entities.p);
      const last = await addRoles(3, first.entities.p);
      const many = await read(last.memories);
      expect(many).toBeLessThan(5 * few);
    }
  );

  it("skips many-value reports restated across aliases through multiple word batches", async () => {
    await reset();
    const person = {
      key: "p",
      kind: "person" as const,
      names: ["Taylor Jones"],
    };
    const values = Array.from({ length: 100 }, (_, index) => ({
      attribute: "expertise",
      value: `skill-${index}`,
    }));
    const original = await remember(
      audience("sales"),
      [person],
      values.map((value) => fact("p", "Robotics", value))
    );
    const copy = await remember(
      audience("office"),
      [person],
      values.slice(2).map((value) => fact("p", "Automation", value))
    );
    expect(original.entities.p).not.toBe(copy.entities.p);
    const { memories } = await shared().find({
      reader,
      question: "robotics",
      budget: { tokens: 2000 },
    });
    expect(memories.words.map((m) => m.id)).toStrictEqual(
      original.memories.slice(0, 2).toSorted().toReversed()
    );
  });

  it("pages every tie including a first mention as a relation object before a large visible directory", async () => {
    await reset();
    const first = await remember(
      audience("sales"),
      ["a", "b", "c"].map((key) => ({
        key,
        kind: "person",
        names: [`Early ${key}`],
      })),
      [
        fact("a", "Reports to B", { attribute: "manager", object: "b" }),
        fact("c", "Director"),
      ]
    );
    await directory("office", 2000);
    const store = shared();
    const measure = await countRowsRead(store);
    const expected = Object.values(first.entities).toSorted();
    const rows = await measure(async () => {
      const page = await store.findEntities({ reader, limit: 2 });
      expect(page.entities.map((e) => e.id)).toStrictEqual(
        expected.slice(0, 2)
      );
      const next = await store.findEntities({
        reader,
        limit: 1,
        after: page.next,
      });
      expect(next.entities.map((e) => e.id)).toStrictEqual(expected.slice(2));
      expect(next.more).toBeTruthy();
    });
    expect(rows).toBeLessThan(35_000);
  });

  it("requires a live visible identifier witness among hidden and retired mentions", async () => {
    await reset();
    const store = shared();
    const identifier = { type: "email" as const, value: "alex@example.test" };
    await mention("hidden", "Madrid");
    const old = await mention("sales", "Paris");
    await store.retireMemory({
      reader,
      memory: old.memories[0] ?? "",
      writer: "sales",
      change: "retire",
    });
    const before = await store.findEntities({ reader, identifier });
    expect(before.entities).toStrictEqual([]);
    const current = await mention("office", "Berlin");
    const after = await store.findEntities({ reader, identifier });
    expect(after.entities.map((e) => e.id)).toStrictEqual([current.entities.p]);
  });

  it("checks a repeated identifier on a hub with five thousand mentions", async () => {
    await reset();
    const store = shared();
    const identifier = { type: "ref" as const, value: "directory:hub" };
    const person = {
      key: "p",
      kind: "person" as const,
      identifiers: [identifier],
    };
    const added = await remember(
      audience("sales"),
      [person],
      [fact("p", "Directory")]
    );
    for (let part = 0; part < 50; part += 1) {
      // oxlint-disable-next-line no-await-in-loop -- repeat the identifier on this physical anchor
      await remember(
        audience("sales"),
        [{ ...person, id: added.entities.p }],
        Array.from({ length: 100 }, (_, i) =>
          fact("p", `Mention ${part}-${i}`)
        ),
        reader
      );
    }
    const measure = await countRowsRead(store);
    const rows = await measure(async () => {
      const page = await store.findEntities({ reader, identifier });
      expect(page.entities.map((e) => e.id)).toStrictEqual([added.entities.p]);
    });
    expect(rows).toBeLessThan(70_000);
  });

  it.each([false, true])(
    "judges a dispute among ten thousand roles (distinct values %s)",
    async (distinct) => {
      await reset();
      const first = await mention("sales", "Paris");
      const second = await mention("office", "Berlin");
      expect(first.entities.p).not.toBe(second.entities.p);
      await directory("sales", 10_000, distinct);
      const store = shared();
      const measure = await countRowsRead(store);
      const rows = await measure(async () => {
        const { facts } = await store.listContested({ reader });
        expect(facts.map((f) => f.memories.map((m) => m.id))).toStrictEqual([
          [...second.memories, ...first.memories],
        ]);
      });
      const separate = await store.listContested({
        reader: readerOf("reader", "sales"),
      });
      expect(separate.facts).toStrictEqual([]);
      expect(rows).toBeLessThan(80_000);
    }
  );

  it("cuts word matches by score, learned time and descending id within the reader's audience", async () => {
    await reset();
    const best = await remember(
      audience("office"),
      [{ key: "p", kind: "person" }],
      [fact("p", "Engineer robotics")]
    );
    const latest = await directory("sales", 2000);
    await directory("hidden", 100);
    const store = shared();
    const measure = await countRowsRead(store);
    const rows = await measure(async () => {
      const { memories } = await store.find({
        reader,
        question: "engineer robotics",
        budget: { tokens: 20_000 },
      });
      expect(memories.words.map((m) => m.id)).toStrictEqual([
        ...best.memories,
        ...latest
          .toSorted()
          .toReversed()
          .slice(0, recallLimit - 1),
      ]);
    });
    expect(rows).toBeLessThan(30_000);
  });

  it("pages cards by their first visible mention across a later alias and a private directory", async () => {
    await reset();
    const first = await mention("sales", "Paris");
    const next = await remember(
      audience("office"),
      [{ key: "p", kind: "person", names: ["Jo Hill"] }],
      [fact("p", "Marketing")]
    );
    await mention("office", "Berlin");
    await directory("hidden", 2000);
    const store = shared();
    const measure = await countRowsRead(store);
    const rows = await measure(async () => {
      const page = await store.findEntities({ reader, limit: 1 });
      expect(page.entities.map((e) => e.id)).toStrictEqual([first.entities.p]);
      expect(page.more).toBeTruthy();
      const last = await store.findEntities({
        reader,
        limit: 1,
        after: page.next,
      });
      expect(last.entities.map((e) => e.id)).toStrictEqual([next.entities.p]);
      expect(last.more).toBeFalsy();
    });
    expect(rows).toBeLessThan(1500);
  });

  it("counts a confirmation over a superseded or retired side until a new rival appears", async () => {
    await reset();
    const store = shared();
    const first = await mention("sales", "Paris");
    const rival = await mention("office", "Berlin");
    const memory = first.memories[0] ?? "";
    await expect(store.confirmMemory({ reader, memory })).resolves.toBe("done");
    const result = async () => {
      const { memories } = await store.find({
        reader,
        question: "Paris",
        budget: { tokens: 2000 },
      });
      return memories.words.find((item) => item.id === memory);
    };
    const update = async (value: string) =>
      await remember(
        audience("office"),
        [
          {
            key: "p",
            kind: "person",
            id: rival.entities.p,
            names: ["Alex Jones"],
          },
        ],
        [
          fact(
            "p",
            `Based in ${value}`,
            { attribute: "location", value },
            "office"
          ),
        ],
        reader
      );
    await update("Paris");
    await expect(result()).resolves.toMatchObject({
      confirmedByReader: true,
      contested: false,
    });
    await store.retireMemory({
      reader,
      memory: rival.memories[0] ?? "",
      writer: "office",
      change: "retire",
    });
    await expect(result()).resolves.toMatchObject({
      confirmedByReader: true,
      contested: false,
    });
    await update("Rome");
    await expect(result()).resolves.toMatchObject({
      confirmed: null,
      contested: true,
    });
  });

  it("keeps a reader's confirmation beyond the first batch and discounts it without the rival", async () => {
    await reset();
    const keys = Array.from({ length: recallLimit + 1 }, (_, i) => `staff${i}`);
    const people = keys.map((key) => ({
      key,
      kind: "person" as const,
      names: [`Staff member ${key}`],
    }));
    const added = await remember(
      audience("sales"),
      people,
      keys.map((key) =>
        fact(key, "Engineer", { attribute: "role", value: "engineer" })
      )
    );
    await remember(
      audience("office"),
      people,
      keys.map((key) =>
        fact(key, "Manager", { attribute: "role", value: "manager" }, "office")
      )
    );
    const store = shared();
    const [mine = "", ...others] = added.memories.toSorted();
    for (const memory of added.memories) {
      // oxlint-disable-next-line no-await-in-loop -- confirm each independent dispute
      await expect(
        store.confirmMemory({
          reader: memory === mine ? reader : { ...reader, person: "other" },
          memory,
        })
      ).resolves.toBe("done");
    }
    const query = { question: "engineer", budget: { tokens: 20_000 } };
    const both = await store.find({ ...query, reader });
    expect(both.memories.words.map(({ id }) => id)).toStrictEqual(
      [mine, ...others.toReversed()].slice(0, recallLimit)
    );
    expect(both.memories.words[0]?.confirmedByReader).toBeTruthy();
    const sales = await store.find({
      ...query,
      reader: readerOf("reader", "sales"),
    });
    expect(sales.memories.words.map(({ id }) => id)).toStrictEqual(
      others.toReversed()
    );
    expect(
      sales.memories.words.every(({ confirmed }) => confirmed === null)
    ).toBeTruthy();
  });
});
