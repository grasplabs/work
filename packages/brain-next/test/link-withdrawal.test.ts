// Withdrawing a link whose evidence an erasure took (forget.ts
// `withdrawLinks`): an add links an entity on exact evidence, an
// identifier or an exact name earlier memories gave (remember.ts), and
// once no memory left gives that evidence, the memories linked by it part
// from the entity again. A link by the entity's id is its add's own word
// and stays. Each test has its own groups, names and addresses, so what
// others left in the shared store is hidden from it.
import type {
  Access,
  NewEntity,
  NewMemory,
  Reader,
} from "@grasp-os/brain-next/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { eraseMemoriesPerBatch } from "../src/erasure.ts";
import { deleteMemories } from "../src/forget.ts";
import type { Store } from "./entity-helpers.ts";
import { audience, readerOf, shared, unique } from "./entity-helpers.ts";
import { exportSettled, restoredAfterLoss } from "./export-reads.ts";
import { countRowsRead } from "./rows-read.ts";
import { copyOf, restore } from "./store-copy.ts";
import type { Copy } from "./store-copy.ts";

/** A source of its own in `store`, holding `text`. */
const addSource = async (store: Store, text: string, access: Access) =>
  await store.addSource({
    source: unique("doc"),
    change: crypto.randomUUID(),
    text,
    access,
  });

/** A memory about `p`, drawn from `version`, quoting itself. */
const fromSource = (
  version: { source: string; version: number },
  statement: string,
  extra: Partial<NewMemory> = {}
): NewMemory => ({
  about: "p",
  type: "fact",
  statement,
  speaker: { kind: "system" },
  basis: { kind: "source", ...version, quote: statement },
  ...extra,
});

/** A memory about `p` in a writer's own word. */
const byWriter = (
  statement: string,
  extra: Partial<NewMemory> = {}
): NewMemory => ({
  about: "p",
  type: "fact",
  statement,
  speaker: { kind: "system" },
  basis: { kind: "writer", writer: "writer" },
  ...extra,
});

/** Runs the store's work once, with no model to ask. */
const tick = async (store: Store = shared()): Promise<void> => {
  await store.work({
    ask: async () => {
      await Promise.resolve();
      return { kind: "answer", text: "", model: "test/model" };
    },
    at: new Date(),
    embedders: {
      model: null,
      embed: async () => {
        await Promise.resolve();
        return { kind: "unavailable" };
      },
    },
    handOvers: {
      handOver: async (sources) => {
        await Promise.resolve();
        return sources.map(() => ({ kind: "nothing" as const }));
      },
    },
    contextTokens: null,
  });
};

/** Erases `source` from `store` and runs the work that deletes it. */
const erase = async (
  source: { source: string },
  store: Store = shared()
): Promise<void> => {
  await store.eraseSource({ source: source.source, reason: "deleted" });
  await tick(store);
};

/** Adds `memories` about `entities`, of `access`, to `store`: the entities' ids by key, and the memories'. */
const add = async (
  access: Access,
  entities: NewEntity[],
  memories: NewMemory[],
  { store = shared(), reader }: { store?: Store; reader?: Reader } = {}
) =>
  await store.addMemories({
    change: crypto.randomUUID(),
    access,
    entities,
    memories,
    ...(reader === undefined ? {} : { reader }),
  });

/** A person `names` gives, with `email` if given. */
const person = (name: string, email?: string, id?: string): NewEntity => ({
  key: "p",
  kind: "person",
  names: [name],
  identifiers: email === undefined ? [] : [{ type: "email", value: email }],
  ...(id === undefined ? {} : { id }),
});

/**
 * Jan is known with an address (document D1); document D2 wrongly gives
 * Anna that address, so her card is his; then a writer names Anna alone,
 * by her name, or by Jan's entity's id with her name when `explicit` (an
 * App may write both: runtime `memoryAboutSchema`).
 */
