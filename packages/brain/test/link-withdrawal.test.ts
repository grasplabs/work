// Identity depends on the evidence this reader can use now. Withdrawing
// the last bridge must separate the cards on the next read, regardless
// of write order or an interrupted restore. An explicit id stays fixed.
// Each test uses distinct groups, names and addresses in the shared store.
import { recallBudgetMax, restoringNow } from "@grasp-os/brain/contract";
import type {
  Access,
  NewEntity,
  NewMemory,
  Reader,
} from "@grasp-os/brain/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { eraseMemoriesPerBatch } from "../src/erasure.ts";
import { deleteMemories } from "../src/forget.ts";
import type { Store } from "./entity-helpers.ts";
import {
  audience,
  readableIds,
  readerOf,
  shared,
  unique,
} from "./entity-helpers.ts";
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

/** A customer named `name`, with `address` if given. */
const customerOf = (name: string, address?: string): NewEntity => ({
  key: "p",
  kind: "customer",
  names: [name],
  identifiers: address === undefined ? [] : [{ type: "email", value: address }],
});

// A shared contact may join two customers. Each has an independent
// identity, so losing that address must split them without losing facts.
const customerWithContact = (name: string, address: string): NewEntity => ({
  ...customerOf(name),
  identifiers: [
    { type: "email", value: address },
    { type: "ref", value: unique("crm:") },
  ],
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
  independent,
  store = shared(),
}: {
  explicit?: boolean;
  /** Whether a second document gives Anna the address too, and whether before or after the writer names her. */
  independent?: "before" | "after";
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
  let confirming: { source: string; version: number } | undefined;
  const confirm = async (): Promise<void> => {
    const again = await addSource(store, `${anna} is at ${email}`, access);
    confirming = again;
    await add(
      access,
      [person(anna, email)],
      [fromSource(again, `${anna} can be reached at ${email}`)],
      { store }
    );
  };
  if (independent === "before") {
    await confirm();
  }
  const separate = await add(
    access,
    [person(anna, undefined, explicit ? entity : undefined)],
    [byWriter(`${anna} leads procurement`)],
    { store }
  );
  if (independent === "after") {
    await confirm();
  }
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
    mistake: mistake.memories[0] ?? "",
    confirming,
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

/** The ids of the cards a find gives by `name`, and the statements on each, sorted. */
const cardsOf = async (name: string, reader: Reader) => {
  const found = await foundBy(name, reader);
  return await Promise.all(
    found.map(async (id) => ({ id, holds: await statementsOf(id, reader) }))
  );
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

/**
 * Rows read erasing a document that gave `count` people Jan's address,
 * each named alone by a writer after it, so each parts to a card of
 * their own.
 */
const aliasesRowsRead = async (count: number): Promise<number> => {
  const owner = unique("person");
  const store = env.BRAIN_STORE.getByName(`person:${owner}`);
  const access: Access = { kind: "owner", person: owner };
  const janDoc = await addSource(
    store,
    "Jan de Vries is at jan@x.test",
    access
  );
  await add(
    access,
    [person("Jan de Vries", "jan@x.test")],
    [fromSource(janDoc, "Jan de Vries is at jan@x.test")],
    { store }
  );
  const aliases = Array.from(
    { length: count },
    (_, at) => `Alias${String(at)} Smit`
  );
  const mistaken = await addSource(
    store,
    aliases.map((name) => `${name} is at jan@x.test`).join("\n"),
    access
  );
  await add(
    access,
    aliases.map((name, at) => ({
      ...person(name, "jan@x.test"),
      key: `p${String(at)}`,
    })),
    aliases.map((name, at) => ({
      ...fromSource(mistaken, `${name} is at jan@x.test`),
      about: `p${String(at)}`,
    })),
    { store }
  );
  await add(
    access,
    aliases.map((name, at) => ({ ...person(name), key: `p${String(at)}` })),
    aliases.map((name, at) => ({
      ...byWriter(`${name} leads team ${String(at)}`),
      about: `p${String(at)}`,
    })),
    { store }
  );
  await tick(store);
  await tick(store);
  const rowsReadBy = await countRowsRead(store);
  return await rowsReadBy(async () => {
    await store.eraseSource({ source: mistaken.source, reason: "deleted" });
    await tick(store);
  });
};

/** The shared store before any test added to it: empty. */
let empty: Copy = { tables: [], others: [] };

/** Anna's card as a reader of her team finds her, and what Jan's card holds of hers and his. */
const joinOf = async (at: Awaited<ReturnType<typeof setUp>>) => {
  const found = await foundBy(at.anna, at.reader);
  const jan = await statementsOf(at.entity, at.reader);
  return {
    found: found.map((entity) => (entity === at.entity ? entity : "her own")),
    factOnJan: jan.includes(`${at.anna} leads procurement`),
    janIntact: jan.includes(`${at.jan} is at ${at.email}`),
  };
};

/** Anna parted from Jan's card, as `joinOf` sees it. */
const partedFromJan = { found: ["her own"], factOnJan: false, janIntact: true };

/** Ticks the shared store until its restore of `id` no longer runs: its state. */
const settled = async (id: string): Promise<string | undefined> => {
  for (let step = 0; step < 40; step += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one tick at a time
    const status = await shared().restoreStatus(id);
    if (status?.state !== "running") {
      return status?.state;
    }
    // oxlint-disable-next-line no-await-in-loop -- one tick at a time
    await tick();
  }
  const status = await shared().restoreStatus(id);
  return status?.state;
};

/** The parts the manifest of the export `id` names, in order. */
const partsOf = async (id: string): Promise<string[]> => {
  const object = await env.BRAIN_OBJECTS.get(`exports/${id}/manifest.json`);
  const manifest = z
    .object({ parts: z.array(z.object({ file: z.string() })) })
    .parse(await object?.json());
  return manifest.parts.map(({ file }) => file);
};

/** The file of the export `id`'s part holding `memory`. */
const partHolding = async (id: string, memory: string): Promise<string> => {
  for (const file of await partsOf(id)) {
    // oxlint-disable-next-line no-await-in-loop -- a part at a time
    const part = await env.BRAIN_OBJECTS.get(`exports/${id}/${file}`);
    // oxlint-disable-next-line no-await-in-loop -- a part at a time
    const text = await part?.text();
    if (text?.includes(memory) === true) {
      return file;
    }
  }
  return "";
};

/** Whether a file the store serves of the export `id` holds `text`. */
const servedHolding = async (id: string, text: string): Promise<boolean> => {
  const manifest = await shared().exportFile({ id, file: "manifest.json" });
  if (manifest === null) {
    return false;
  }
  const { parts } = z
    .object({ parts: z.array(z.object({ file: z.string() })) })
    .parse(JSON.parse(manifest));
  for (const { file } of parts) {
    // oxlint-disable-next-line no-await-in-loop -- a file at a time
    const served = await shared().exportFile({ id, file });
    if (served?.includes(text) === true) {
      return true;
    }
  }
  return false;
};

/** The state a restore of `id` started again answers, or "refused". */
const startedAgain = async (id: string): Promise<string> => {
  try {
    const { state } = await shared().startRestore(id, "test");
    return state;
  } catch {
    return "refused";
  }
};

/**
 * Restores the export `id` into the emptied shared store, its last part
 * (or the file `part`) gone from the second read on (`missing`), or cut
 * off with the restore's item of the queue lost (`interrupted`): the
 * restore's state once it stops.
 */
const failedAtLastPart = async (
  id: string,
  mode: "missing" | "interrupted",
  part?: string
): Promise<string | undefined> => {
  const bucket = env.BRAIN_OBJECTS;
  const parts = await partsOf(id);
  const last = `exports/${id}/${part ?? parts.at(-1) ?? ""}`;
  const reads = { last: 0 };
  await restore(shared(), empty);
  Reflect.set(env, "BRAIN_OBJECTS", {
    head: async (key: string) => await bucket.head(key),
    list: async (options?: R2ListOptions) => await bucket.list(options),
    put: async (key: string, value: ArrayBuffer | string) =>
      await bucket.put(key, value),
    delete: async (keys: string | string[]) => {
      await bucket.delete(keys);
    },
    get: async (key: string) => {
      if (key === last) {
        reads.last += 1;
      }
      if (key === last && reads.last >= 2 && mode === "interrupted") {
        throw new Error("reading the last part was cut off");
      }
      return key === last && reads.last >= 2 ? null : await bucket.get(key);
    },
  });
  try {
    await shared().startRestore(id, "test");
    for (let step = 0; step < 40 && reads.last < 2; step += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one tick at a time
      await tick();
    }
    if (mode === "interrupted") {
      await runInDurableObject(shared(), (_instance, state) => {
        state.storage.sql.exec(
          "DELETE FROM work_items WHERE kind = 'brain.restore'"
        );
      });
      await tick();
    }
  } finally {
    Reflect.set(env, "BRAIN_OBJECTS", bucket);
  }
  const status = await shared().restoreStatus(id);
  return status?.state;
};

/** Whether `read` is refused as a store restoring an export refuses, or answers. */
const whileRestoring = async (
  read: () => Promise<unknown>
): Promise<"refused" | "answered"> => {
  try {
    await read();
    return "answered";
  } catch (error) {
    if (error instanceof Error && error.message === restoringNow) {
      return "refused";
    }
    throw error;
  }
};

/**
 * How each read of `at`'s cards answers while the running restore of `id`
 * reads its last part to write it, the parts before it written: those
 * naming which entity a memory is on, and those that don't (a version).
 * Observe inside the read so no request waits on another. Then check
 * the final restore state.
 */
const readsBetweenParts = async (
  id: string,
  at: Awaited<ReturnType<typeof setUp>>
) => {
  const bucket = env.BRAIN_OBJECTS;
  const parts = await partsOf(id);
  const last = `exports/${id}/${parts.at(-1) ?? ""}`;
  const reads = { last: 0 };
  const { reader } = at;
  const entity = { entity: at.entity, reader };
  const observe = async () => {
    const [linked, unlinked] = await Promise.all([
      Promise.all(
        [
          async () => await shared().findEntities({ reader, name: at.anna }),
          async () => await shared().readMemories(entity),
          async () => await shared().readEntity(entity),
          async () => await shared().readEntityNames(entity),
          async () => await shared().readCard(entity),
          async () => await shared().listContested({ reader }),
          async () =>
            await shared().readableMemories({
              memories: [at.procurement],
              reader,
            }),
          async () =>
            await shared().recall({
              question: at.anna,
              reader,
              budget: { tokens: recallBudgetMax },
            }),
          async () =>
            await shared().readVersionChange({ ...at.janDoc, reader }),
        ].map(whileRestoring)
      ),
      Promise.all(
        [
          async () => await shared().accessEpoch(reader),
          async () => await shared().readVersion({ ...at.janDoc, reader }),
          async () =>
            await shared().readableVersions({
              versions: [at.janDoc],
              reader,
            }),
        ].map(whileRestoring)
      ),
    ]);
    return { linked, unlinked };
  };
  let between: Awaited<ReturnType<typeof observe>> | undefined;
  Reflect.set(env, "BRAIN_OBJECTS", {
    head: async (key: string) => await bucket.head(key),
    list: async (options?: R2ListOptions) => await bucket.list(options),
    put: async (key: string, value: ArrayBuffer | string) =>
      await bucket.put(key, value),
    delete: async (keys: string | string[]) => {
      await bucket.delete(keys);
    },
    get: async (key: string) => {
      if (key === last) {
        reads.last += 1;
      }
      // Checked first, then read to write it.
      if (key === last && reads.last === 2) {
        between = await observe();
      }
      return await bucket.get(key);
    },
  });
  try {
    await shared().startRestore(id, "test");
    for (let step = 0; step < 40 && reads.last < 2; step += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one tick at a time
      await tick();
    }
  } finally {
    Reflect.set(env, "BRAIN_OBJECTS", bucket);
  }
  return { between, ended: await settled(id) };
};

/** Every read of `readsBetweenParts` refused that names a link, none other. */
const heldBetweenParts = {
  linked: Array.from({ length: 9 }, () => "refused"),
  unlinked: ["answered", "answered", "answered"],
};

/**
 * Rows read erasing a document that joined `count` people named alike to
 * Jan, each by her own address, with as many named alone (below).
 */
const rowsWhenAlike = async (count: number): Promise<number> => {
  const owner = unique("person");
  const store = env.BRAIN_STORE.getByName(`person:${owner}`);
  const access: Access = { kind: "owner", person: owner };
  const addresses = Array.from(
    { length: count },
    (_, at) => `kim${String(at)}@x.test`
  );
  const jan = await add(
    access,
    [person("Jan de Vries", "jan@x.test")],
    [byWriter("Jan de Vries is at jan@x.test")],
    { store }
  );
  const lines = addresses.map((address) => `Jan de Vries: ${address}`);
  const bridge = await addSource(store, lines.join("\n"), access);
  await add(
    access,
    addresses.map((address, at) => ({
      ...person("Jan de Vries"),
      key: `j${String(at)}`,
      identifiers: ["jan@x.test", address].map((value) => ({
        type: "email" as const,
        value,
      })),
    })),
    lines.map((line, at) => ({
      ...fromSource(bridge, line),
      about: `j${String(at)}`,
    })),
    { store }
  );
  await add(
    access,
    addresses.map((address, at) => ({
      ...person("Kim Lee", address),
      key: `k${String(at)}`,
    })),
    addresses.map((address, at) => ({
      ...byWriter(`Kim Lee uses ${address}`),
      about: `k${String(at)}`,
    })),
    { store }
  );
  for (let at = 0; at < count; at += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one by her name alone each
    await add(
      access,
      [person("Kim Lee")],
      [byWriter(`Kim Lee leads team ${String(at)}`)],
      { store }
    );
  }
  await tick(store);
  await tick(store);
  const reader = { person: owner, groups: [] };
  const joined = await statementsOf(jan.entities.p, reader, store);
  const rowsReadBy = await countRowsRead(store);
  const rows = await rowsReadBy(async () => {
    await store.eraseSource({ source: bridge.source, reason: "deleted" });
    await tick(store);
  });
  // They were on his card (a page of them), and none is now.
  expect({
    joined: joined.length > count,
    left: await statementsOf(jan.entities.p, reader, store),
  }).toStrictEqual({
    joined: true,
    left: ["Jan de Vries is at jan@x.test"],
  });
  return rows;
};

/** A person `name` gives, with every one of `emails`. */
const mailed = (name: string, ...emails: string[]): NewEntity => ({
  ...person(name),
  identifiers: emails.map((value) => ({ type: "email" as const, value })),
});

/** A team of its own, a reader of it, and Jan and Anna named uniquely, with an address of Jan's. */
const people = () => {
  const group = unique("team");
  return {
    access: audience(group),
    reader: readerOf(unique("reader"), group),
    jan: unique("Jan de Vries"),
    anna: unique("Anna Smit"),
    email: `${unique("jan")}@example.test`,
  };
};

/** Erases the person with the given addresses. */
const erasePerson = async (...emails: string[]): Promise<void> => {
  await shared().erasePersonShared({
    person: unique("person"),
    identifiers: emails.map((value) => ({ type: "email" as const, value })),
    reason: "person_erased",
  });
};

const writtenIds = async (
  writer: string,
  reader: Reader,
  commonGroup?: string
) => {
  const { memories } = await shared().listWritten({
    writer,
    reader,
    commonGroup,
  });
  return memories.map(({ id }) => id);
};

/** Retires `memory`, the writer's, as `reader` may read it. */
const retire = async (memory: string, reader: Reader): Promise<void> => {
  await shared().retireMemory({
    memory,
    reader,
    writer: "writer",
    change: crypto.randomUUID(),
  });
};

describe("a link whose evidence is erased", () => {
  beforeAll(async () => {
    empty = await copyOf(shared());
  });

  it.each([false, true])(
    "refuses a public replacement relying on a private bridge (multiple %s)",
    async (multiple) => {
      const { jan, anna, email, reader, access } = people();
      const secret = unique("secret");
      const insider = readerOf("insider", ...reader.groups, secret);
      const known = await add(access, [person(jan, email)], [byWriter(jan)]);
      const other = await add(access, [person(anna)], [byWriter(anna)]);
      const doc = await addSource(shared(), anna, audience(secret));
      await add(
        audience(secret),
        [person(anna, email)],
        [fromSource(doc, anna)]
      );
      await expect(foundBy(anna, insider)).resolves.toStrictEqual([
        known.entities.p,
      ]);
      await expect(
        add(
          access,
          [person(jan, email, known.entities.p)],
          [
            byWriter("Changed", {
              replaces: multiple
                ? [...known.memories, ...other.memories]
                : other.memories,
            }),
          ],
          { reader: insider }
        )
      ).rejects.toThrow("replaces a memory it may not name");
      await expect(foundBy(anna, reader)).resolves.toStrictEqual([
        other.entities.p,
      ]);
      await erase(doc);
      await expect(foundBy(anna, insider)).resolves.toStrictEqual([
        other.entities.p,
      ]);
    }
  );

  it("keeps single-word mentions separate even in the same source", async () => {
    const { reader, access } = people();
    const doc = await addSource(
      shared(),
      "Jan leads sales. Jan runs finance.",
      access
    );
    const first = await add(
      access,
      [person("Jan")],
      [fromSource(doc, "Jan leads sales.")]
    );
    const second = await add(
      access,
      [person("Jan")],
      [fromSource(doc, "Jan runs finance.")]
    );
    await expect(cardsOf("Jan", reader)).resolves.toStrictEqual([
      { id: first.entities.p, holds: ["Jan leads sales."] },
      { id: second.entities.p, holds: ["Jan runs finance."] },
    ]);
  });

  it("keeps a new mention independent of evidence attached by explicit id", async () => {
    const { jan, anna, email, reader, access } = people();
    const first = await add(
      access,
      [person(jan, email)],
      [byWriter("Original")]
    );
    await add(
      access,
      [person(anna, "anna@mutated.test", first.entities.p)],
      [byWriter("By id")],
      { reader }
    );
    await retire(first.memories[0] ?? "", reader);
    await add(access, [person(jan, email)], [byWriter("New mention")]);
    await expect(cardsOf(anna, reader)).resolves.toStrictEqual([
      { id: first.entities.p, holds: ["By id", "Original"] },
    ]);
  });

  it("erases only the name unambiguous in its source audience", async () => {
    const company = unique("company");
    const sales = unique("sales");
    const access = audience(company);
    const both = readerOf("member", company, sales);
    const name = "Anna Smith";
    const email = "anna1@company.test";
    await add(access, [person(name, email)], [byWriter("Company directory")]);
    const seller = await add(
      audience(sales),
      [person(name, "anna2@company.test")],
      [byWriter("Sales directory")]
    );
    const first = await addSource(shared(), "Company mention", access);
    const second = await addSource(shared(), "Sales mention", audience(sales));
    const visible = await add(
      access,
      [person(name)],
      [fromSource(first, "Company mention")]
    );
    const restricted = await add(
      access,
      [person(name)],
      [fromSource(second, "Sales mention")]
    );
    const request = {
      reader: both,
      memories: [...visible.memories, ...restricted.memories],
    };
    await expect(readableIds(shared(), request)).resolves.toStrictEqual(
      request.memories
    );
    await erasePerson(email);
    await expect(readableIds(shared(), request)).resolves.toStrictEqual(
      restricted.memories
    );
    await expect(cardsOf(name, both)).resolves.toStrictEqual([
      { id: seller.entities.p, holds: ["Sales directory", "Sales mention"] },
    ]);
  });

  it.each([
    { both: false, named: false, bridgeFirst: false },
    { both: true, named: false, bridgeFirst: false },
    { both: true, named: false, bridgeFirst: true },
    { both: true, named: true, bridgeFirst: false },
    { both: true, named: true, bridgeFirst: true },
  ])(
    "revisits a third team's name when a bridge unites both holders (both addresses $both, named bridge $named, bridge first $bridgeFirst)",
    async ({ both, named, bridgeFirst }) => {
      const { anna, email, reader, access } = people();
      const alias = `${unique("alias")}@example.test`;
      const bridge = unique("bridge");
      const sales = unique("sales");
      const addBridge = async () =>
        await add(
          audience(bridge),
          [mailed(named ? anna : "Directory record", email, alias)],
          [byWriter("Same person")]
        );
      if (bridgeFirst) {
        await addBridge();
      }
      await add(access, [person(anna, email)], [byWriter("First holder")]);
      await add(access, [person(anna, alias)], [byWriter("Second holder")]);
      if (!bridgeFirst) {
        await addBridge();
      }
      const loose = await add(
        audience(sales),
        [person(anna)],
        [byWriter("Leads sales")]
      );
      await expect(
        foundBy(anna, readerOf("member", ...reader.groups, sales))
      ).resolves.toHaveLength(3);
      await expect(
        foundBy(anna, readerOf("member", ...reader.groups, bridge, sales))
      ).resolves.toHaveLength(1);
      await erasePerson(...(both ? [email, alias] : [email]));
      await expect(
        readableIds(shared(), {
          reader: readerOf("member", sales),
          memories: loose.memories,
        })
      ).resolves.toStrictEqual([]);
    }
  );

  it("separates single-word customers when their shared contact is erased", async () => {
    const { access, reader, email } = people();
    await add(
      access,
      [customerWithContact("Acme", email)],
      [byWriter("Orders monthly")]
    );
    await add(
      access,
      [customerWithContact("Globex", email)],
      [byWriter("Orders weekly")]
    );
    const joined = await foundBy("Acme", reader);
    expect(joined).toHaveLength(1);
    await expect(foundBy("Globex", reader)).resolves.toStrictEqual(joined);
    await erasePerson(email);
    const [acme] = await foundBy("Acme", reader);
    const [globex] = await foundBy("Globex", reader);
    await expect(statementsOf(acme, reader)).resolves.toStrictEqual([
      "Orders monthly",
    ]);
    await expect(statementsOf(globex, reader)).resolves.toStrictEqual([
      "Orders weekly",
    ]);
  });

  it("keeps a retired note with two live namesakes off both cards and outside either erasure", async () => {
    const { jan, anna, email, reader, access } = people();
    const first = await add(access, [person(jan, email)], [byWriter("Jan")]);
    const second = await add(
      access,
      [person(anna, `${unique("anna")}@example.test`)],
      [byWriter("Anna")]
    );
    const ambiguous = await add(
      access,
      [{ ...person(jan), names: [jan, anna] }],
      [byWriter("Both names")]
    );
    await retire(ambiguous.memories[0] ?? "", reader);
    const before = await Promise.all(
      [first, second].map(
        async (card) => await statementsOf(card.entities.p, reader)
      )
    );
    await erasePerson(email);
    expect(before).toStrictEqual([["Jan"], ["Anna"]]);
    await expect(statementsOf(ambiguous.entities.p, reader)).resolves.toContain(
      "Both names"
    );
  });

  it("closes a name held by two verified identifiers even when one has retired", async () => {
    const { jan, email, reader, access } = people();
    const ref = { type: "ref" as const, value: unique("directory:anna") };
    const known = await add(access, [person(jan)], [byWriter("Earlier note")]);
    const directory = await add(
      access,
      [{ ...person(jan, undefined, known.entities.p), identifiers: [ref] }],
      [byWriter("Old directory")],
      { reader }
    );
    await retire(directory.memories[0] ?? "", reader);
    await add(access, [person(jan, email)], [byWriter("Directory")]);
    const loose = await add(access, [person(jan)], [byWriter("Leads sales")]);
    await expect(foundBy(jan, reader)).resolves.toHaveLength(1);
    await shared().erasePersonShared({
      person: unique("member"),
      identifiers: [{ type: "email", value: email }, ref],
      reason: "person_erased",
    });
    await expect(
      readableIds(shared(), { reader, memories: loose.memories })
    ).resolves.toStrictEqual([]);
  });

  it("keeps standing on a live anchor but not through a withdrawn address alone", async () => {
    const { jan, anna, email, reader, access } = people();
    const directory = await addSource(shared(), jan, access);
    const known = await add(
      access,
      [person(jan, email)],
      [fromSource(directory, jan)]
    );
    const primary = await add(
      access,
      [{ key: "p", kind: "person", id: known.entities.p }],
      [byWriter("Lives in Berlin")],
      { reader }
    );
    const mistake = await add(
      access,
      [person(anna, email)],
      [byWriter("Works in Sales")]
    );
    const request = {
      reader,
      about: known.entities.p,
      memories: [...primary.memories, ...mistake.memories],
    };
    await expect(readableIds(shared(), request)).resolves.toStrictEqual(
      request.memories
    );
    await retire(primary.memories[0] ?? "", reader);
    await retire(mistake.memories[0] ?? "", reader);
    await expect(readableIds(shared(), request)).resolves.toStrictEqual(
      primary.memories
    );
  });

  it.each([
    [false, "current"],
    [true, "current"],
    [false, "former"],
    [true, "former"],
    [false, "both"],
    [true, "both"],
  ] as const)(
    "keeps a reused address on separate histories and erases only verified holders (retired first %s, erase %s)",
    async (first, verified) => {
      const { jan, anna, email, reader, access } = people();
      const group = unique("directory");
      const both = readerOf("member", group, ...reader.groups);
      const ref = { type: "ref" as const, value: unique("directory:current") };
      const prior = { type: "ref" as const, value: unique("directory:former") };
      const former = async () => {
        const card = await add(
          access,
          [
            verified === "former"
              ? {
                  ...person(anna),
                  identifiers: [prior, { type: "email", value: email }],
                }
              : person(anna, email),
          ],
          [byWriter("Former holder")]
        );
        await retire(card.memories[0] ?? "", reader);
        return card;
      };
      const current = async () =>
        await add(
          audience(group),
          [
            {
              ...person(jan),
              identifiers: [ref, { type: "email", value: email }],
            },
          ],
          [byWriter("Current holder")]
        );
      const earlier = first ? await former() : await current();
      const old = first ? earlier : await former();
      const now = first ? await current() : earlier;
      expect(old.entities.p).not.toBe(now.entities.p);
      const histories = async () =>
        await Promise.all(
          [old, now].map(
            async (card) => await statementsOf(card.entities.p, both)
          )
        );
      const before = await histories();
      await shared().erasePersonShared({
        person: unique("member"),
        identifiers: {
          current: [ref],
          former: [prior],
          both: [{ type: "email" as const, value: email }],
        }[verified],
        reason: "person_erased",
      });
      const after = await histories();
      // An explicitly verified address still covers even a retired holder.
      await erasePerson(email);
      expect({ before, after, exact: await histories() }).toStrictEqual({
        before: [["Former holder"], ["Current holder"]],
        after: {
          current: [["Former holder"], []],
          former: [[], ["Current holder"]],
          both: [[], []],
        }[verified],
        exact: [[], []],
      });
    }
  );

  it.each(["unique", "ambiguous", "other label", "other full name"])(
    "requires independent support for a retired customer's short label (%s)",
    async (mode) => {
      const { email, reader, access } = people();
      const group = unique("directory");
      const both = readerOf("member", group, ...reader.groups);
      const short = unique("Acme");
      const other = unique("Belgium");
      const known = await add(
        audience(group),
        [{ ...customerOf(short, email), names: [short, `${short} NL`] }],
        [byWriter("Directory")]
      );
      if (mode === "ambiguous" || mode === "other label") {
        await add(
          audience(group),
          [
            {
              ...customerOf(short, `${unique("other")}@example.test`),
              names: [mode === "ambiguous" ? short : other, `${short} BE`],
            },
          ],
          [byWriter("Namesake")]
        );
      }
      const names = [short];
      if (mode === "other label") {
        names.push(other);
      }
      if (mode === "other full name") {
        names.push(`${short} BE`);
      }
      const report = await add(
        access,
        [{ ...customerOf(short, email), names }],
        [byWriter("Sales")]
      );
      const check = async () =>
        await Promise.all(
          [known, report].map(
            async (card) =>
              await readableIds(shared(), {
                reader: both,
                about: card.entities.p,
                memories: report.memories,
              })
          )
        );
      await expect(check()).resolves.toStrictEqual([
        report.memories,
        report.memories,
      ]);
      await retire(report.memories[0] ?? "", reader);
      const kept = mode === "unique" ? report.memories : [];
      await expect(check()).resolves.toStrictEqual([kept, kept]);
    }
  );

  it.each(["shared", "conflicting"])(
    "does not support a correction through a %s short label",
    async (mode) => {
      const { jan, anna, email, reader, access } = people();
      const group = unique("directory");
      const both = readerOf("member", group, ...reader.groups);
      const label = unique("Jan");
      const known = await add(
        audience(group),
        [{ ...person(jan, email), names: [jan, label] }],
        [byWriter("Directory")]
      );
      if (mode === "shared") {
        await add(
          audience(group),
          [
            {
              ...person(anna, `${unique("other")}@example.test`),
              names: [anna, label],
            },
          ],
          [byWriter("Namesake")]
        );
      }
      const report = await add(
        access,
        [
          {
            ...person(jan, email),
            names: mode === "shared" ? [label] : [anna, label],
          },
        ],
        [byWriter("Sales")]
      );
      const check = async () =>
        await Promise.all(
          [known, report].map(
            async (card) =>
              await readableIds(shared(), {
                reader: both,
                about: card.entities.p,
                memories: report.memories,
              })
          )
        );
      await expect(check()).resolves.toStrictEqual([
        report.memories,
        report.memories,
      ]);
      await retire(report.memories[0] ?? "", reader);
      await expect(check()).resolves.toStrictEqual([[], []]);
    }
  );

  it("keeps the active role when a writer takes back a scheduled role", async () => {
    const { jan, reader, access } = people();
    const role = async (value: string, validFrom?: Date) =>
      await add(
        access,
        [person(jan)],
        [byWriter(value, { attribute: "role", value, validFrom })]
      );
    const active = await role("Sales");
    const future = new Date("2100-01-01");
    const scheduled = await role("VP", future);
    const roles = async () =>
      await Promise.all(
        [undefined, future].map(async (asOf) => {
          const { memories } = await shared().readMemories({
            reader,
            entity: active.entities.p ?? "",
            attribute: "role",
            asOf,
          });
          return memories.map(({ id }) => id);
        })
      );
    await expect(roles()).resolves.toStrictEqual([
      active.memories,
      scheduled.memories,
    ]);
    const request = {
      writer: "writer",
      memory: scheduled.memories[0] ?? "",
      change: unique("cancel"),
    };
    const change = await shared().retireWritten(request);
    await expect(shared().retireWritten(request)).resolves.toStrictEqual(
      change
    );
    await expect(roles()).resolves.toStrictEqual([
      active.memories,
      active.memories,
    ]);
  });

  it.each(["name", "identifier", "relation"])(
    "judges a team repeat of the same identifier by the evidence it adds (%s)",
    async (mode) => {
      const { jan, email, access, reader } = people();
      const company = unique("company");
      const writer = unique("writer");
      const report = async (value: string) =>
        await add(
          audience(company),
          [person(jan, mode === "relation" ? undefined : email)],
          [
            byWriter(value, {
              attribute: "role",
              value,
              basis: { kind: "writer", writer },
            }),
          ]
        );
      const old = await report("Sales");
      const latest = await report("VP");
      await (mode === "relation"
        ? add(
            access,
            [person(jan), { ...person(jan), key: "q" }],
            [byWriter("Namesakes", { object: "q" })]
          )
        : add(
            access,
            [person(jan, mode === "name" ? undefined : email)],
            [byWriter("Directory")]
          ));
      const both = readerOf(writer, company, ...reader.groups);
      const { memories } = await shared().listWritten({
        writer,
        reader: both,
        commonGroup: company,
      });
      const kept = mode === "relation" ? old.memories : [];
      expect(memories.map(({ id }) => id)).toStrictEqual([
        ...kept,
        ...latest.memories,
      ]);
      await shared().retireWritten({
        writer,
        memory: latest.memories[0] ?? "",
        commonGroup: company,
        change: unique("withdraw"),
      });
      await expect(
        readableIds(shared(), {
          reader: both,
          memories: [...old.memories, ...latest.memories],
        })
      ).resolves.toStrictEqual(kept);
    }
  );

  it.each([
    "directory first",
    "directory last",
    "namesake first",
    "namesake last",
    "split",
    "separate keys",
  ])(
    "checks a team mention against one live company anchor (%s)",
    async (mode) => {
      const { jan, email, access, reader } = people();
      const company = unique("company");
      const everyone = audience(company);
      const writer = unique("writer");
      const both = readerOf(writer, company, ...reader.groups);
      const identified = person(jan, email);
      const address = { ...identified, names: [] };
      const directory = async () => {
        if (mode === "split") {
          const second = await add(
            everyone,
            [address],
            [byWriter("First address")]
          );
          await add(
            everyone,
            [identified, { key: "q", kind: "person", id: second.entities.p }],
            [byWriter("Namesakes", { object: "q" })]
          );
        } else if (mode.startsWith("namesake")) {
          await add(
            everyone,
            [person(jan, `${unique("other")}@example.test`)],
            [byWriter("Namesake")]
          );
        } else if (mode === "separate keys") {
          await add(everyone, [address], [byWriter("Address only")]);
        } else {
          await add(
            everyone,
            [
              {
                ...identified,
                identifiers: [
                  { type: "email", value: email },
                  { type: "ref", value: unique("crm:jan") },
                ],
              },
            ],
            [byWriter("Directory")]
          );
        }
      };
      const protectedCopy = mode === "split" || mode === "separate keys";
      const mention = mode.startsWith("directory") ? address : identified;
      const subject = protectedCopy ? person(jan) : mention;
      const report = async (value: string) => {
        const { memories } = await add(
          everyone,
          [subject],
          [
            byWriter(value, {
              attribute: "role",
              value,
              basis: { kind: "writer", writer },
            }),
            // A second lineage keeps identical identifiers on independent anchors.
            byWriter("Directory entry"),
          ]
        );
        return memories.slice(0, 1);
      };
      if (!mode.endsWith("last")) {
        await directory();
      }
      const old = await report("Sales");
      const latest = await report("VP");
      if (mode.endsWith("last")) {
        await directory();
      }
      await add(access, [identified], [byWriter("Team directory")]);
      const ids = [...old, ...latest];
      const list = async () => await writtenIds(writer, both, company);
      const current = async (view: Reader) => {
        const [original] = await shared().readableMemories({
          reader: view,
          memories: old,
        });
        const card = await shared().readMemories({
          reader: view,
          entity: original?.about ?? "",
        });
        return card.memories
          .filter(({ id }) => ids.includes(id))
          .map(({ id }) => id);
      };
      const before = await list();
      const team = await current(both);
      const general = await current(readerOf(writer, company));
      await shared().retireWritten({
        writer,
        memory: latest[0] ?? "",
        commonGroup: company,
        change: unique("withdraw"),
      });
      const kept = protectedCopy ? old : [];
      expect({
        general,
        team,
        before,
        after: await list(),
        remaining: await readableIds(shared(), { reader: both, memories: ids }),
      }).toStrictEqual({
        general: latest,
        team: mode === "split" ? old : latest,
        before: [...kept, ...latest],
        after: kept,
        remaining: kept,
      });
    }
  );

  it.each([false, true])(
    "keeps a free statement separate from a relation with identical words (relation first %s)",
    async (relationFirst) => {
      const { jan, anna, reader, access } = people();
      const writer = unique("writer");
      const report = async (relation: boolean) =>
        await add(
          access,
          [person(jan), ...(relation ? [{ ...person(anna), key: "q" }] : [])],
          [
            byWriter("At work", {
              basis: { kind: "writer", writer },
              ...(relation ? { object: "q" } : {}),
            }),
          ]
        );
      const old = await report(relationFirst);
      const other = await report(!relationFirst);
      const latest = await report(!relationFirst);
      const list = async () => await writtenIds(writer, reader);
      await expect(list()).resolves.toStrictEqual([
        ...old.memories,
        ...latest.memories,
      ]);
      await shared().retireWritten({
        writer,
        memory: latest.memories[0] ?? "",
        change: unique("take back"),
      });
      await expect(list()).resolves.toStrictEqual(old.memories);
      await expect(
        readableIds(shared(), {
          reader,
          memories: [...old.memories, ...other.memories, ...latest.memories],
        })
      ).resolves.toStrictEqual(old.memories);
    }
  );

  it.each([false, true])(
    "keeps a team role independent of a retired company address (matching team first %s)",
    async (matchingFirst) => {
      const { jan, email, reader, access } = people();
      const company = unique("company");
      const writer = unique("writer");
      const everyone = audience(company);
      const sales = unique("sales");
      const both = readerOf(writer, company, sales, ...reader.groups);
      const role = (value: string) =>
        byWriter(value, {
          attribute: "role",
          value,
          basis: { kind: "writer", writer },
        });
      await add(everyone, [person(jan, email)], [byWriter("Directory")]);
      const match = async () =>
        await add(audience(sales), [person(jan, email)], [role("Sales")]);
      const first = matchingFirst ? await match() : undefined;
      const separate = await add(
        access,
        [{ ...person(jan, `${unique("other")}@example.test`), names: [] }],
        [role("Support")]
      );
      const past = await add(
        everyone,
        [person(jan, email, separate.entities.p)],
        [byWriter("Old address")],
        { reader: both }
      );
      await retire(past.memories[0] ?? "", both);
      const earlier = first ?? (await match());
      const latest = await add(everyone, [person(jan, email)], [role("VP")]);
      const list = async () => await writtenIds(writer, both, company);
      await expect(list()).resolves.toStrictEqual([
        ...separate.memories,
        ...latest.memories,
      ]);
      await shared().retireWritten({
        writer,
        memory: latest.memories[0] ?? "",
        commonGroup: company,
        change: unique("withdraw"),
      });
      await expect(list()).resolves.toStrictEqual(separate.memories);
      await expect(
        readableIds(shared(), {
          reader: both,
          memories: [
            ...earlier.memories,
            ...separate.memories,
            ...latest.memories,
          ],
        })
      ).resolves.toStrictEqual(separate.memories);
    }
  );

  it.each(["single team", "subset"])(
    "keeps a share current for readers with extra evidence (%s)",
    async (mode) => {
      const writer = unique("writer");
      const company = unique("company");
      const a = unique("sales");
      const b = unique("marketing");
      const c = unique("directory");
      const access: Access =
        mode === "subset"
          ? { kind: "readers", groups: [a, b, c] }
          : audience(a);
      const name = unique("Acme Corporation");
      const first = `${unique("first")}@example.test`;
      const second = `${unique("second")}@example.test`;
      const report = async (value: string) =>
        await add(
          access,
          [customerOf(name)],
          [
            byWriter(value, {
              attribute: "status",
              value,
              basis: { kind: "writer", writer },
            }),
          ]
        );
      const old = await report("Renewing");
      await add(audience(a), [customerOf(name, first)], [byWriter("First")]);
      await add(audience(b), [customerOf(name, second)], [byWriter("Second")]);
      await add(
        audience(c),
        [
          {
            ...customerOf(name),
            identifiers: [
              { type: "email", value: first },
              { type: "email", value: second },
            ],
          },
        ],
        [byWriter("Directory")]
      );
      const latest = await report("Churned");
      const ids = [...old.memories, ...latest.memories];
      const current = async (...groups: string[]) => {
        const reader = readerOf(writer, company, ...groups);
        const { memories } = await shared().readMemories({
          reader,
          entity: old.entities.p ?? "",
        });
        return memories
          .filter(({ id }) => ids.includes(id))
          .map(({ id }) => id);
      };
      await expect(current(a, b)).resolves.toStrictEqual(old.memories);
      await expect(current(a, b, c)).resolves.toStrictEqual(latest.memories);
      const list = async () => {
        const { memories } = await shared().listWritten({
          writer,
          reader: readerOf(writer, company, a),
          commonGroup: company,
        });
        return memories.map(({ id }) => id);
      };
      await expect(list()).resolves.toStrictEqual(ids);
      await shared().retireWritten({
        writer,
        memory: latest.memories[0] ?? "",
        change: unique("take back"),
        commonGroup: company,
      });
      await expect(current(a, b)).resolves.toStrictEqual(old.memories);
      await expect(list()).resolves.toStrictEqual(old.memories);
    }
  );

  it.each(["role", "subject", "object", "combined"])(
    "keeps an earlier %s when one audience sees a namesake",
    async (mode) => {
      const { jan, anna, email, reader, access } = people();
      const other = unique("other");
      const company = unique("company");
      const groups = [...reader.groups, other];
      const writer = unique("writer");
      const views = [
        readerOf(writer, ...reader.groups, company),
        readerOf(writer, other, company),
        readerOf(writer, ...groups, company),
      ];
      const role = mode === "role" || mode === "combined";
      const relation =
        mode === "subject" ? { object: "q" } : { about: "q", object: "p" };
      const report = async (value: string, address?: string) => {
        const who = person(jan, address);
        const colleague = { ...person(anna), key: "q" };
        return await add(
          { kind: "readers", groups },
          role ? [who] : [who, colleague],
          [
            byWriter(role ? value : "Reports", {
              basis: { kind: "writer", writer },
              ...(role ? { attribute: "role", value } : relation),
            }),
          ]
        );
      };
      const first = await report("Sales", email);
      const second = `${unique("other")}@example.test`;
      await add(access, [person(jan, second)], [byWriter("Namesake")]);
      if (mode === "combined") {
        // B can resolve A's ambiguity only for readers in both.
        await add(
          audience(other),
          [
            {
              ...person(jan),
              identifiers: [
                { type: "email", value: email },
                { type: "email", value: second },
              ],
            },
          ],
          [byWriter("Directory")]
        );
      }
      const latest = await report("VP");
      const current = async () =>
        await Promise.all(
          views.map(async (who) => {
            const { memories } = await shared().readMemories({
              reader: who,
              entity: first.entities.p ?? "",
            });
            return memories
              .filter(
                ({ id }) =>
                  first.memories.includes(id) || latest.memories.includes(id)
              )
              .map(({ id }) => id);
          })
        );
      await expect(current()).resolves.toStrictEqual([
        first.memories,
        latest.memories,
        mode === "combined" ? latest.memories : first.memories,
      ]);
      const listed = async () => {
        const { memories } = await shared().listWritten({
          writer,
          reader: views[1] ?? reader,
          commonGroup: company,
        });
        return memories.map(({ id }) => id);
      };
      await expect(listed()).resolves.toStrictEqual([
        ...first.memories,
        ...latest.memories,
      ]);
      await shared().retireWritten({
        writer,
        memory: latest.memories[0] ?? "",
        change: unique("withdraw"),
        commonGroup: company,
      });
      await expect(current()).resolves.toStrictEqual(
        views.map(() => first.memories)
      );
      await expect(listed()).resolves.toStrictEqual(first.memories);
    }
  );

  it.each([
    "single word",
    "no name",
    "variant",
    "same",
    "known spelling",
  ] as const)(
    "distinguishes retired address history from correction evidence (%s)",
    async (label) => {
      const { jan, email, access, reader } = people();
      const other = unique("directory");
      const both = readerOf("member", other, ...reader.groups);
      const variant = unique("J. de Vries");
      const known = await add(
        audience(other),
        [
          {
            ...person(jan, email),
            names: label === "known spelling" ? [jan, variant] : [jan],
          },
        ],
        [byWriter("Directory")]
      );
      const names = {
        "no name": [],
        "single word": ["Anna"],
        variant: [variant],
        "known spelling": [variant],
        same: [jan],
      }[label];
      const report = await add(
        access,
        [{ ...person(jan, email), names }],
        [byWriter("Sales")]
      );
      expect(report.entities.p).not.toBe(known.entities.p);
      await retire(report.memories[0] ?? "", reader);
      const standing = async (about: string | undefined) =>
        await readableIds(shared(), {
          reader: both,
          about,
          memories: report.memories,
        });
      const supported = label === "same" || label === "known spelling";
      const kept = supported ? report.memories : [];
      await expect(standing(known.entities.p)).resolves.toStrictEqual(kept);
      await expect(standing(report.entities.p)).resolves.toStrictEqual(kept);
      await expect(
        Promise.all(
          [known, report].map(
            async (card) => await statementsOf(card.entities.p, both)
          )
        )
      ).resolves.toStrictEqual(
        supported
          ? [
              ["Directory", "Sales"],
              ["Directory", "Sales"],
            ]
          : [["Directory"], ["Sales"]]
      );
      await retire(known.memories[0] ?? "", both);
      await expect(standing(report.entities.p)).resolves.toStrictEqual([]);
    }
  );

  it("allows a writer to withdraw a company role while their narrower role remains", async () => {
    const { jan, email, reader, access } = people();
    const writer = unique("writer");
    const company = unique("company");
    const member = readerOf(writer, company);
    const team = readerOf(writer, company, ...reader.groups);
    const role = (value: string) =>
      byWriter(value, {
        basis: { kind: "writer", writer },
        attribute: "role",
        value,
      });
    const first = await add(
      audience(company),
      [person(jan, email)],
      [role("Sales")]
    );
    const entity = first.entities.p ?? "";
    const next = await add(
      access,
      [{ key: "p", kind: "person", id: entity }],
      [role("VP")],
      { reader: team }
    );
    const current = async () =>
      await Promise.all(
        [member, team].map(async (who) => {
          const { memories } = await shared().readMemories({
            reader: who,
            entity,
          });
          return memories.map(({ id }) => id);
        })
      );
    const request = { writer, reader: member, commonGroup: company, limit: 1 };
    const page = await shared().listWritten(request);
    const later = await shared().listWritten({ ...request, after: page.next });
    await expect(current()).resolves.toStrictEqual([
      first.memories,
      next.memories,
    ]);
    expect(page.memories.map(({ memory }) => memory?.statement)).toStrictEqual([
      "Sales",
    ]);
    expect(later.memories.map(({ id, memory }) => [id, memory])).toStrictEqual([
      [next.memories[0], null],
    ]);
    await shared().retireWritten({
      writer,
      commonGroup: company,
      memory: first.memories[0] ?? "",
      change: unique("take back"),
    });
    await expect(current()).resolves.toStrictEqual([[], next.memories]);
    const remaining = await shared().listWritten(request);
    expect(remaining.memories).toStrictEqual(later.memories);
  });

  it.each([
    "company",
    "namesake",
    "private bridge",
    "narrower",
    "narrower physical",
    "partial bridge",
  ])(
    "withdraws only reports superseded for all their readers (%s)",
    async (mode) => {
      const { jan, email, access, reader } = people();
      const other = unique("other");
      const company = unique("company");
      const writer = unique("writer");
      const basis = { kind: "writer" as const, writer };
      const member = readerOf("member", company, ...reader.groups);
      const groups = [...reader.groups, other];
      const both = { kind: "readers" as const, groups };
      const bridge = mode === "private bridge" || mode === "partial bridge";
      const second = `${unique("second")}@example.test`;
      const narrower = mode === "narrower" || mode === "narrower physical";
      const previousAccess = narrower ? audience(company) : access;
      const first = await add(
        mode === "partial bridge" ? both : previousAccess,
        [person(jan, email)],
        [byWriter("Sales", { basis, attribute: "role", value: "Sales" })]
      );
      if (bridge) {
        await add(
          audience(other),
          [
            {
              ...person(jan),
              identifiers: [
                { type: "email", value: email },
                { type: "email", value: second },
              ],
            },
          ],
          [byWriter("Directory")]
        );
      } else if (mode === "namesake") {
        await add(
          audience(other),
          [person(jan, second)],
          [byWriter("Namesake")]
        );
      }
      const nextAccess = narrower ? access : both;
      const address = mode === "namesake" ? undefined : email;
      const latest = await add(
        mode === "company" ? audience(company) : nextAccess,
        [
          person(
            jan,
            bridge ? second : address,
            mode === "narrower physical" ? first.entities.p : undefined
          ),
        ],
        [byWriter("VP", { basis, attribute: "role", value: "VP" })],
        { reader: readerOf(writer, ...groups, company) }
      );
      // Even if only the first team received the original, a reader
      // in both teams can still see that copy as current.
      const { memories: current } = await shared().readMemories({
        reader: readerOf(writer, ...groups, company),
        entity: first.entities.p ?? "",
      });
      expect(
        current
          .filter(({ id }) => first.memories.includes(id))
          .map(({ id }) => id)
      ).toStrictEqual(mode === "namesake" ? first.memories : []);
      const kept =
        bridge || narrower || mode === "namesake" ? first.memories : [];
      const list = async () => {
        const { memories } = await shared().listWritten({
          writer,
          reader: readerOf(writer, ...groups, company),
          commonGroup: company,
        });
        return memories.map(({ id }) => id);
      };
      await expect(list()).resolves.toStrictEqual([
        ...kept,
        ...latest.memories,
      ]);
      const lost = await shared().listWritten({
        writer,
        reader: readerOf(writer),
        commonGroup: company,
      });
      expect(lost.memories.map(({ memory }) => memory)).toStrictEqual(
        [...kept, ...latest.memories].map(() => null)
      );
      await shared().retireWritten({
        writer,
        memory: latest.memories[0] ?? "",
        change: unique("take back"),
        commonGroup: company,
      });
      await expect(list()).resolves.toStrictEqual(kept);
      await expect(
        readableIds(shared(), {
          reader: member,
          memories: [...first.memories, ...latest.memories],
        })
      ).resolves.toStrictEqual(kept);
    }
  );

  it.each(["erasing", "no readers"])(
    "ignores a namesake from a source with %s when taking back shares",
    async (mode) => {
      const { jan, email, reader, access } = people();
      const writer = unique("writer");
      const report = async (value: string) =>
        await add(
          access,
          [person(jan)],
          [
            byWriter(value, {
              attribute: "role",
              value,
              basis: { kind: "writer", writer },
            }),
          ]
        );
      const old = await report("Sales");
      const outsider = audience(unique("team"));
      const doc = await addSource(shared(), jan, outsider);
      await add(outsider, [person(jan, email)], [fromSource(doc, jan)]);
      const latest = await report("VP");
      await (mode === "erasing"
        ? shared().eraseSource({ source: doc.source, reason: "deleted" })
        : shared().changeReaders({
            source: doc.source,
            change: unique("change"),
            access: { kind: "none" },
          }));
      const { memories } = await shared().listWritten({ writer, reader });
      expect(memories.map(({ id }) => id)).toStrictEqual(latest.memories);
      await shared().retireWritten({
        writer,
        memory: latest.memories[0] ?? "",
        change: unique("withdraw"),
      });
      await expect(
        readableIds(shared(), {
          reader,
          memories: [...old.memories, ...latest.memories],
        })
      ).resolves.toStrictEqual([]);
    }
  );

  it.each(["same", "wider"])(
    "takes back earlier reports linked through a common directory with a %s audience",
    async (audienceSize) => {
      const { jan, email, access, reader } = people();
      const company = unique("company");
      const member = readerOf("writer", company, ...reader.groups);
      const directory = await add(
        audience(company),
        [person(jan, email)],
        [byWriter("Directory")]
      );
      const earlier = await add(
        access,
        [{ key: "p", kind: "person", id: directory.entities.p }],
        [byWriter("Sales", { attribute: "role", value: "Sales" })],
        { reader: member }
      );
      const latest = await add(
        audienceSize === "same"
          ? access
          : { kind: "readers", groups: [...reader.groups, unique("other")] },
        [person(jan, email)],
        [byWriter("VP", { attribute: "role", value: "VP" })]
      );
      await shared().retireWritten({
        memory: latest.memories[0] ?? "",
        writer: "writer",
        change: unique("withdraw"),
        commonGroup: company,
      });
      await expect(
        readableIds(shared(), {
          reader: member,
          memories: [...earlier.memories, ...latest.memories],
        })
      ).resolves.toStrictEqual([]);
    }
  );

  it("closes retired name-only history written before the identifying card", async () => {
    const { jan, email, reader, access } = people();
    const earlier = await add(
      access,
      [person(jan)],
      [byWriter("Earlier note")]
    );
    await retire(earlier.memories[0] ?? "", reader);
    await add(access, [person(jan, email)], [byWriter("Directory")]);
    await expect(statementsOf(earlier.entities.p, reader)).resolves.toContain(
      "Earlier note"
    );
    await erasePerson(email);
    await expect(
      statementsOf(earlier.entities.p, reader)
    ).resolves.toStrictEqual([]);
  });

  it("closes an unambiguous name when one copy of the same address was retired", async () => {
    const { jan, email, reader, access } = people();
    const earlier = await add(
      access,
      [person(jan)],
      [byWriter("Earlier note")]
    );
    const address = await add(
      access,
      [person(jan, email, earlier.entities.p)],
      [byWriter("Old directory")],
      { reader }
    );
    await retire(address.memories[0] ?? "", reader);
    await add(access, [person(jan, email)], [byWriter("Directory")]);
    const loose = await add(access, [person(jan)], [byWriter("Leads sales")]);
    await expect(foundBy(jan, reader)).resolves.toHaveLength(1);
    await erasePerson(email);
    await expect(
      readableIds(shared(), { reader, memories: loose.memories })
    ).resolves.toStrictEqual([]);
  });

  it.each(["private", "retired"])(
    "protects a namesake whose identifier is %s during erasure",
    async (visibility) => {
      const { jan, email, reader, access } = people();
      const other = await add(
        access,
        [person(jan)],
        [byWriter("Another person")]
      );
      const address = await add(
        visibility === "private" ? audience(unique("private")) : access,
        [
          {
            ...person(jan, `${unique("other")}@example.test`),
            id: other.entities.p,
          },
        ],
        [byWriter("Directory")],
        { reader }
      );
      if (visibility === "retired") {
        await retire(address.memories[0] ?? "", reader);
      }
      await add(access, [person(jan, email)], [byWriter("Erase this person")]);
      await erasePerson(email);
      await expect(
        statementsOf(other.entities.p, reader)
      ).resolves.toStrictEqual(
        visibility === "private"
          ? ["Another person"]
          : ["Another person", "Directory"]
      );
    }
  );

  it("closes a name joined across two groups despite a namesake in a third", async () => {
    const { jan, email, reader, access } = people();
    const sales = unique("sales");
    const research = unique("research");
    const both = readerOf("member", ...reader.groups, sales);
    const known = await add(
      access,
      [person(jan, email)],
      [byWriter("Directory")]
    );
    const loose = await add(
      audience(sales),
      [person(jan)],
      [byWriter("Leads sales")]
    );
    const other = await add(
      audience(research),
      [person(jan, `${unique("other")}@example.test`)],
      [byWriter("Leads research")]
    );
    await expect(cardsOf(jan, both)).resolves.toStrictEqual([
      { id: known.entities.p, holds: ["Directory", "Leads sales"] },
    ]);
    await erasePerson(email);
    await expect(foundBy(jan, both)).resolves.toStrictEqual([]);
    await expect(
      readableIds(shared(), {
        reader: readerOf("sales", sales),
        memories: loose.memories,
      })
    ).resolves.toStrictEqual([]);
    await expect(
      foundBy(jan, readerOf("research", research))
    ).resolves.toStrictEqual([other.entities.p]);
  });

  it("follows a second identifier into a group that supplies the only name", async () => {
    const { jan, email, reader, access, anna } = people();
    const alias = `${unique("alias")}@example.test`;
    const sales = unique("sales");
    const office = unique("office");
    const all = readerOf("member", ...reader.groups, sales, office);
    await add(access, [mailed(jan, email, alias)], [byWriter("Directory")]);
    await add(
      audience(sales),
      [person(anna, alias)],
      [byWriter("Another name")]
    );
    await add(audience(office), [person(anna)], [byWriter("Leads sales")]);
    const [card] = await cardsOf(anna, all);
    expect(card?.holds).toStrictEqual([
      "Another name",
      "Directory",
      "Leads sales",
    ]);
    await erasePerson(email);
    await expect(foundBy(anna, all)).resolves.toStrictEqual([]);
  });

  it("erases a team's unambiguous mention despite a namesake elsewhere", async () => {
    const { jan, email, reader, access } = people();
    const group = unique("elsewhere");
    await add(access, [person(jan, email)], [byWriter(jan)]);
    await add(access, [person(jan)], [byWriter("Works here")]);
    const other = await add(
      audience(group),
      [person(jan, `${unique("other")}@example.test`)],
      [byWriter("Works elsewhere")]
    );
    await erasePerson(email);
    await expect(foundBy(jan, reader)).resolves.toStrictEqual([]);
    await expect(foundBy(jan, readerOf("other", group))).resolves.toStrictEqual(
      [other.entities.p]
    );
  });

  it("replays the recorded erasure without following a previously withdrawn bridge", async () => {
    const { jan, anna, email, reader, access } = people();
    const other = `${unique("anna")}@example.test`;
    await add(access, [person(jan, email)], [byWriter(jan)]);
    const innocent = await add(access, [person(anna, other)], [byWriter(anna)]);
    const link = await add(
      access,
      [mailed(jan, email, other)],
      [byWriter("Mistaken bridge")]
    );
    const before = await copyOf(shared());
    await retire(link.memories[0] ?? "", reader);
    await erasePerson(email);
    await expect(foundBy(anna, reader)).resolves.toStrictEqual([
      innocent.entities.p,
    ]);
    const after = await copyOf(shared());
    await restore(shared(), before);
    try {
      await expect(foundBy(jan, reader)).resolves.toStrictEqual([]);
      await expect(foundBy(anna, reader)).resolves.toStrictEqual([
        innocent.entities.p,
      ]);
    } finally {
      await restore(shared(), after);
    }
  });

  it("returns both competing counterpart facts held only by aliases", async () => {
    const { jan, email, reader, access } = people();
    const known = await add(access, [person(jan, email)], [byWriter(jan)]);
    for (const role of ["Buyer", "Seller"]) {
      // oxlint-disable-next-line no-await-in-loop -- distinct lineages, ordered by write
      await add(
        access,
        [person(jan, email)],
        [
          byWriter(role, {
            attribute: "role",
            value: role,
            basis: { kind: "writer", writer: role },
          }),
        ]
      );
    }
    const result = await shared().counterparts({
      reader,
      at: new Date("2100-01-01"),
      subjects: [[known.entities.p ?? "", known.memories[0] ?? ""]],
    });
    expect(
      result.rivals.map((item) => item.value ?? "").toSorted()
    ).toStrictEqual(["Buyer", "Seller"]);
  });

  it("compares the managers reported on aliases by the manager's card", async () => {
    const { jan, anna, email, access, reader } = people();
    const known = await add(access, [person(jan, email)], [byWriter(jan)]);
    const entity = known.entities.p ?? "";
    const report = async (manager: string, statement: string) => {
      const doc = await addSource(shared(), statement, access);
      const added = await add(
        access,
        [person(jan, email), { ...person(manager), key: "manager" }],
        [
          fromSource(doc, statement, {
            attribute: "manager",
            object: "manager",
          }),
        ]
      );
      return {
        doc,
        id: added.memories[0] ?? "",
        manager: added.entities.manager,
      };
    };
    const first = await report(anna, "Reports to Anna");
    const second = await report(anna, "Managed by Anna");
    const confirm = async () =>
      await shared().confirmMemory({
        memory: first.id,
        reader: { person: "confirmer", groups: reader.groups },
      });
    const { facts } = await shared().listContested({ entity, reader });
    expect({ facts, result: await confirm() }).toStrictEqual({
      facts: [],
      result: "nothing",
    });
    const question = unique("Supervisor").replaceAll("-", "");
    const third = await report(unique("Beth Jones"), question);
    const change = await shared().readVersionChange({ ...first.doc, reader });
    expect(change?.memories[0]?.rivals.map(({ id }) => id)).toStrictEqual([
      third.id,
    ]);
    const found = await shared().find({
      reader,
      question,
      budget: { tokens: 20_000 },
    });
    expect(found.memories.rivals.map(({ object }) => object)).toStrictEqual([
      first.manager,
      first.manager,
    ]);
    await expect(confirm()).resolves.toBe("done");
    // Losing an agreeing source cannot withdraw a confirmation over Beth.
    await erase(second.doc);
    const current = await shared().readMemories({
      reader,
      entity,
      attribute: "manager",
    });
    expect(
      current.memories.find(({ id }) => id === first.id)?.confirmed?.by
    ).toBe("confirmer");
  });

  it("holds only rival managers beyond the page when reading an incoming relation by alias", async () => {
    const { jan, anna, email, access, reader } = people();
    const known = await add(access, [person(jan, email)], [byWriter(jan)]);
    await add(access, [person(anna)], [byWriter(anna)]);
    const alias = await add(
      access,
      [person(anna, `${unique("anna")}@example.test`)],
      [byWriter(`${anna} joined`)]
    );
    const entity = alias.entities.p ?? "";
    const report = async (manager: NewEntity, writer: string) => {
      const { memories } = await add(
        access,
        [
          person(jan, undefined, known.entities.p),
          { ...manager, key: "manager" },
        ],
        [
          byWriter(`${writer} reports a manager`, {
            basis: { kind: "writer", writer },
            attribute: "manager",
            object: "manager",
          }),
        ]
      );
      return memories[0] ?? "";
    };
    const manager = person(anna, undefined, entity);
    const agreement = await report(manager, "first");
    const rival = await report(person(unique("Beth Jones")), "second");
    const next = await report(manager, "third");
    const latest = await report(manager, "fourth");
    const card = await shared().readCard({ reader, entity, limit: 1 });
    expect(card?.relations[0]?.memory).toMatchObject({
      id: latest,
      contested: true,
    });
    expect(card?.restsOnWords).toStrictEqual(
      expect.arrayContaining([latest, next, rival])
    );
    expect(card?.restsOnWords).not.toContain(agreement);
  });

  it("keeps a visible manager in the writer list while a later manager is being erased", async () => {
    const { jan, anna, email, reader, access } = people();
    const writer = unique("app");
    const report = async (manager: NewEntity, id?: string) =>
      await add(
        access,
        [person(jan, undefined, id), { ...manager, key: "manager" }],
        [
          byWriter("Manager", {
            basis: { kind: "writer", writer },
            attribute: "manager",
            object: "manager",
          }),
        ],
        { reader }
      );
    const first = await report(person(anna));
    // The erasure deletes its first batch synchronously. The manager
    // change must still be physically present when the writer lists it.
    const manager = person(unique("Chris Jones"), email);
    for (let offset = 0; offset < eraseMemoriesPerBatch; offset += 100) {
      // oxlint-disable-next-line no-await-in-loop -- fill the first deletion batch in order
      await add(
        access,
        [manager],
        Array.from({ length: 100 }, (_, i) => byWriter(`Report ${offset + i}`))
      );
    }
    const later = await report(manager, first.entities.p);
    const list = async () => {
      const { memories } = await shared().listWritten({ reader, writer });
      return memories.map(({ id }) => id);
    };
    await expect(list()).resolves.toStrictEqual(later.memories);
    await erasePerson(email);
    await expect(list()).resolves.toStrictEqual(first.memories);
    await tick();
    await expect(list()).resolves.toStrictEqual(first.memories);
  });

  it("judges dated roles across aliases only for readers of the later role", async () => {
    const { jan, reader, access } = people();
    const group = unique("restricted");
    const both = readerOf("member", ...reader.groups, group);
    const earlier = await add(
      access,
      [person(jan)],
      [byWriter("Current", { attribute: "role", value: "Lead" })]
    );
    const entity = earlier.entities.p ?? "";
    const start = new Date("2100-01-01");
    const end = new Date("2101-01-01");
    const latest = await add(
      audience(group),
      [person(jan)],
      [
        byWriter("Temporary", {
          attribute: "role",
          value: "Director",
          validFrom: start,
          validUntil: end,
        }),
      ]
    );
    const roles = async (who: Reader, asOf: Date, history = false) => {
      const { memories } = await shared().readMemories({
        reader: who,
        entity,
        attribute: "role",
        asOf,
        history,
        limit: 2,
      });
      return memories.map(({ id }) => id);
    };
    await expect(
      roles(both, new Date(start.getTime() - 1))
    ).resolves.toStrictEqual(earlier.memories);
    await expect(roles(both, start)).resolves.toStrictEqual(latest.memories);
    await expect(roles(reader, start)).resolves.toStrictEqual(earlier.memories);
    await expect(roles(both, end)).resolves.toStrictEqual([]);
    await expect(roles(both, end, true)).resolves.toStrictEqual([
      ...latest.memories,
      ...earlier.memories,
    ]);
  });

  it("retires a restated relation on both pairs of physical anchors", async () => {
    const { jan, anna, email, reader, access } = people();
    const relation = async () =>
      await add(
        access,
        [person(jan, email), { ...person(anna), key: "manager" }],
        [byWriter("Reports to", { object: "manager" })]
      );
    const first = await relation();
    const second = await relation();
    await shared().retireWritten({
      memory: second.memories[0] ?? "",
      writer: "writer",
      change: crypto.randomUUID(),
    });
    await expect(
      readableIds(shared(), {
        reader,
        memories: [...first.memories, ...second.memories],
      })
    ).resolves.toStrictEqual([]);
  });

  it("names the canonical target of an explicit relation on an alias", async () => {
    const { jan, anna, email, reader, access } = people();
    const known = await add(access, [person(jan, email)], [byWriter(jan)]);
    const other = `${unique("alias")}@example.test`;
    const alias = await add(access, [person(anna, other)], [byWriter(anna)]);
    const subject = await add(
      access,
      [customerOf(unique("Acme Trading"))],
      [byWriter("Customer")]
    );
    const another = unique("New Customer");
    const alternate = await add(
      access,
      [customerOf(another)],
      [byWriter("Alternate")]
    );
    await add(
      access,
      [
        { key: "p", kind: "customer", id: alternate.entities.p },
        { key: "target", kind: "person", id: alias.entities.p },
      ],
      [byWriter("Contact", { object: "target" })],
      { reader }
    );
    await add(
      access,
      [{ ...customerOf(another), id: subject.entities.p }],
      [byWriter("Same customer")],
      { reader }
    );
    await add(access, [mailed(jan, email, other)], [byWriter("Same person")]);
    const card = await shared().readCard({
      reader,
      entity: subject.entities.p ?? "",
    });
    expect(card?.relations.map(({ other: target }) => target)).toMatchObject([
      { id: known.entities.p, name: jan },
    ]);
  });

  it.each([false, true])(
    "keeps a source relation and two more namesakes distinct (identified end %s)",
    async (identified) => {
      const { jan, email, reader, access } = people();
      const doc = await addSource(
        shared(),
        "They met. Leads sales. Leads finance.",
        access
      );
      await add(
        access,
        [
          person(jan),
          { ...person(jan, identified ? email : undefined), key: "other" },
        ],
        [fromSource(doc, "They met.", { object: "other" })]
      );
      await add(access, [person(jan)], [fromSource(doc, "Leads sales.")]);
      await add(access, [person(jan)], [fromSource(doc, "Leads finance.")]);
      await expect(foundBy(jan, reader)).resolves.toHaveLength(4);
    }
  );

  it("keeps two more namesakes separate from each other and both relation ends", async () => {
    const { jan, reader, access } = people();
    await add(
      access,
      [person(jan), { ...person(jan), key: "other" }],
      [byWriter("Reports to", { object: "other" })]
    );
    await add(access, [person(jan)], [byWriter("Unattributed")]);
    await add(access, [person(jan)], [byWriter("Another mention")]);
    await expect(foundBy(jan, reader)).resolves.toHaveLength(4);
  });

  it("preserves conflicting indirect matches when another name has one match", async () => {
    const { jan, anna, email, reader, access } = people();
    const ambiguous = unique("Shared Alias");
    const alone = unique("Other Alias");
    await add(access, [person(jan, email)], [byWriter(jan)]);
    await add(
      access,
      [person(anna, `${unique("anna")}@example.test`)],
      [byWriter(anna)]
    );
    await add(
      access,
      [{ ...person(jan), names: [jan, ambiguous, alone] }],
      [byWriter("Jan's aliases")]
    );
    await add(
      access,
      [{ ...person(anna), names: [anna, ambiguous] }],
      [byWriter("Anna's aliases")]
    );
    await add(
      access,
      [{ ...person(alone), names: [ambiguous, alone] }],
      [byWriter("Uncertain")]
    );
    await expect(foundBy(ambiguous, reader)).resolves.toHaveLength(3);
  });

  it("keeps a name-only card's id when an unrelated relation comes and goes", async () => {
    const { jan, anna, reader, access } = people();
    const known = await add(access, [person(jan)], [byWriter(jan)]);
    const relation = await add(
      access,
      [person(jan), { ...person(anna), key: "other" }],
      [byWriter("Reports to", { object: "other" })]
    );
    expect(relation.entities.p).toBe(known.entities.p);
    await expect(foundBy(jan, reader)).resolves.toStrictEqual([
      known.entities.p,
    ]);
    await retire(relation.memories[0] ?? "", reader);
    await expect(foundBy(jan, reader)).resolves.toStrictEqual([
      known.entities.p,
    ]);
  });

  it.each([true, false])(
    "withholds standing on a narrowed source even for a remaining reader (same address anchor %s)",
    async (same) => {
      const { jan, email } = people();
      const first = unique("team");
      const second = unique("team");
      const reader = readerOf("member", first, second);
      const access: Access = { kind: "readers", groups: [first, second] };
      const doc = await addSource(shared(), jan, access);
      const known = await add(
        access,
        [person(jan, email)],
        [fromSource(doc, jan)]
      );
      const extra = await addSource(shared(), jan, access);
      const mention = await add(
        access,
        [same ? person(jan, email) : person(jan)],
        [fromSource(extra, jan)]
      );
      const pin = {
        reader,
        about: known.entities.p ?? "",
        memories: mention.memories,
      };
      await expect(readableIds(shared(), pin)).resolves.toStrictEqual(
        mention.memories
      );
      await shared().addSource({
        source: extra.source,
        change: crypto.randomUUID(),
        access: audience(second),
        text: jan,
      });
      await expect(
        readableIds(shared(), { reader, memories: mention.memories })
      ).resolves.toStrictEqual(mention.memories);
      await expect(readableIds(shared(), pin)).resolves.toStrictEqual([]);
    }
  );

  it("uses a bridge only for readers of its source, until the source is removed", async () => {
    const team = unique("team");
    const other = unique("other");
    const access = audience(team);
    const reader = readerOf(unique("reader"), team);
    const insider = readerOf(unique("insider"), team, other);
    const { jan, anna, email } = people();
    const known = await add(access, [person(jan, email)], [byWriter(jan)]);
    const fact = await add(access, [person(anna)], [byWriter(anna)]);
    const line = `${anna} ${email}`;
    const doc = await addSource(shared(), line, audience(other));
    await add(audience(other), [person(anna, email)], [fromSource(doc, line)]);
    expect([
      await foundBy(anna, insider),
      await foundBy(anna, reader),
    ]).toStrictEqual([[known.entities.p], [fact.entities.p]]);
    await expect(statementsOf(known.entities.p, reader)).resolves.toStrictEqual(
      [jan]
    );
    await expect(statementsOf(known.entities.p, insider)).resolves.toContain(
      anna
    );
    await shared().removeSources({ sources: [doc.source] });
    await expect(foundBy(anna, insider)).resolves.toStrictEqual([
      fact.entities.p,
    ]);
    await expect(
      statementsOf(known.entities.p, insider)
    ).resolves.toStrictEqual([jan]);
  });

  it.each([false, true])(
    "leaves a shared name ambiguous when a relation distinguishes namesakes (identified end %s)",
    async (identified) => {
      const { jan, email, access, reader } = people();
      const known = await add(
        access,
        [person(jan, email)],
        [byWriter("Has an address")]
      );
      await add(
        access,
        [
          person(jan, undefined, identified ? known.entities.p : undefined),
          { ...person(jan), key: "other" },
        ],
        [byWriter("Reports to a namesake", { object: "other" })],
        { reader }
      );
      await add(access, [person(jan)], [byWriter("A further mention")]);
      const cards = await cardsOf(jan, reader);
      expect(cards).toHaveLength(identified ? 3 : 4);
      expect(
        cards.some(
          ({ holds }) =>
            holds.length === 1 && holds.includes("A further mention")
        )
      ).toBeTruthy();
    }
  );

  it("keeps explicitly related people apart when a document gives them the same address", async () => {
    const { jan, anna, email, access, reader } = people();
    const other = `${unique("other")}@example.test`;
    const first = await add(access, [person(jan, email)], [byWriter(jan)]);
    const second = await add(access, [person(anna, other)], [byWriter(anna)]);
    await add(
      access,
      [
        { key: "a", id: first.entities.p ?? "", kind: "person" },
        { key: "b", id: second.entities.p ?? "", kind: "person" },
      ],
      [byWriter("Reports to", { about: "a", object: "b" })],
      { reader }
    );
    const line = `${jan} ${email} ${other}`;
    const doc = await addSource(shared(), line, access);
    await add(access, [mailed(jan, email, other)], [fromSource(doc, line)]);
    const card = await shared().readCard({
      reader,
      entity: first.entities.p ?? "",
    });
    expect(
      card?.relations.map(({ other: related }) => related.id)
    ).toStrictEqual([second.entities.p]);
  });

  it("invalidates the pinned placement as soon as its link is withdrawn", async () => {
    const at = await setUp();
    const pinned = {
      reader: at.reader,
      memories: [{ memory: at.procurement, about: at.entity, object: null }],
      withEpoch: true as const,
    };
    const [before] = await shared().readableMemories(pinned);
    expect(before?.epoch).toBe(await shared().accessEpoch(at.reader));
    await erase(at.mistaken);
    await expect(shared().accessEpoch(at.reader)).resolves.not.toBe(
      before?.epoch
    );
    await expect(shared().readableMemories(pinned)).resolves.toStrictEqual([]);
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

  it.each(["before", "after"] as const)(
    "keeps a link another document still gives the evidence for, given %s the memory it links",
    async (independent) => {
      const at = await setUp({ independent });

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
    }
  );

  it("keeps no one joined by evidence its writer took back, or whose source was taken out of use", async () => {
    const at = await setUp();
    // Each gives Anna Jan's address again, after the writer named her:
    // one its writer retires, one whose source is then removed.
    const { memories } = await add(
      at.access,
      [person(at.anna, at.email)],
      [byWriter(`${at.anna} uses ${at.email}`)]
    );
    await shared().retireMemory({
      memory: memories[0] ?? "",
      reader: at.reader,
      writer: "writer",
      change: crypto.randomUUID(),
    });
    const removed = await addSource(
      shared(),
      `${at.anna} is at ${at.email}`,
      at.access
    );
    await add(
      at.access,
      [person(at.anna, at.email)],
      [fromSource(removed, `${at.anna} is at ${at.email}`)]
    );
    await shared().removeSources({ sources: [removed.source] });

    await erase(at.mistaken);
    const [own] = await foundBy(at.anna, at.reader);

    expect({
      found: await foundBy(at.anna, at.reader),
      anna: await statementsOf(own, at.reader),
    }).toStrictEqual({
      found: [own],
      anna: [`${at.anna} leads procurement`],
    });
    expect(own).not.toBe(at.entity);
  });

  it("keeps a join a document gives that more readers may read now, or fewer that still hold hers", async () => {
    const at = await setUp({ independent: "after" });
    const readersOf = async (access: Access) =>
      await shared().addSource({
        source: at.confirming?.source ?? "",
        change: crypto.randomUUID(),
        text: `${at.anna} is at ${at.email}`,
        access,
      });
    await readersOf({ kind: "readers", groups: [at.group, unique("others")] });

    await erase(at.mistaken);
    const widened = await foundBy(at.anna, at.reader);
    await readersOf(at.access);
    const retained = await foundBy(at.anna, at.reader);
    await readersOf(audience(unique("others")));
    const lost = await foundBy(at.anna, at.reader);

    expect({
      widened,
      retained,
      lost: lost.length === 1 && lost[0] !== at.entity,
    }).toStrictEqual({
      widened: [at.entity],
      retained: [at.entity],
      lost: true,
    });
  });

  it("relates a card of Anna's to Jan's, so parting her keeps one card of his", async () => {
    const at = await setUp();
    // Both names link to Jan's card: a relation never relates an entity
    // to itself on evidence, so the side whose name only the mistake
    // gave, hers, is a card of its own.
    const related = await add(
      at.access,
      [
        { ...person(at.anna), key: "a" },
        { ...person(at.jan), key: "b" },
      ],
      [
        {
          ...byWriter(`${at.anna} reports to ${at.jan}`),
          about: "a",
          object: "b",
        },
      ]
    );

    await erase(at.mistaken);
    const found = await foundBy(at.anna, at.reader);
    const [own] = found;
    const card = await shared().readCard({
      entity: own ?? "",
      reader: at.reader,
    });
    const jans = await foundBy(at.jan, at.reader);
    const later = await add(
      at.access,
      [person(at.jan)],
      [byWriter(`${at.jan} oversees the orders`)]
    );

    expect({
      added: [related.entities.a === at.entity, related.entities.b],
      found,
      related: card?.relations.map(({ other }) => other.id),
      jan: await statementsOf(at.entity, at.reader),
      anna: await statementsOf(own, at.reader),
      jans,
      later: later.entities.p,
    }).toStrictEqual({
      added: [false, at.entity],
      found: [expect.not.stringMatching(at.entity)],
      related: [at.entity],
      jan: [
        `${at.anna} reports to ${at.jan}`,
        `${at.jan} is at ${at.email}`,
        `${at.jan} oversees the orders`,
      ],
      anna: [`${at.anna} leads procurement`, `${at.anna} reports to ${at.jan}`],
      // One card of his, which his name still links to.
      jans: [at.entity],
      later: at.entity,
    });
  });

  it("parts a name two people's addresses give to neither of them", async () => {
    const group = unique("team");
    const access = audience(group);
    const reader = readerOf(unique("reader"), group);
    const jan = unique("Jan de Vries");
    const anna = unique("Anna Smit");
    const janAt = `${unique("jan")}@example.test`;
    const first = `${unique("first")}@example.test`;
    const second = `${unique("second")}@example.test`;
    await add(
      access,
      [person(jan, janAt)],
      [byWriter(`${jan} is at ${janAt}`)]
    );
    // A document wrongly gives Jan both Annas' addresses.
    const bridge = await addSource(
      shared(),
      `${jan}: ${first}, ${second}`,
      access
    );
    await add(
      access,
      [
        {
          ...person(jan, janAt),
          identifiers: [janAt, first, second].map((value) => ({
            type: "email" as const,
            value,
          })),
        },
      ],
      [fromSource(bridge, `${jan}: ${first}, ${second}`)]
    );
    // Two Annas, each by her own address, then one by the name alone.
    await add(
      access,
      [person(anna, first)],
      [byWriter(`${anna} uses ${first}`)]
    );
    await add(
      access,
      [person(anna, second)],
      [byWriter(`${anna} uses ${second}`)]
    );
    await add(access, [person(anna)], [byWriter(`${anna} joined in May`)]);
    await add(access, [person(anna)], [byWriter(`${anna} likes tea`)]);

    await erase(bridge);
    const found = await foundBy(anna, reader);
    const parted = await Promise.all(
      found.map(async (entity) => await statementsOf(entity, reader))
    );

    // Two Annas hold the name: whom each one named alone is, none can
    // tell, so neither is either Anna's, nor the other's.
    expect(new Set(parted.map((each) => each.join("; ")))).toStrictEqual(
      new Set([
        `${anna} joined in May`,
        `${anna} likes tea`,
        `${anna} uses ${first}`,
        `${anna} uses ${second}`,
      ])
    );
  });

  it.each([true, false])(
    "keeps a single correction naming Jan independent of Anna's original mention (with email %s)",
    async (identified) => {
      const at = await setUp();
      const statement = `${at.jan} leads sales`;
      await add(
        at.access,
        [person("Jan", identified ? at.email : undefined, at.entity)],
        [byWriter(statement, { replaces: [at.procurement] })],
        { reader: at.reader }
      );
      await erase(at.mistaken);
      const [anna] = await foundBy(at.anna, at.reader);
      await expect(statementsOf(anna, at.reader)).resolves.toStrictEqual([
        `${at.anna} leads procurement`,
      ]);
      await expect(statementsOf(at.entity, at.reader)).resolves.toStrictEqual(
        [`${at.jan} is at ${at.email}`, statement].toSorted()
      );
    }
  );

  it("refuses a sales replacement when a company namesake puts the mention on another card for the writer", async () => {
    const { jan, email, reader, access } = people();
    const company = unique("company");
    const writer = readerOf("writer", company, ...reader.groups);
    const known = await add(
      access,
      [person(jan, email)],
      [byWriter("Directory")]
    );
    const entity = known.entities.p ?? "";
    const mention = await add(access, [person(jan)], [byWriter("Leads sales")]);
    await add(
      audience(company),
      [person(jan, `${unique("other")}@example.test`)],
      [byWriter("Leads research")]
    );
    expect(mention.entities.p).toBe(entity);
    const [separate] = await shared().readableMemories({
      reader: writer,
      memories: mention.memories,
    });
    expect(separate?.about).not.toBe(entity);
    await expect(
      add(
        access,
        [person(jan, undefined, entity)],
        [byWriter("Leads procurement", { replaces: mention.memories })],
        { reader: writer }
      )
    ).rejects.toThrow("replaces a memory it may not name");
    const current = await shared().readMemories({
      reader: writer,
      entity: separate?.about ?? "",
    });
    expect(current.memories.map(({ id }) => id)).toStrictEqual(
      mention.memories
    );
  });

  it("keeps a sales correction on its specified card when the writer also sees a company namesake", async () => {
    const { jan, email, reader, access } = people();
    const company = unique("company");
    const writer = readerOf("writer", ...reader.groups, company);
    const known = await add(
      access,
      [person(jan, email)],
      [byWriter("Directory")]
    );
    const alias = await add(
      access,
      [person(jan, email)],
      [byWriter("Leads sales")]
    );
    const other = await add(
      audience(company),
      [person(jan, `${unique("other")}@example.test`)],
      [byWriter("Leads research")]
    );
    const entity = known.entities.p ?? "";
    const correction = await add(
      access,
      [person(jan, undefined, entity)],
      [byWriter("Leads procurement", { replaces: alias.memories })],
      { reader: writer }
    );
    const current = await shared().readMemories({ reader: writer, entity });
    expect(current.memories.map(({ id }) => id)).toStrictEqual([
      ...correction.memories,
      ...known.memories,
    ]);
    await expect(foundBy(jan, writer)).resolves.toStrictEqual([
      entity,
      other.entities.p,
    ]);
  });

  it.each(["new email", "new spelling", "ambiguous name"])(
    "keeps a correction on the specified card when the evidence is %s",
    async (change) => {
      const { jan, email, access, reader } = people();
      const known = await add(access, [person(jan, email)], [byWriter(jan)]);
      const entity = known.entities.p ?? "";
      // With a namesake, the address still identifies the original alias.
      const alias = await add(
        access,
        [person(jan, change === "ambiguous name" ? email : undefined)],
        [byWriter(`${jan} leads sales`)]
      );
      const expected = [entity];
      if (change === "ambiguous name") {
        const other = await add(
          access,
          [person(jan, `${unique("other")}@example.test`)],
          [byWriter(`${jan} leads research`)]
        );
        expected.push(other.entities.p ?? "");
      }
      const name = change === "new spelling" ? unique("J. de Vries") : jan;
      const address =
        change === "new email" ? `${unique("new")}@example.test` : undefined;
      const correction = await add(
        access,
        [person(name, address, entity)],
        [byWriter(`${name} leads procurement`, { replaces: alias.memories })],
        { reader }
      );
      const current = await shared().readMemories({ reader, entity });
      expect(correction.entities.p).toBe(entity);
      expect(current.memories.map(({ id }) => id)).toStrictEqual([
        ...correction.memories,
        ...known.memories,
      ]);
      await expect(foundBy(name, reader)).resolves.toStrictEqual(expected);
    }
  );

  it("separates the subjects of a replacement when its bridge disappears", async () => {
    const at = await setUp();
    // Anna still has two linked mentions after the bridge to Jan goes.
    const alias = await add(
      at.access,
      [person(at.anna)],
      [byWriter("Handles tenders")]
    );
    const sales = await add(
      at.access,
      [person(at.jan, undefined, at.entity)],
      [byWriter(`${at.jan} leads sales`)]
    );
    // The writer says, of Jan's card by its id, that one memory replaces
    // both: Anna's (linked by her name) and Jan's own.
    const replacement = await add(
      at.access,
      [person(at.jan, undefined, at.entity)],
      [
        byWriter(`${at.jan} leads sales and procurement`, {
          replaces: [at.procurement, sales.memories[0] ?? ""],
        }),
      ],
      { reader: at.reader }
    );

    await erase(at.mistaken);

    const [anna] = await foundBy(at.anna, at.reader);
    const current = async () => {
      const { memories } = await shared().readMemories({
        reader: at.reader,
        entity: anna ?? "",
      });
      return memories.map(({ id }) => id).toSorted();
    };
    await expect(current()).resolves.toStrictEqual(alias.memories);
    await shared().retireMemory({
      reader: at.reader,
      memory: replacement.memories[0] ?? "",
      writer: "writer",
      change: crypto.randomUUID(),
      undo: true,
    });
    await expect(current()).resolves.toStrictEqual(
      [...alias.memories, at.procurement].toSorted()
    );
    expect({
      jan: await statementsOf(at.entity, at.reader),
      found: await foundBy(at.anna, at.reader),
    }).toStrictEqual({
      jan: [
        `${at.jan} is at ${at.email}`,
        `${at.jan} leads sales`,
        `${at.jan} leads sales and procurement`,
      ].toSorted(),
      found: [expect.not.stringMatching(at.entity)],
    });
  });

  it("confirms Jan's fact over Anna's no more once they part", async () => {
    const at = await setUp();
    const roleOf = async (
      name: string,
      role: string,
      writer: string,
      id?: string
    ) =>
      await add(
        at.access,
        [person(name, undefined, id)],
        [
          {
            ...byWriter(`${name} is our ${role}`, {
              attribute: "role",
              value: role,
            }),
            basis: { kind: "writer", writer },
          },
        ]
      );
    const janRole = await roleOf(at.jan, "buyer", "app:hr", at.entity);
    const annaRole = await roleOf(at.anna, "planner", "app:crm");
    await shared().confirmMemory({
      memory: janRole.memories[0] ?? "",
      reader: { person: unique("confirmer"), groups: [at.group] },
    });

    await erase(at.mistaken);
    const [own] = await foundBy(at.anna, at.reader);
    const jan = await shared().readMemories({
      entity: at.entity,
      reader: at.reader,
    });
    const anna = await shared().readMemories({
      entity: own ?? "",
      reader: at.reader,
    });
    const card = await shared().readCard({
      entity: at.entity,
      reader: at.reader,
    });

    /** The role `read` holds: whether it is contested, and confirmed. */
    const role = ({ memories: read }: typeof jan) =>
      read
        .filter(({ attribute }) => attribute === "role")
        .map(({ statement, contested, confirmed }) => ({
          statement,
          contested,
          confirmed: confirmed !== null,
        }));

    expect({
      jan: role(jan),
      cites: card?.restsOnWords.includes(annaRole.memories[0] ?? ""),
      anna: role(anna),
    }).toStrictEqual({
      // Made over what then said otherwise of one card, it goes whole, as
      // an erasure's does: what is left of it would show to readers it was
      // hidden from.
      jan: [
        {
          statement: `${at.jan} is our buyer`,
          contested: false,
          confirmed: false,
        },
      ],
      cites: false,
      anna: [
        {
          statement: `${at.anna} is our planner`,
          contested: false,
          confirmed: false,
        },
      ],
    });
  });

  it("keeps a person's erasure taking what her other addresses joined", async () => {
    const group = unique("team");
    const access = audience(group);
    const reader = readerOf(unique("reader"), group);
    const anna = unique("Anna Smit");
    const email = `${unique("anna")}@example.test`;
    const first = await addSource(shared(), `${anna} is at ${email}`, access);
    await add(
      access,
      [person(anna, email)],
      [fromSource(first, `${anna} is at ${email}`)]
    );
    await add(access, [person(anna)], [byWriter(`${anna} leads procurement`)]);
    await add(
      access,
      [person(anna, email)],
      [byWriter(`${anna} can be reached at ${email}`)]
    );

    await erase(first);
    await shared().erasePersonShared({
      person: unique("person"),
      identifiers: [{ type: "email", value: email }],
      reason: "person_erased",
    });
    await tick();

    await expect(foundBy(anna, reader)).resolves.toStrictEqual([]);
  });

  it("refuses any other move of a memory off its entity", async () => {
    const at = await setUp({ explicit: true });
    const refusals = await runInDurableObject(shared(), (_instance, state) => {
      const { sql } = state.storage;
      const tried: Record<string, string> = {};
      const made = (kind: string): number =>
        sql
          .exec<{ row: number }>(
            "INSERT INTO entities (id, kind) VALUES (?, ?) RETURNING row",
            crypto.randomUUID(),
            kind
          )
          .one().row;
      const attempt = (
        name: string,
        statement: string,
        ...bindings: SqlStorageValue[]
      ) => {
        try {
          sql.exec(statement, ...bindings);
          tried[name] = "moved";
        } catch (error) {
          tried[name] = error instanceof Error ? error.message : "";
        }
      };
      try {
        state.storage.transactionSync(() => {
          const [other, project] = [made("person"), made("project")];
          attempt(
            "linkedById",
            "UPDATE memories SET entity = ? WHERE id = ?",
            other,
            at.procurement
          );
          attempt(
            "toAnotherKind",
            "UPDATE memories SET entity = ? WHERE id = ?",
            project,
            at.mistake
          );
          attempt(
            "itsText",
            "UPDATE memories SET statement = 'something else' WHERE id = ?",
            at.mistake
          );
          attempt(
            "itsWriterSubject",
            "UPDATE memories SET writer_subject = 'someone else' WHERE id = ?",
            at.mistake
          );
          attempt(
            "aRetirementChangeAlone",
            "UPDATE memories SET retired_change = 'another' WHERE id = ?",
            at.mistake
          );
          attempt(
            "aNameAlone",
            "UPDATE entity_names SET entity = ? WHERE memory = (SELECT row FROM memories WHERE id = ?)",
            other,
            at.mistake
          );
          throw new Error("rolled back");
        });
      } catch {
        // Nothing of it is kept.
      }
      return tried;
    });

    const memory = "memories are added, never written over";
    const name = "a name moves only with the memory that gave it";
    expect({
      linkedById: refusals.linkedById?.includes(memory),
      toAnotherKind: refusals.toAnotherKind?.includes(memory),
      itsText: refusals.itsText?.includes(memory),
      itsWriterSubject: refusals.itsWriterSubject?.includes(memory),
      aRetirementChangeAlone: refusals.aRetirementChangeAlone?.includes(memory),
      aNameAlone: refusals.aNameAlone?.includes(name),
    }).toStrictEqual({
      linkedById: true,
      toAnotherKind: true,
      itsText: true,
      itsWriterSubject: true,
      aRetirementChangeAlone: true,
      aNameAlone: true,
    });
  });

  it("keeps Anna on her surviving assertion when Jan's document is erased instead", async () => {
    const at = await setUp();
    await erase(at.janDoc);
    // The address alone cannot keep Jan's erased anchor alive.
    await expect(statementsOf(at.entity, at.reader)).resolves.toStrictEqual([]);
    await expect(foundBy(at.jan, at.reader)).resolves.toStrictEqual([]);
    await expect(cardsOf(at.anna, at.reader)).resolves.toMatchObject([
      {
        holds: [
          `${at.anna} is at ${at.email}`,
          `${at.anna} leads procurement`,
        ].toSorted(),
      },
    ]);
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

  it("costs each person it parts off alike, however many it parts", async () => {
    // Each of them is weighed once, by its own evidence: never against
    // every card the walk made before it (a seek each, so rows read per
    // person would grow with how many there are).
    const few = await aliasesRowsRead(10);
    const many = await aliasesRowsRead(80);
    expect(many / 80).toBeLessThan((few / 10) * 1.25);
  });

  it("withdraws on a restore the links an erasure since the export took the evidence of", async () => {
    await restore(shared(), empty);
    const byName = await setUp();
    const byId = await setUp({ explicit: true });
    const { id } = await shared().startExport("test");
    const exported = await exportSettled(shared, id);
    // Erased after the export, before its restore: the restore passes
    // over the memories, by the ledger.
    await shared().eraseSource({
      source: byName.mistaken.source,
      reason: "deleted",
    });
    await shared().eraseSource({
      source: byId.mistaken.source,
      reason: "deleted",
    });
    const restored = await restoredAfterLoss(shared, id, empty);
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

  it("keeps an export at its start and restores the next with the bridge retired", async () => {
    await restore(shared(), empty);
    const { access, reader, jan, anna, email } = people();
    const known = await add(
      access,
      [person(jan, email)],
      [byWriter(`${jan} is at ${email}`)]
    );
    const bridge = await add(
      access,
      [person(anna, email)],
      [byWriter(`${anna} is at ${email}`)]
    );
    await add(access, [person(anna)], [byWriter(`${anna} leads procurement`)]);
    const bucket = env.BRAIN_OBJECTS;
    const { id } = await shared().startExport("test");
    // Retirement after the snapshot does not change it. A concurrent
    // export shares it. The next snapshot must reflect the retirement.
    let retired = false;
    let asked = "";
    Reflect.set(env, "BRAIN_OBJECTS", {
      head: async (key: string) => await bucket.head(key),
      list: async (options?: R2ListOptions) => await bucket.list(options),
      get: async (key: string) => await bucket.get(key),
      delete: async (keys: string | string[]) => {
        await bucket.delete(keys);
      },
      put: async (
        key: string,
        value: ArrayBuffer | string | Uint8Array,
        options?: R2PutOptions
      ) => {
        const put = await bucket.put(key, value, options);
        if (!retired && key.startsWith(`exports/${id}/`)) {
          retired = true;
          await retire(bridge.memories[0] ?? "", reader);
          ({ id: asked } = await shared().startExport("test"));
        }
        return put;
      },
    });
    let first: string | undefined;
    try {
      first = await exportSettled(shared, id);
    } finally {
      Reflect.set(env, "BRAIN_OBJECTS", bucket);
    }
    const next = await shared().startExport("test");
    const second = await exportSettled(shared, next.id);
    const restored = await restoredAfterLoss(shared, next.id, empty);
    const [own] = await foundBy(anna, reader);

    expect({
      retired,
      concurrent: asked === id,
      anew: next.id !== id,
      first,
      second,
      restored,
      apart: own !== known.entities.p,
      anna: await statementsOf(own, reader),
      bridge: await readableIds(shared(), {
        memories: [bridge.memories[0] ?? ""],
        reader,
      }),
    }).toStrictEqual({
      retired: true,
      concurrent: true,
      anew: true,
      first: "done",
      second: "done",
      restored: "done",
      apart: true,
      anna: [`${anna} leads procurement`],
      bridge: [],
    });
  });

  it.each(["live", "restored"] as const)(
    "parts a customer joined by an address a person's erasure closes, %s",
    async (when) => {
      await restore(shared(), empty);
      const group = unique("team");
      const access = audience(group);
      const reader = readerOf(unique("reader"), group);
      const [acme, globex] = [unique("Acme Trading"), unique("Globex Ltd")];
      const email = `${unique("info")}@example.test`;
      const first = await add(
        access,
        [customerWithContact(acme, email)],
        [byWriter(`${acme} is at ${email}`)]
      );
      // The address is a person's own, which an import gave Globex too.
      await add(
        access,
        [customerWithContact(globex, email)],
        [byWriter(`${globex} is at ${email}`)]
      );
      await add(
        access,
        [customerOf(globex)],
        [byWriter(`${globex} orders monthly`)]
      );
      const { id } = await shared().startExport("test");
      await exportSettled(shared, id);
      await shared().erasePersonShared({
        person: unique("person"),
        identifiers: [{ type: "email", value: email }],
        reason: "person_erased",
      });
      if (when === "restored") {
        await restoredAfterLoss(shared, id, empty);
      }
      await tick();
      const [own] = await foundBy(globex, reader);

      expect({
        acme: await statementsOf(first.entities.p, reader),
        globex: await statementsOf(own, reader),
      }).toStrictEqual({
        acme: [`${acme} is at ${email}`],
        globex: [
          `${globex} is at ${email}`,
          `${globex} orders monthly`,
        ].toSorted(),
      });
      expect(own).not.toBe(first.entities.p);
    }
  );

  it.each(["before", "after"] as const)(
    "parts Anna once the last document giving the evidence is erased, the second given %s the memory it links",
    async (independent) => {
      const at = await setUp({ independent });

      await erase(at.mistaken);
      const between = await foundBy(at.anna, at.reader);
      await erase(at.confirming ?? { source: "" });
      const found = await foundBy(at.anna, at.reader);
      const [own] = found;

      expect({
        between,
        parted: found.length === 1 && own !== at.entity,
        jan: await statementsOf(at.entity, at.reader),
        anna: await statementsOf(own, at.reader),
      }).toStrictEqual({
        between: [at.entity],
        parted: true,
        jan: [`${at.jan} is at ${at.email}`],
        anna: [`${at.anna} leads procurement`],
      });
    }
  );

  it.each(["removed", "narrowed"] as const)(
    "parts Anna once the document that joined them is %s, as her readers see it",
    async (change) => {
      const at = await setUp();
      const outsider = unique("others");
      await (change === "removed"
        ? shared().removeSources({ sources: [at.mistaken.source] })
        : shared().addSource({
            source: at.mistaken.source,
            change: crypto.randomUUID(),
            text: `${at.anna} is at ${at.email}`,
            access: audience(outsider),
          }));
      const found = await foundBy(at.anna, at.reader);
      const [own] = found;

      expect({
        parted: found.length === 1 && own !== at.entity,
        jan: await statementsOf(at.entity, at.reader),
        anna: await statementsOf(own, at.reader),
      }).toStrictEqual({
        parted: true,
        jan: [`${at.jan} is at ${at.email}`],
        anna: [`${at.anna} leads procurement`],
      });
    }
  );

  it("keeps a confirmation hidden from those it was hidden from once its rival parts", async () => {
    const at = await setUp();
    const everyone = unique("employees");
    const witness = { person: unique("witness"), groups: [everyone, at.group] };
    const outsider = readerOf(unique("outsider"), everyone);
    // Jan's role is everyone's; Anna's, which it was confirmed over, her
    // team's alone: the confirmation shows to a reader of both.
    const janRole = await add(
      audience(everyone),
      [person(at.jan, undefined, at.entity)],
      [
        byWriter(`${at.jan} is a buyer`, {
          attribute: "role",
          value: "buyer",
          basis: { kind: "writer", writer: "app:hr" },
        }),
      ],
      { reader: witness }
    );
    await add(
      at.access,
      [person(at.anna)],
      [
        byWriter(`${at.anna} is a planner`, {
          attribute: "role",
          value: "planner",
          basis: { kind: "writer", writer: "app:crm" },
        }),
      ]
    );
    await shared().confirmMemory({
      memory: janRole.memories[0] ?? "",
      reader: witness,
    });
    const seen = async (reader: Reader) => {
      const { memories } = await shared().readMemories({
        reader,
        entity: at.entity,
      });
      const role = memories.find(({ id }) => id === janRole.memories[0]);
      return {
        confirmed: role?.confirmed !== null,
        contested: role?.contested,
      };
    };
    const before = {
      inside: await seen(witness),
      outside: await seen(outsider),
    };

    await erase(at.mistaken);

    expect({
      before,
      after: { inside: await seen(witness), outside: await seen(outsider) },
    }).toStrictEqual({
      before: {
        inside: { confirmed: true, contested: true },
        outside: { confirmed: false, contested: false },
      },
      after: {
        inside: { confirmed: false, contested: false },
        outside: { confirmed: false, contested: false },
      },
    });
  });

  it("moves a relation of Jan's card to itself that replaces Anna's fact with it", async () => {
    const at = await setUp();
    // The writer's word of Jan's card by its id, on both sides, replacing
    // the fact her name put there.
    const { memories } = await add(
      at.access,
      [person(at.anna, undefined, at.entity)],
      [
        {
          ...byWriter(`${at.anna} manages herself`, {
            replaces: [at.procurement],
          }),
          object: "p",
        },
      ],
      { reader: at.reader }
    );

    await erase(at.mistaken);
    const [own] = await foundBy(at.anna, at.reader);
    const card = await shared().readCard({
      entity: own ?? "",
      reader: at.reader,
    });

    expect({
      jan: await statementsOf(at.entity, at.reader),
      anna: await statementsOf(own, at.reader),
      related: card?.relations.map(({ other, memory }) => [
        other.id,
        memory.id,
      ]),
    }).toStrictEqual({
      jan: [`${at.jan} is at ${at.email}`],
      anna: [`${at.anna} leads procurement`, `${at.anna} manages herself`],
      related: [[own, memories[0]]],
    });
  });

  it("costs each person named alike it parts off alike, however many share the name", async () => {
    // Each by her own address, all named the same, joined to Jan by a
    // document giving him their addresses; then as many named alone. Two
    // holders of a name are enough to tell it is no one's: never every
    // one of them against every other.
    const few = await rowsWhenAlike(10);
    const many = await rowsWhenAlike(80);
    expect(many / 80).toBeLessThan((few / 10) * 1.25);
  });

  it("closes a memory parted onto a person's card by its id when she is erased, for earlier reads and an older export", async () => {
    await restore(shared(), empty);
    const at = await setUp();
    const { memories } = await shared().readMemories({
      entity: at.entity,
      reader: at.reader,
    });
    const fact = memories.find(({ id }) => id === at.procurement);
    // As a chat recorded it, on Jan's card.
    const asked = {
      sources: [],
      memories: [
        {
          memory: at.procurement,
          source: null,
          writer: fact?.writer ?? null,
          learnedAt: fact?.learnedAt.getTime() ?? 0,
          speaker: fact?.speaker ?? { kind: "system" as const },
          about: at.entity,
          object: null,
        },
      ],
    };
    const erasedOf = async (): Promise<boolean> => {
      const { memories: erased } = await shared().erasedOf(asked);
      return erased.some(({ memory }) => memory === at.procurement);
    };
    const cardsOfAnna = async (): Promise<number> => {
      const found = await foundBy(at.anna, at.reader);
      return found.length;
    };
    const { id } = await shared().startExport("test");
    const exported = await exportSettled(shared, id);
    await shared().eraseSource({
      source: at.mistaken.source,
      reason: "deleted",
    });
    const [anna] = await foundBy(at.anna, at.reader);
    const address = `${unique("anna")}@example.test`;
    await add(
      at.access,
      [person(at.anna, address, anna)],
      [byWriter(`${at.anna} uses ${address}`)]
    );
    const before = await erasedOf();

    await shared().erasePersonShared({
      person: unique("person"),
      identifiers: [{ type: "email", value: address }],
      reason: "person_erased",
    });
    const line = `${at.anna} leads procurement`;
    const live = {
      erased: await erasedOf(),
      cards: await cardsOfAnna(),
      served: await servedHolding(id, line),
    };
    const restored = await restoredAfterLoss(shared, id, empty);

    expect({
      exported,
      separate: anna !== at.entity,
      before,
      live,
      restored,
      after: {
        erased: await erasedOf(),
        cards: await cardsOfAnna(),
        jan: await statementsOf(at.entity, at.reader),
        // Its line passed over, its files hold it still: none is served.
        served: await servedHolding(id, line),
      },
    }).toStrictEqual({
      exported: "done",
      separate: true,
      before: false,
      live: { erased: true, cards: 0, served: false },
      restored: "done",
      after: {
        erased: true,
        cards: 0,
        jan: [`${at.jan} is at ${at.email}`],
        served: false,
      },
    });
  });

  it.each(["before", "after"] as const)(
    "closes, by its id, a memory a host recorded on a card after a split, for an export from before, the person erased %s it is restored",
    async (order) => {
      await restore(shared(), empty);
      const { access, reader, jan, anna, email } = people();
      const known = await add(
        access,
        [person(jan, email)],
        [byWriter(`${jan} uses ${email}`)]
      );
      const bridge = await add(
        access,
        [person(anna, email)],
        [byWriter(`${anna} uses ${email}`)]
      );
      const line = `${anna} leads procurement`;
      const separate = await add(access, [person(anna)], [byWriter(line)]);
      const { id } = await shared().startExport("test");
      const exported = await exportSettled(shared, id);
      await retire(bridge.memories[0] ?? "", reader);
      const [card = ""] = await foundBy(anna, reader);
      const { memories } = await shared().readMemories({
        entity: card,
        reader,
      });
      const fact = memories.find(({ id: one }) => one === separate.memories[0]);
      // As a chat recorded it, on her card.
      const asked = {
        sources: [],
        memories: [
          {
            memory: fact?.id ?? "",
            source: null,
            writer: fact?.writer ?? null,
            learnedAt: fact?.learnedAt.getTime() ?? 0,
            speaker: fact?.speaker ?? { kind: "system" as const },
            about: card,
            object: null,
          },
        ],
      };
      if (order === "before") {
        // Her card alone, by an address of hers.
        const address = `${unique("anna")}@example.test`;
        await add(
          access,
          [person(anna, address, card)],
          [byWriter(`${anna} uses ${address}`)]
        );
        await erasePerson(address);
      }
      const restored = await restoredAfterLoss(shared, id, empty);
      if (order === "after") {
        // Jan's card, which holds her fact again.
        await erasePerson(email);
      }
      const { memories: erased } = await shared().erasedOf(asked);
      const onJan = await statementsOf(known.entities.p, reader);
      expect({
        exported,
        parted: card !== known.entities.p,
        restored,
        erased: erased.some(({ memory }) => memory === fact?.id),
        onJan: onJan.includes(line),
        served: await servedHolding(id, line),
      }).toStrictEqual({
        exported: "done",
        parted: true,
        restored: "done",
        erased: true,
        onJan: false,
        served: false,
      });
    }
  );

  it.each([0, eraseMemoriesPerBatch])(
    "parts Anna from Jan as soon as the writer whose word joined them is erased, behind %i memories of theirs",
    async (before) => {
      const { access, reader, jan, anna, email } = people();
      const writer = `app:${crypto.randomUUID()}`;
      const byApp = (text: string) =>
        byWriter(text, { basis: { kind: "writer", writer } });
      const known = await add(
        access,
        [person(jan, email)],
        [byWriter(`${jan} uses ${email}`)]
      );
      for (let at = 0; at < before; at += 100) {
        // oxlint-disable-next-line no-await-in-loop -- an add's most at a time
        await add(
          access,
          [{ key: "p", kind: "project", names: [unique("Orion")] }],
          Array.from({ length: 100 }, (_, index) =>
            byApp(`step ${String(at + index)}`)
          )
        );
      }
      await add(
        access,
        [person(anna, email)],
        [byApp(`${anna} uses ${email}`)]
      );
      const joined = await add(
        access,
        [person(anna)],
        [byWriter(`${anna} leads procurement`)]
      );
      await shared().eraseWriter({
        writer,
        reason: "deleted",
        change: crypto.randomUUID(),
      });
      // Before any tick deletes what the erasure hid.
      const onJan = await statementsOf(known.entities.p, reader);
      expect({
        joined: joined.entities.p === known.entities.p,
        onJan: onJan.includes(`${anna} leads procurement`),
      }).toStrictEqual({ joined: true, onJan: false });
    }
  );

  it.each(["missing", "interrupted"] as const)(
    "parts Anna while a restore whose last part is %s stays failed, and keeps her so once the store is written to",
    async (mode) => {
      await restore(shared(), empty);
      const at = await setUp();
      const { id } = await shared().startExport("test");
      await exportSettled(shared, id);
      await shared().eraseSource({
        source: at.mistaken.source,
        reason: "deleted",
      });
      const status = await failedAtLastPart(id, mode);
      const failed = await joinOf(at);
      await add(
        at.access,
        [person(unique("Pat Doe"))],
        [byWriter("Pat joined")]
      );
      await tick();
      const written = await joinOf(at);
      const again = await startedAgain(id);

      expect({ status, failed, written, again }).toStrictEqual({
        status: "failed",
        failed: partedFromJan,
        written: partedFromJan,
        again: "refused",
      });
    }
  );

  it.each(["missing", "interrupted"] as const)(
    "ends a restore whose last part was %s, started again, as one that never failed",
    async (mode) => {
      await restore(shared(), empty);
      const at = await setUp();
      const { id } = await shared().startExport("test");
      await exportSettled(shared, id);
      await shared().eraseSource({
        source: at.mistaken.source,
        reason: "deleted",
      });
      const status = await failedAtLastPart(id, mode);
      const failed = await joinOf(at);
      await shared().startRestore(id, "test");
      const again = await settled(id);

      expect({ status, failed, again, ended: await joinOf(at) }).toStrictEqual({
        status: "failed",
        failed: partedFromJan,
        again: "done",
        ended: partedFromJan,
      });
    }
  );

  it.each(["first", "started again after it failed"] as const)(
    "refuses every read naming a link between restore parts, answers a version's, and parts Anna once it ends, run %s",
    async (run) => {
      await restore(shared(), empty);
      const at = await setUp();
      // Enough memories after hers that a later part follows the one
      // that passes over what the erased document gave.
      for (let batch = 0; batch < 6; batch += 1) {
        const name = unique("Filler Name");
        // oxlint-disable-next-line no-await-in-loop -- an add's most at a time
        await add(
          at.access,
          [person(name)],
          Array.from({ length: 90 }, (_, step) =>
            byWriter(`${name} step ${step}`)
          )
        );
      }
      const { id } = await shared().startExport("test");
      await exportSettled(shared, id);
      await shared().eraseSource({
        source: at.mistaken.source,
        reason: "deleted",
      });
      await (run === "first"
        ? restore(shared(), empty)
        : failedAtLastPart(id, "missing"));
      // A failed restore allows reads of the parts already written.
      const before = await joinOf(at);
      const { between, ended } = await readsBetweenParts(id, at);

      expect({ before, between, ended, after: await joinOf(at) }).toStrictEqual(
        {
          before:
            run === "first"
              ? { found: [], factOnJan: false, janIntact: false }
              : partedFromJan,
          between: heldBetweenParts,
          ended: "done",
          after: partedFromJan,
        }
      );
    }
  );

  it.each(["missing", "interrupted"] as const)(
    "keeps a writer's newer word newer on Anna's card once a restore whose last part was %s, which parted her onto it, starts again",
    async (mode) => {
      await restore(shared(), empty);
      const at = await setUp();
      const address = `${unique("anna")}@example.test`;
      // Her role by her name alone, on Jan's card; then a newer one on a
      // card of hers, by her own address. After the split both are hers.
      await add(
        at.access,
        [person(at.anna)],
        [
          byWriter(`${at.anna} heads buying`, {
            attribute: "role",
            value: "Head of buying",
          }),
        ]
      );
      const newer = await add(
        at.access,
        [person(at.anna, address)],
        [
          byWriter(`${at.anna} is chief buyer`, {
            attribute: "role",
            value: "Chief buyer",
          }),
        ]
      );
      const card = newer.entities.p ?? "";
      const roleOn = async (): Promise<string | null | undefined> => {
        const { memories } = await shared().readMemories({
          entity: card,
          reader: at.reader,
        });
        return memories.find(({ attribute }) => attribute === "role")?.value;
      };
      const { id } = await shared().startExport("test");
      await exportSettled(shared, id);
      await shared().eraseSource({
        source: at.mistaken.source,
        reason: "deleted",
      });
      const status = await failedAtLastPart(id, mode);
      const failed = await roleOn();
      await shared().startRestore(id, "test");
      const again = await settled(id);
      expect({ status, failed, again, ended: await roleOn() }).toStrictEqual({
        status: "failed",
        failed: "Chief buyer",
        again: "done",
        ended: "Chief buyer",
      });
    }
  );

  it.each(["missing", "interrupted"] as const)(
    "keeps Anna joined by a document in a later part of a restore whose last part was %s, once started again",
    async (mode) => {
      await restore(shared(), empty);
      const at = await setUp();
      // Enough memories after hers that the document giving her Jan's
      // address again is in a later part than her fact.
      for (let batch = 0; batch < 6; batch += 1) {
        const name = unique("Filler Name");
        // oxlint-disable-next-line no-await-in-loop -- an add's most at a time
        await add(
          at.access,
          [person(name)],
          Array.from({ length: 90 }, (_, step) =>
            byWriter(`${name} step ${step}`)
          )
        );
      }
      const doc = await addSource(
        shared(),
        `${at.anna} also uses ${at.email}`,
        at.access
      );
      const confirmed = await add(
        at.access,
        [person(at.anna, at.email)],
        [fromSource(doc, `${at.anna} also uses ${at.email}`)]
      );
      const { id } = await shared().startExport("test");
      await exportSettled(shared, id);
      const [early, late] = await Promise.all(
        [at.procurement, confirmed.memories[0] ?? ""].map(
          async (memory) => await partHolding(id, memory)
        )
      );
      await shared().eraseSource({
        source: at.mistaken.source,
        reason: "deleted",
      });
      const status = await failedAtLastPart(id, mode, late);
      const failed = await joinOf(at);
      await shared().startRestore(id, "test");
      const again = await settled(id);

      expect({
        apart: early !== "" && late !== "" && early !== late,
        status,
        failed,
        again,
        ended: await joinOf(at),
      }).toStrictEqual({
        apart: true,
        status: "failed",
        failed: partedFromJan,
        again: "done",
        // As a restore that never failed ends: the later document still
        // gives her Jan's address.
        ended: { found: [at.entity], factOnJan: true, janIntact: true },
      });
    }
  );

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

describe("what joins no one: a name its writer took back, or a version its readers could never read", () => {
  it.each(["kept", "retired before", "retired after"] as const)(
    "puts a document about Anna on Jan's card by an alias given his card's id only while that alias stands, %s",
    async (mode) => {
      const { access, reader, jan, anna, email } = people();
      const text = `${jan} is at ${email}`;
      const known = await add(
        access,
        [person(jan, email)],
        [fromSource(await addSource(shared(), text, access), text)]
      );
      const id = known.entities.p ?? "";
      const alias = await add(
        access,
        [person(anna, undefined, id)],
        [byWriter(`${anna} is another name for ${jan}`)]
      );
      if (mode === "retired before") {
        await retire(alias.memories[0] ?? "", reader);
      }
      const line = `${anna} leads procurement`;
      await add(
        access,
        [person(anna)],
        [fromSource(await addSource(shared(), line, access), line)]
      );
      if (mode === "retired after") {
        await retire(alias.memories[0] ?? "", reader);
      }
      const again = await add(
        access,
        [person(jan, email)],
        [byWriter(`${jan} works in support`)]
      );
      const [onJan, found] = [
        await statementsOf(id, reader),
        await foundBy(anna, reader),
      ];
      expect({
        jan: again.entities.p === id,
        onJan: onJan.includes(line),
        found: found.includes(id),
      }).toStrictEqual({
        jan: true,
        onJan: mode === "kept",
        found: mode === "kept",
      });
    }
  );

  it.each(["kept", "retired before", "retired after"] as const)(
    "keeps Jan and Anna apart once the only memory giving her his address is retired, though it made her card, %s",
    async (mode) => {
      const { access, reader, jan, anna, email } = people();
      const mistaken = await add(
        access,
        [person(anna, email)],
        [byWriter(`${anna} is at ${email}`)]
      );
      if (mode === "retired before") {
        await retire(mistaken.memories[0] ?? "", reader);
      }
      for (const [who, address, role] of [
        [jan, email, "finance"],
        [anna, undefined, "sales"],
      ] as const) {
        const line = `${who} handles ${role}`;
        // oxlint-disable-next-line no-await-in-loop -- in their order
        const doc = await addSource(shared(), line, access);
        // oxlint-disable-next-line no-await-in-loop -- in their order
        await add(access, [person(who, address)], [fromSource(doc, line)]);
      }
      if (mode === "retired after") {
        await retire(mistaken.memories[0] ?? "", reader);
      }
      const [janIds, annaIds] = [
        await foundBy(jan, reader),
        await foundBy(anna, reader),
      ];
      const onJan = await statementsOf(janIds[0], reader);
      expect({
        shared: janIds.some((one) => annaIds.includes(one)),
        hers: onJan.includes(`${anna} handles sales`),
        his: onJan.includes(`${jan} handles finance`),
      }).toStrictEqual({
        shared: mode === "kept",
        hers: mode === "kept",
        his: true,
      });
    }
  );

  it.each([false, true])(
    "joins Anna to Jan on a version of her document its readers could read only, could they then: %s",
    async (readable) => {
      const at = await setUp();
      const text = `${at.anna} uses ${at.email}`;
      const others = unique("other");
      const other = audience(others);
      const doc = await addSource(shared(), text, readable ? at.access : other);
      await add(
        at.access,
        [person(at.anna, at.email)],
        [fromSource(doc, text)]
      );
      // Its next version every one of them may read.
      await shared().addSource({
        source: doc.source,
        change: crypto.randomUUID(),
        text: "Updated listing",
        access: { kind: "readers", groups: [at.group, others] },
      });
      await erase(at.mistaken);
      const jan = await statementsOf(at.entity, at.reader);
      expect({
        shown: jan.includes(text),
        joined: jan.includes(`${at.anna} leads procurement`),
      }).toStrictEqual({ shown: readable, joined: readable });
    }
  );
});

describe("which memories part together", () => {
  it.each(["kept", "removed", "narrowed", "retired"] as const)(
    "never joins two people through a memory that gives nothing, once the bridge to a third is erased: its other source %s",
    async (mode) => {
      const { access, reader } = people();
      const [jan, anna, rik] = [
        unique("Jan Bakker"),
        unique("Anna Visser"),
        unique("Rik Smit"),
      ];
      const [janMail, annaMail, rikMail] = [jan, anna, rik].map(
        (name) => `${name.replaceAll(" ", "")}@example.test`
      );
      const write = async (name: string, ...emails: (string | undefined)[]) => {
        const text = `${name} uses ${emails.join(" and ")}`;
        const doc = await addSource(shared(), text, access);
        const given = emails.flatMap((email) => email ?? []);
        await add(access, [mailed(name, ...given)], [fromSource(doc, text)]);
        return doc;
      };
      await write(jan, janMail);
      const bridge = await write(
        unique("Initial Team"),
        janMail,
        annaMail,
        rikMail
      );
      // Anna's and Rik's addresses together once more, by a document or
      // a writer, which then gives nothing, but when kept.
      const bridgeOf = {
        kept: async () => {
          await write(unique("Later Team"), annaMail, rikMail);
          return async () => {
            await Promise.resolve();
          };
        },
        removed: async () => {
          const doc = await write(unique("Later Team"), annaMail, rikMail);
          return async () => {
            await shared().removeSources({ sources: [doc.source] });
          };
        },
        narrowed: async () => {
          const doc = await write(unique("Later Team"), annaMail, rikMail);
          return async () => {
            await shared().addSource({
              source: doc.source,
              change: crypto.randomUUID(),
              text: "Now narrower",
              access: audience(unique("other")),
            });
          };
        },
        retired: async () => {
          const { memories } = await add(
            access,
            [mailed(unique("Shared Box"), annaMail ?? "", rikMail ?? "")],
            [byWriter("A mailbox these people share")]
          );
          return async () => {
            await retire(memories[0] ?? "", reader);
          };
        },
      };
      const lose = await bridgeOf[mode]();
      await write(anna, annaMail);
      await write(rik, rikMail);
      await lose();
      await erase(bridge);
      const [one, two, three] = [
        await foundBy(jan, reader),
        await foundBy(anna, reader),
        await foundBy(rik, reader),
      ];
      expect({
        janWithAnna: one.some((id) => two.includes(id)),
        annaWithRik: two.some((id) => three.includes(id)),
        cards: [one.length, two.length, three.length],
      }).toStrictEqual({
        janWithAnna: false,
        annaWithRik: mode === "kept",
        cards: [1, 1, 1],
      });
    }
  );

  it.each([false, true])(
    "moves who Sam reports to off Jan's card with Anna, whether it replaces what he said of Jan: %s",
    async (replaces) => {
      const at = await setUp();
      const sam = unique("Sam Samuel");
      const first = await add(
        at.access,
        [
          person(sam),
          { ...person(at.jan, undefined, at.entity), key: "manager" },
        ],
        [byWriter(`${sam} reports to ${at.jan}`, { object: "manager" })]
      );
      const second = await add(
        at.access,
        [
          person(sam, undefined, first.entities.p),
          { ...person(at.anna), key: "manager" },
        ],
        [
          byWriter(`${sam} reports to ${at.anna}`, {
            object: "manager",
            ...(replaces ? { replaces: [first.memories[0] ?? ""] } : {}),
          }),
        ],
        { reader: at.reader }
      );
      expect(second.entities.manager).toBe(at.entity);
      await erase(at.mistaken);
      const { memories } = await shared().readMemories({
        reader: at.reader,
        entity: first.entities.p ?? "",
      });
      const manager = memories.find(
        ({ id }) => id === second.memories[0]
      )?.object;
      expect({
        jan: manager === at.entity,
        anna: await foundBy(at.anna, at.reader),
      }).toStrictEqual({ jan: false, anna: [manager] });
    }
  );

  it.each(["erased", "removed", "narrowed"] as const)(
    "keeps Jan's card, by its id, for what later documents give of his address once the document that made it is %s",
    async (mode) => {
      const { access, reader, jan, email } = people();
      const write = async (line: string) => {
        const doc = await addSource(shared(), line, access);
        const { entities } = await add(
          access,
          [person(jan, email)],
          [fromSource(doc, line)]
        );
        return { doc, entity: entities.p ?? "" };
      };
      const made = await write(`${jan} is at ${email}`);
      await write(`${jan} handles finance`);
      await write(`${jan} handles payroll`);
      if (mode === "erased") {
        await erase(made.doc);
      }
      if (mode === "removed") {
        await shared().removeSources({ sources: [made.doc.source] });
      }
      if (mode === "narrowed") {
        await shared().addSource({
          source: made.doc.source,
          change: crypto.randomUUID(),
          text: "Now narrower",
          access: audience(unique("other")),
        });
      }
      expect({
        found: await foundBy(jan, reader),
        his: await statementsOf(made.entity, reader),
      }).toStrictEqual({
        found: [made.entity],
        his: [`${jan} handles finance`, `${jan} handles payroll`],
      });
    }
  );

  it("never joins two parted by a name of one word they share", async () => {
    const { access, reader, email } = people();
    const [lee, park] = [unique("Kim Lee"), unique("Kim Park")];
    const kim = unique("Kim");
    const jan = await add(
      access,
      [person(unique("Jan de Vries"), email)],
      [byWriter("Jan's address")]
    );
    const bridge = await addSource(
      shared(),
      `${lee}, ${park}: ${email}`,
      access
    );
    await add(
      access,
      [{ ...mailed(lee, email), names: [lee, park] }],
      [fromSource(bridge, `${lee}, ${park}: ${email}`)]
    );
    for (const name of [lee, park]) {
      // oxlint-disable-next-line no-await-in-loop -- in their order
      await add(
        access,
        [{ ...person(name), names: [kim, name] }],
        [byWriter(`${name} leads a team`)]
      );
    }
    const joined = await statementsOf(jan.entities.p, reader);
    await erase(bridge);
    const [one, two] = [
      await foundBy(lee, reader),
      await foundBy(park, reader),
    ];
    expect({
      joined: joined.length,
      apart: one.length === 1 && two.length === 1 && one[0] !== two[0],
    }).toStrictEqual({ joined: 4, apart: true });
  });
});

/**
 * Rows read erasing a document that gave Kim Lee Jan's address, after
 * `count` memories named her alone, on his card by that name, were all
 * retired: none holds a link, each parts alone, and no entity holds her
 * name.
 */
const retiredAlikeRowsRead = async (count: number): Promise<number> => {
  const owner = unique("person");
  const store = env.BRAIN_STORE.getByName(`person:${owner}`);
  const access: Access = { kind: "owner", person: owner };
  const reader = { person: owner, groups: [] };
  const jan = await add(
    access,
    [person("Jan de Vries", "jan@x.test")],
    [byWriter("Jan de Vries is at jan@x.test")],
    { store }
  );
  const bridge = await addSource(store, "Kim Lee is at jan@x.test", access);
  await add(
    access,
    [person("Kim Lee", "jan@x.test")],
    [fromSource(bridge, "Kim Lee is at jan@x.test")],
    { store }
  );
  const named: string[] = [];
  for (let at = 0; at < count; at += 100) {
    // oxlint-disable-next-line no-await-in-loop -- an add's most at a time
    const { memories } = await add(
      access,
      Array.from({ length: Math.min(100, count - at) }, (_, index) => ({
        ...person("Kim Lee"),
        key: `k${String(index)}`,
      })),
      Array.from({ length: Math.min(100, count - at) }, (_, index) => ({
        ...byWriter(`Kim Lee leads team ${String(at + index)}`),
        about: `k${String(index)}`,
      })),
      { store }
    );
    named.push(...memories);
  }
  for (const memory of named) {
    // oxlint-disable-next-line no-await-in-loop -- one retirement each
    await store.retireMemory({
      memory,
      reader,
      writer: "writer",
      change: crypto.randomUUID(),
    });
  }
  await tick(store);
  await tick(store);
  const joined = await statementsOf(jan.entities.p, reader, store);
  const rowsReadBy = await countRowsRead(store);
  const rows = await rowsReadBy(async () => {
    await store.eraseSource({ source: bridge.source, reason: "deleted" });
    await tick(store);
  });
  expect({
    joined: joined.length > count,
    left: await statementsOf(jan.entities.p, reader, store),
  }).toStrictEqual({
    joined: true,
    left: ["Jan de Vries is at jan@x.test"],
  });
  return rows;
};

/** A team of its own, a reader of it, Jan with an address, and Anna and Beth, each with an address of her own. */
const three = () => {
  const at = people();
  const [anna, beth] = [unique("Anna Smit"), unique("Beth Vos")];
  return {
    ...at,
    anna,
    beth,
    annaMail: `${unique("anna")}@example.test`,
    bethMail: `${unique("beth")}@example.test`,
  };
};

describe("which sets a name or a replacement joins once they part", () => {
  it.each([
    "kept",
    "the first retired",
    "the second retired",
    "both retired",
  ] as const)(
    "keeps Anna and Beth separate when a replacement gives a different address: %s",
    async (mode) => {
      const { access, reader, jan, email, anna, beth, annaMail, bethMail } =
        three();
      const known = await add(
        access,
        [person(jan, email)],
        [byWriter(`${jan} is at ${email}`)]
      );
      // A document wrongly gives Jan both their addresses.
      const text = `${jan}: ${annaMail}, ${bethMail}`;
      const bridge = await addSource(shared(), text, access);
      await add(
        access,
        [mailed(jan, email, annaMail, bethMail)],
        [fromSource(bridge, text)]
      );
      for (const [who, address] of [
        [anna, annaMail],
        [beth, bethMail],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- in their order
        await add(
          access,
          [mailed(who, address)],
          [byWriter(`${who} uses ${address}`)]
        );
      }
      // A writer notes a mailbox at Anna's address, on Jan's card by it,
      // then, of his card by its id, that it moved to Beth's: the second
      // replaces the first.
      const box = unique("Team Box");
      const first = await add(
        access,
        [mailed(box, annaMail)],
        [byWriter(`${box} is at ${annaMail}`)]
      );
      const second = await add(
        access,
        [{ ...mailed(box, bethMail), id: known.entities.p ?? "" }],
        [
          byWriter(`${box} moved to ${bethMail}`, {
            replaces: [first.memories[0] ?? ""],
          }),
        ],
        { reader }
      );
      if (mode === "the first retired" || mode === "both retired") {
        await retire(first.memories[0] ?? "", reader);
      }
      if (mode === "the second retired" || mode === "both retired") {
        await retire(second.memories[0] ?? "", reader);
      }
      await erase(bridge);
      const [annas, beths] = [
        await foundBy(anna, reader),
        await foundBy(beth, reader),
      ];
      expect({
        cards: [annas.length, beths.length],
        joined: annas.some((id) => beths.includes(id)),
      }).toStrictEqual({ cards: [1, 1], joined: false });
    }
  );

  it.each([false, true])(
    "keeps a replacement naming Anna independent of the address it replaced: retired %s",
    async (retired) => {
      const { access, reader, jan, email, anna, annaMail } = three();
      const boxMail = `${unique("box")}@example.test`;
      const known = await add(
        access,
        [person(jan, email)],
        [byWriter(`${jan} is at ${email}`)]
      );
      const text = `${jan}: ${annaMail}, ${boxMail}`;
      const bridge = await addSource(shared(), text, access);
      await add(
        access,
        [mailed(jan, email, annaMail, boxMail)],
        [fromSource(bridge, text)]
      );
      await add(
        access,
        [mailed(anna, annaMail)],
        [byWriter(`${anna} uses ${annaMail}`)]
      );
      // A note at another address, on Jan's card by it, replaced, of his
      // card by its id, by one naming Anna.
      const old = await add(
        access,
        [mailed(unique("Team Box"), boxMail)],
        [byWriter(`A note at ${boxMail}`)]
      );
      await add(
        access,
        [{ ...person(anna), id: known.entities.p ?? "" }],
        [
          byWriter(`${anna} wrote the note`, {
            replaces: [old.memories[0] ?? ""],
          }),
        ],
        { reader }
      );
      await add(access, [person(anna)], [byWriter(`${anna} likes tea`)]);
      if (retired) {
        await retire(old.memories[0] ?? "", reader);
      }
      await erase(bridge);
      const cards = await cardsOf(anna, reader);
      const tea = cards.find(({ holds }) =>
        holds.includes(`${anna} likes tea`)
      );
      expect(tea?.holds).toContain(`${anna} uses ${annaMail}`);
      expect(tea?.holds).toContain(`${anna} wrote the note`);
    }
  );

  it.each([0, 2])(
    "joins one named by two names to none when two addresses hold one of them: Annas with an address %s",
    async (annas) => {
      const { access, reader, jan, email, anna, beth, bethMail } = three();
      const annaMails = Array.from(
        { length: annas },
        () => `${unique("anna")}@example.test`
      );
      await add(
        access,
        [person(jan, email)],
        [byWriter(`${jan} is at ${email}`)]
      );
      const text = `${jan}: ${[...annaMails, bethMail].join(", ")}`;
      const bridge = await addSource(shared(), text, access);
      await add(
        access,
        [mailed(jan, email, ...annaMails, bethMail)],
        [fromSource(bridge, text)]
      );
      for (const address of annaMails) {
        // oxlint-disable-next-line no-await-in-loop -- in their order
        await add(
          access,
          [mailed(anna, address)],
          [byWriter(`${anna} uses ${address}`)]
        );
      }
      await add(
        access,
        [mailed(beth, bethMail)],
        [byWriter(`${beth} uses ${bethMail}`)]
      );
      const both = `${anna} and ${beth} share a desk`;
      await add(
        access,
        [{ ...person(anna), names: [anna, beth] }],
        [byWriter(both)]
      );
      await erase(bridge);
      const cards = await cardsOf(beth, reader);
      const hers = cards.find(({ holds }) =>
        holds.includes(`${beth} uses ${bethMail}`)
      );
      expect(hers?.holds.includes(both)).toBe(annas === 0);
    }
  );

  it.each([false, true])(
    "joins Beth named alone to Anna through an alias of hers that still stands, but no two addresses: Beth with an address of her own %s",
    async (addressed) => {
      const { access, reader, jan, email, anna, beth, annaMail, bethMail } =
        three();
      await add(
        access,
        [person(jan, email)],
        [byWriter(`${jan} is at ${email}`)]
      );
      const mails = addressed ? [annaMail, bethMail] : [annaMail];
      const text = `${jan}: ${mails.join(", ")}`;
      const bridge = await addSource(shared(), text, access);
      await add(
        access,
        [mailed(jan, email, ...mails)],
        [fromSource(bridge, text)]
      );
      await add(
        access,
        [mailed(anna, annaMail)],
        [byWriter(`${anna} uses ${annaMail}`)]
      );
      if (addressed) {
        await add(
          access,
          [mailed(beth, bethMail)],
          [byWriter(`${beth} uses ${bethMail}`)]
        );
      }
      const alias = `${anna} is also known as ${beth}`;
      await add(
        access,
        [{ ...person(anna), names: [anna, beth] }],
        [byWriter(alias)]
      );
      await add(access, [person(beth)], [byWriter(`${beth} likes tea`)]);
      await erase(bridge);
      const [annas, beths] = [
        await cardsOf(anna, reader),
        await cardsOf(beth, reader),
      ];
      const tea = beths.find(({ holds }) =>
        holds.includes(`${beth} likes tea`)
      );
      const addressOf = (cards: typeof annas, line: string) =>
        cards.find(({ holds }) => holds.includes(line))?.id;
      expect({
        withAnna: tea?.holds.includes(`${anna} uses ${annaMail}`),
        withAlias: tea?.holds.includes(alias),
        withBeth: addressed
          ? tea?.holds.includes(`${beth} uses ${bethMail}`)
          : undefined,
        apart:
          addressOf(annas, `${anna} uses ${annaMail}`) !==
          addressOf(beths, `${beth} uses ${bethMail}`),
      }).toStrictEqual(
        addressed
          ? { withAnna: false, withAlias: false, withBeth: true, apart: true }
          : {
              withAnna: true,
              withAlias: true,
              withBeth: undefined,
              apart: true,
            }
      );
    }
  );

  it.each([0, 2])(
    "joins Beth named alone to no alias of hers that names Anna, held by two addresses: Annas with an address %s",
    async (annas) => {
      const { access, reader, jan, email, anna, beth } = three();
      const annaMails = Array.from(
        { length: annas },
        () => `${unique("anna")}@example.test`
      );
      await add(
        access,
        [person(jan, email)],
        [byWriter(`${jan} is at ${email}`)]
      );
      const text = `${jan}: ${annaMails.join(", ")}`;
      const bridge = await addSource(shared(), text, access);
      await add(
        access,
        [{ ...mailed(jan, email, ...annaMails), names: [jan, anna] }],
        [fromSource(bridge, text)]
      );
      for (const address of annaMails) {
        // oxlint-disable-next-line no-await-in-loop -- in their order
        await add(
          access,
          [mailed(anna, address)],
          [byWriter(`${anna} uses ${address}`)]
        );
      }
      const alias = `${anna} is also known as ${beth}`;
      await add(
        access,
        [{ ...person(anna), names: [anna, beth] }],
        [byWriter(alias)]
      );
      const tea = `${beth} likes tea`;
      await add(access, [person(beth)], [byWriter(tea)]);
      await erase(bridge);
      const beths = await cardsOf(beth, reader);
      const hers = beths.find(({ holds }) => holds.includes(tea));
      // Which Anna the alias names no one can tell, so it joins no one,
      // not even Beth by its other name; with no Anna held, both join.
      expect(hers?.holds.includes(alias)).toBe(annas === 0);
    }
  );

  it.each([false, true])(
    "joins Beth named alone to no memory replacing one that gave an address, both retired, by the name it gave: retired %s",
    async (retired) => {
      const { access, reader, jan, email, beth } = three();
      const boxMail = `${unique("box")}@example.test`;
      const box = unique("Team Box");
      const known = await add(
        access,
        [person(jan, email)],
        [byWriter(`${jan} is at ${email}`)]
      );
      // A document wrongly gives Jan a mailbox's address, and Beth's name.
      const text = `${jan}, ${beth}: ${boxMail}`;
      const bridge = await addSource(shared(), text, access);
      await add(
        access,
        [{ ...mailed(jan, email, boxMail), names: [jan, beth] }],
        [fromSource(bridge, text)]
      );
      // A note at the mailbox's address, on Jan's card by it, replaced, of
      // his card by its id, by one naming Beth alone.
      const old = await add(
        access,
        [mailed(box, boxMail)],
        [byWriter(`A note at ${boxMail}`)]
      );
      const moved = `${beth} took over the note`;
      const replacing = await add(
        access,
        [person(beth, undefined, known.entities.p ?? "")],
        [byWriter(moved, { replaces: [old.memories[0] ?? ""] })],
        { reader }
      );
      const tea = `${beth} likes tea`;
      await add(access, [person(beth)], [byWriter(tea)]);
      if (retired) {
        await retire(old.memories[0] ?? "", reader);
        await retire(replacing.memories[0] ?? "", reader);
      }
      await erase(bridge);
      const beths = await cardsOf(beth, reader);
      const hers = beths.find(({ holds }) => holds.includes(tea));
      // Standing, the note names her; taken back, the address its pair
      // gave places them, never the name: they join no one.
      expect(hers?.holds.includes(moved)).toBe(!retired);
    }
  );

  it("joins none named by two names two sets hold, one each, by a third name no set holds", async () => {
    const { access, reader, jan, email, anna, beth, annaMail, bethMail } =
      three();
    const clara = unique("Clara Dijk");
    await add(
      access,
      [person(jan, email)],
      [byWriter(`${jan} is at ${email}`)]
    );
    const text = `${jan}: ${annaMail}, ${bethMail}`;
    const bridge = await addSource(shared(), text, access);
    await add(
      access,
      [mailed(jan, email, annaMail, bethMail)],
      [fromSource(bridge, text)]
    );
    for (const [who, address] of [
      [anna, annaMail],
      [beth, bethMail],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- in their order
      await add(
        access,
        [mailed(who, address)],
        [byWriter(`${who} uses ${address}`)]
      );
    }
    const alias = `${anna}, ${beth} and ${clara} share a desk`;
    await add(
      access,
      [{ ...person(anna), names: [anna, beth, clara] }],
      [byWriter(alias)]
    );
    const tea = `${clara} likes tea`;
    await add(access, [person(clara)], [byWriter(tea)]);
    await erase(bridge);
    const claras = await cardsOf(clara, reader);
    const hers = claras.find(({ holds }) => holds.includes(tea));
    // Whom it names an add could not tell, Anna's set and Beth's each
    // holding one of its names: it joins no one by the third either.
    expect({
      found: hers !== undefined,
      withAlias: hers?.holds.includes(alias),
    }).toStrictEqual({ found: true, withAlias: false });
  });

  it("costs each retired memory named alike it parts off alike, however many there are", async () => {
    // None of them holds a link, nor does any entity her name: which
    // holds it is read once, never once for each of them.
    const few = await retiredAlikeRowsRead(10);
    const many = await retiredAlikeRowsRead(80);
    expect(many / 80).toBeLessThan((few / 10) * 1.25);
  });
});

describe("an add that relates one of its entities to another it links to by an address", () => {
  it("puts one named by the address only the related side gave on that side's card, never on the card the relation split it from", async () => {
    const { access, reader, anna, beth, annaMail, bethMail } = three();
    const both = unique("Beth Vos");
    const added = await add(
      access,
      [
        { ...mailed(anna, annaMail), key: "a" },
        { ...mailed(beth, annaMail, bethMail), key: "b" },
        { ...mailed(both, bethMail), key: "c" },
      ],
      [
        {
          ...byWriter(`${anna} reports to ${beth}`),
          about: "a",
          object: "b",
        },
        { ...byWriter(`${both} likes tea`), about: "c" },
      ],
      { reader }
    );
    const { a, b, c } = added.entities;
    // The relation keeps Beth off Anna's card, and with her what only her
    // address joined to it.
    expect({ apart: a !== b, withBeth: c === b }).toStrictEqual({
      apart: true,
      withBeth: true,
    });
  });

  it.each(["related first", "related last"] as const)(
    "keeps the relating side on the card it shares an address of, and one named by what only the related side gave with that side: %s",
    async (order) => {
      const { access, reader, jan, email, anna, beth, bethMail } = three();
      const known = await add(
        access,
        [person(jan, email)],
        [byWriter(`${jan} is at ${email}`)]
      );
      const both = unique("Beth Vos");
      const [a, b, c] = [
        { ...mailed(anna, email), key: "a" },
        { ...mailed(beth, email, bethMail), key: "b" },
        { ...mailed(both, bethMail), key: "c" },
      ];
      const added = await add(
        access,
        order === "related first" ? [b, a, c] : [a, b, c],
        [
          {
            ...byWriter(`${anna} reports to ${beth}`),
            about: "a",
            object: "b",
          },
          { ...byWriter(`${both} likes tea`), about: "c" },
        ],
        { reader }
      );
      const { entities } = added;
      // The related side alone is made new, whatever the add's order:
      // the side relating it never leaves the card for it.
      expect({
        onJan: entities.a === known.entities.p,
        apart: entities.b !== known.entities.p,
        withBeth: entities.c === entities.b,
      }).toStrictEqual({ onJan: true, apart: true, withBeth: true });
    }
  );

  it("keeps the related side on the card it holds by its own word, and parts only the side a document joined to it", async () => {
    const { access, reader, jan, email, anna, annaMail } = three();
    const known = await add(
      access,
      [person(jan, email)],
      [byWriter(`${jan} is at ${email}`)]
    );
    // A document wrongly gives Jan Anna's address.
    const text = `${jan}: ${annaMail}`;
    const bridge = await addSource(shared(), text, access);
    await add(
      access,
      [mailed(jan, email, annaMail)],
      [fromSource(bridge, text)]
    );
    const added = await add(
      access,
      [
        { ...mailed(anna, annaMail), key: "a" },
        { ...mailed(jan, annaMail, email), key: "b" },
      ],
      [{ ...byWriter(`${anna} reports to ${jan}`), about: "a", object: "b" }],
      { reader }
    );
    const { a, b } = added.entities;
    // Her side, on Jan's card by the document alone, is made new; his,
    // there by his own address, stays, never drawn after hers.
    expect({ jan: b === known.entities.p, apart: a !== b }).toStrictEqual({
      jan: true,
      apart: true,
    });
  });

  it.each(["the address's side first", "the address's side last"] as const)(
    "places a side made new with the one that gave it the address, whichever relation comes first: %s",
    async (order) => {
      const { access, reader, jan, email, anna, beth, bethMail } = three();
      const known = await add(
        access,
        [person(jan, email)],
        [byWriter(`${jan} is at ${email}`)]
      );
      const both = unique("Beth Vos");
      const toB = {
        ...byWriter(`${anna} reports to ${beth}`),
        about: "a",
        object: "b",
      };
      const toC = {
        ...byWriter(`${anna} works with ${both}`),
        about: "a",
        object: "c",
      };
      const added = await add(
        access,
        [
          { ...mailed(anna, email), key: "a" },
          { ...mailed(beth, email, bethMail), key: "b" },
          { ...mailed(both, bethMail), key: "c" },
        ],
        order === "the address's side first" ? [toB, toC] : [toC, toB],
        { reader }
      );
      const { a, b, c } = added.entities;
      expect({
        onJan: a === known.entities.p,
        apart: b !== known.entities.p,
        withBeth: c === b,
      }).toStrictEqual({ onJan: true, apart: true, withBeth: true });
    }
  );
});