const setUp = async ({
  explicit = false,
  independent = false,
  store = shared(),
}: {
  explicit?: boolean;
  /** Whether a second document gives Anna the address too, before the writer names her. */
  independent?: boolean;
  store?: Store;
} = {}) => {
  const group = unique("team");
  const access = audience(group);
  const jan = unique("Jan de Vries");
  const anna = unique("Anna Smit");
  const email = `${unique("jan")}@example.test`;
  const janDoc = await addSource(store, `${jan} is at ${email}`, access);
  const known = await add(
    access,
    [person(jan, email)],
    [fromSource(janDoc, `${jan} is at ${email}`)],
    { store }
  );
  const entity = known.entities.p ?? "";
  const mistaken = await addSource(store, `${anna} is at ${email}`, access);
  const mistake = await add(
    access,
    [person(anna, email)],
    [fromSource(mistaken, `${anna} is at ${email}`)],
    { store }
  );
  if (independent) {
    const again = await addSource(store, `${anna} is at ${email}`, access);
    await add(
      access,
      [person(anna, email)],
      [fromSource(again, `${anna} can be reached at ${email}`)],
      { store }
    );
  }
  const separate = await add(
    access,
    [person(anna, undefined, explicit ? entity : undefined)],
    [byWriter(`${anna} leads procurement`)],
    { store }
  );
  return {
    group,
    access,
    reader: readerOf(unique("reader"), group),
    jan,
    anna,
    email,
    entity,
    janDoc,
    mistaken,
    linked: mistake.entities.p,
    separate: separate.entities.p,
    procurement: separate.memories[0] ?? "",
  };
};

/** Every statement about `entity` the reader may read, history too, sorted. */
const statementsOf = async (
  entity: string | undefined,
  reader: Reader,
  store: Store = shared()
): Promise<string[]> => {
  if (entity === undefined) {
    return [];
  }
  const { memories } = await store.readMemories({
    entity,
    reader,
    history: true,
  });
  return memories.map(({ statement }) => statement).toSorted();
};

/** The ids of the entities a find by `name` gives the reader. */
const foundBy = async (name: string, reader: Reader): Promise<string[]> => {
  const { entities } = await shared().findEntities({ reader, name });
  return entities.map(({ id }) => id);
};

/** Rows read erasing the mistaken document when Jan has `known` memories before it. */
const rowsRead = async (known: number): Promise<number> => {
  const owner = unique("person");
  const store = env.BRAIN_STORE.getByName(`person:${owner}`);
  const access: Access = { kind: "owner", person: owner };
  const janDoc = await addSource(
    store,
    "Jan de Vries is at jan@x.test",
    access
  );
  const { entities } = await add(
    access,
    [person("Jan de Vries", "jan@x.test")],
    [fromSource(janDoc, "Jan de Vries is at jan@x.test")],
    { store }
  );
  for (let at = 0; at < known; at += 100) {
    // oxlint-disable-next-line no-await-in-loop -- an add's most at a time
    await add(
      access,
      [person("Jan de Vries", undefined, entities.p)],
      Array.from({ length: Math.min(100, known - at) }, (_, index) =>
        byWriter(`Jan fact ${at + index}`)
      ),
      { store }
    );
  }
  const mistaken = await addSource(store, "Anna Smit is at jan@x.test", access);
  await add(
    access,
    [person("Anna Smit", "jan@x.test")],
    [fromSource(mistaken, "Anna Smit is at jan@x.test")],
    { store }
  );
  await add(
    access,
    [person("Anna Smit")],
    [byWriter("Anna Smit leads procurement")],
    { store }
  );
  // What adding left for the work done first, so only the erasure's
  // is measured.
  await tick(store);
  await tick(store);
  const rowsReadBy = await countRowsRead(store);
  return await rowsReadBy(async () => {
    await store.eraseSource({ source: mistaken.source, reason: "deleted" });
    await tick(store);
  });
};

describe("a link whose evidence is erased", () => {
  /** The shared store before any test added to it: empty. */
  let empty: Copy = { tables: [], others: [] };

  beforeAll(async () => {
    empty = await copyOf(shared());
  });

  it("parts Anna from Jan once the document that joined them is erased", async () => {
    const at = await setUp();
    // As reported (GRA-1858): her separate fact is on Jan's card.
    expect([at.linked, at.separate]).toStrictEqual([at.entity, at.entity]);

    await erase(at.mistaken);
    const [own] = await foundBy(at.anna, at.reader);
    const later = await add(
      at.access,
      [person(at.anna)],
      [byWriter(`${at.anna} joined in May`)]
    );

    expect({
      jan: await statementsOf(at.entity, at.reader),
      found: await foundBy(at.anna, at.reader),
      anna: await statementsOf(own, at.reader),
      later: later.entities.p,
    }).toStrictEqual({
      jan: [`${at.jan} is at ${at.email}`],
      found: [own],
      anna: [`${at.anna} joined in May`, `${at.anna} leads procurement`],
      // Her name now links to her own card, never to Jan's.
      later: own,
    });
    expect(own).not.toBe(at.entity);
    // Her card is a person's, named as she was.
    await expect(
      shared().readEntity({ entity: own ?? "", reader: at.reader })
    ).resolves.toStrictEqual({ id: own, kind: "person", name: at.anna });
  });

  it("keeps a memory its add linked by the entity's id", async () => {
    const at = await setUp({ explicit: true });

    await erase(at.mistaken);

    expect({
      jan: await statementsOf(at.entity, at.reader),
      found: await foundBy(at.anna, at.reader),
    }).toStrictEqual({
      jan: [`${at.anna} leads procurement`, `${at.jan} is at ${at.email}`],
      found: [at.entity],
    });
  });

  it("keeps a link another memory still gives the evidence for", async () => {
    const at = await setUp({ independent: true });

    await erase(at.mistaken);

    expect({
      jan: await statementsOf(at.entity, at.reader),
      found: await foundBy(at.anna, at.reader),
    }).toStrictEqual({
      jan: [
        `${at.anna} can be reached at ${at.email}`,
        `${at.anna} leads procurement`,
        `${at.jan} is at ${at.email}`,
      ].toSorted(),
      found: [at.entity],
    });
  });

  it("keeps Anna on the entity when Jan's document is erased instead", async () => {
    const at = await setUp();

    await erase(at.janDoc);

    // Nothing is left that was linked before the mistake: the earliest
    // memory left keeps the entity's id, so it isn't changed for nothing.
    expect({
      kept: await statementsOf(at.entity, at.reader),
      found: await foundBy(at.anna, at.reader),
      jan: await foundBy(at.jan, at.reader),
    }).toStrictEqual({
      kept: [
        `${at.anna} is at ${at.email}`,
        `${at.anna} leads procurement`,
      ].toSorted(),
      found: [at.entity],
      jan: [],
    });
  });

  it("moves a relation to Anna, so a newer one of its lineage ends it", async () => {
    const at = await setUp();
    const acme = unique("Acme Trading");
    // A customer's contacts are many: a newer memory ends one before only
    // when it relates to the same entity (remember.ts `valueKeyFor`).
    const relation = async (
      statement: string,
      anna: NewEntity
    ): Promise<unknown> =>
      await add(
        at.access,
        [
          { key: "b", kind: "customer", names: [acme] },
          { ...anna, key: "a" },
        ],
        [
          {
            ...byWriter(statement),
            about: "b",
            attribute: "contact",
            object: "a",
          },
        ]
      );
    await relation(`${at.anna} is our contact at ${acme}`, person(at.anna));
    const [customer] = await foundBy(acme, at.reader);

    await erase(at.mistaken);
    const [own] = await foundBy(at.anna, at.reader);
    const card = await shared().readCard({
      entity: customer ?? "",
      reader: at.reader,
    });
    // The writer says it again of her card by its id: a newer memory of
    // the same lineage, attribute and related entity, which ends the one
    // before only if that one's key names her card too.
    await relation(
      `${at.anna} is still our contact at ${acme}`,
      person(at.anna, undefined, own)
    );
    const after = await shared().readMemories({
      entity: customer ?? "",
      reader: at.reader,
    });

    expect({
      related: card?.relations.map(({ other }) => other.id),
      current: after.memories.map(({ statement, object }) => [
        statement,
        object,
      ]),
      jan: await statementsOf(at.entity, at.reader),
    }).toStrictEqual({
      related: [own],
      current: [[`${at.anna} is still our contact at ${acme}`, own]],
      jan: [`${at.jan} is at ${at.email}`],
    });
  });

  it("moves a correction, and a correction of it, with the memory they replace", async () => {
    const at = await setUp();
    const correct = async (replaced: string, statement: string) => {
      const { memories } = await add(
        at.access,
        [person(at.anna, undefined, at.entity)],
        [byWriter(statement, { replaces: [replaced] })],
        { reader: at.reader }
      );
      return memories[0] ?? "";
    };
    const first = await correct(at.procurement, `${at.anna} leads purchasing`);
    await correct(first, `${at.anna} leads purchasing in Europe`);

    await erase(at.mistaken);
    const [own] = await foundBy(at.anna, at.reader);

    expect({
      jan: await statementsOf(at.entity, at.reader),
      anna: await statementsOf(own, at.reader),
    }).toStrictEqual({
      jan: [`${at.jan} is at ${at.email}`],
      anna: [
        `${at.anna} leads procurement`,
        `${at.anna} leads purchasing`,
        `${at.anna} leads purchasing in Europe`,
      ],
    });
  });

  it("counts no memory an erasure hides as evidence", async () => {
    const group = unique("team");
    const access = audience(group);
    const reader = readerOf(unique("reader"), group);
    const jan = unique("Jan de Vries");
    const anna = unique("Anna Smit");
    const email = `${unique("jan")}@example.test`;
    const writer = `app:${crypto.randomUUID()}`;
    const byApp = (statement: string): NewMemory => ({
      ...byWriter(statement),
      basis: { kind: "writer", writer },
    });
    const { entities } = await add(
      access,
      [person(jan, email)],
      [byWriter(`${jan} is at ${email}`)]
    );
    // The App wrongly gives Anna his address, then, after a batch's worth
    // of its other memories, again.
    await add(access, [person(anna, email)], [byApp(`${anna} is at ${email}`)]);
    await add(access, [person(anna)], [byWriter(`${anna} leads procurement`)]);
    for (let at = 0; at < eraseMemoriesPerBatch; at += 100) {
      // oxlint-disable-next-line no-await-in-loop -- an add's most at a time
      await add(
        access,
        [{ key: "p", kind: "project", names: [unique("Orion")] }],
        Array.from({ length: 100 }, (_, index) => byApp(`step ${at + index}`))
      );
    }
    await add(access, [person(anna, email)], [byApp(`${anna} uses ${email}`)]);
    const later = await add(
      access,
      [person(anna)],
      [byWriter(`${anna} works on Tuesdays`)]
    );
    expect(later.entities.p).toBe(entities.p);

    // Its erasure deletes a batch in the call, the first address with it;
    // the second waits, hidden, for the tick.
    await shared().eraseWriter({ writer, reason: "deleted", change: "1" });
    await tick();
    const [own] = await foundBy(anna, reader);

    expect({
      jan: await statementsOf(entities.p, reader),
      found: await foundBy(anna, reader),
      anna: await statementsOf(own, reader),
    }).toStrictEqual({
      jan: [`${jan} is at ${email}`],
      found: [own],
      anna: [`${anna} leads procurement`, `${anna} works on Tuesdays`],
    });
  });

  it("changes nothing more when it is erased again, or a later memory is", async () => {
    const at = await setUp();
    const tail = await addSource(shared(), `${at.jan} likes tea`, at.access);
    await add(
      at.access,
      [person(at.jan, undefined, at.entity)],
      [fromSource(tail, `${at.jan} likes tea`)]
    );
    await erase(at.mistaken);
    const [own] = await foundBy(at.anna, at.reader);
    const before = {
      jan: await statementsOf(at.entity, at.reader),
      anna: await statementsOf(own, at.reader),
    };

    await erase(at.mistaken);
    await erase(tail);

    expect({
      jan: await statementsOf(at.entity, at.reader),
      anna: await statementsOf(own, at.reader),
      found: await foundBy(at.anna, at.reader),
    }).toStrictEqual({
      jan: before.jan.filter((statement) => !statement.endsWith("tea")),
      anna: before.anna,
      found: [own],
    });
  });

  it("withdraws nothing when the delete it runs in fails, and all of it on the retry", async () => {
    const at = await setUp();
    const rowsOf = (sql: SqlStorage) =>
      sql
        .exec<{ row: number }>(
          "SELECT row FROM memories WHERE source = ?",
          at.mistaken.source
        )
        .toArray()
        .map(({ row }) => row);

    const failed = await runInDurableObject(shared(), (_instance, state) => {
      try {
        state.storage.transactionSync(() => {
          deleteMemories(state.storage.sql, rowsOf(state.storage.sql));
          throw new Error("cut off");
        });
      } catch (error) {
        return error instanceof Error ? error.message : "";
      }
      return "";
    });
    const between = {
      jan: await statementsOf(at.entity, at.reader),
      found: await foundBy(at.anna, at.reader),
    };
    await erase(at.mistaken);
    const [own] = await foundBy(at.anna, at.reader);

    expect({
      failed,
      between,
      jan: await statementsOf(at.entity, at.reader),
      anna: await statementsOf(own, at.reader),
    }).toStrictEqual({
      failed: "cut off",
      between: {
        jan: [
          `${at.anna} is at ${at.email}`,
          `${at.anna} leads procurement`,
          `${at.jan} is at ${at.email}`,
        ].toSorted(),
        found: [at.entity],
      },
      jan: [`${at.jan} is at ${at.email}`],
      anna: [`${at.anna} leads procurement`],
    });
  });

  it("shows a reader outside the team Anna's new card as no card at all", async () => {
    const at = await setUp();
    await erase(at.mistaken);
    const [own] = await foundBy(at.anna, at.reader);
    expect(own).toBeDefined();
    expect(own).not.toBe(at.entity);
    const outsider = readerOf(unique("outsider"), unique("other"));
    const seen = async (entity: string) => {
      const read = await shared().readMemories({
        entity,
        reader: outsider,
        history: true,
      });
      const named = await shared().readEntityNames({
        entity,
        reader: outsider,
      });
      return {
        entity: await shared().readEntity({ entity, reader: outsider }),
        card: await shared().readCard({ entity, reader: outsider }),
        memories: read.memories,
        names: named.names,
      };
    };

    await expect(seen(own ?? "")).resolves.toStrictEqual(
      await seen(crypto.randomUUID())
    );
    await expect(seen(at.entity)).resolves.toStrictEqual(
      await seen(crypto.randomUUID())
    );
    await expect(
      shared().findEntities({ reader: outsider, name: at.anna })
    ).resolves.toMatchObject({ entities: [] });
  });

  it("reads only the entity's memories after the first one erased", async () => {
    // Jan's memories before the cut are never read: the walk seeks the
    // entity's memories from the cut on, and what gives each name by the
    // name. Reading them would cost a row each, 190 more; the rest of the
    // erasure differs by a few rows between the two stores.
    const few = await rowsRead(10);
    const many = await rowsRead(200);
    expect(Math.abs(many - few)).toBeLessThan(10);
  });

  // Last: it puts the shared store back as it was before every test.
  it("keeps which links rest on evidence through an export", async () => {
    await restore(shared(), empty);
    const byName = await setUp();
    const byId = await setUp({ explicit: true });
    const { id } = await shared().startExport("test");
    const exported = await exportSettled(shared, id);
    const restored = await restoredAfterLoss(shared, id, empty);

    await erase(byName.mistaken);
    await erase(byId.mistaken);
    const [own] = await foundBy(byName.anna, byName.reader);

    expect({
      exported,
      restored,
      parted: await statementsOf(own, byName.reader),
      jan: await statementsOf(byName.entity, byName.reader),
      kept: await foundBy(byId.anna, byId.reader),
    }).toStrictEqual({
      exported: "done",
      restored: "done",
      parted: [`${byName.anna} leads procurement`],
      jan: [`${byName.jan} is at ${byName.email}`],
      kept: [byId.entity],
    });
  });
});
