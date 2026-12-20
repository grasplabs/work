// Exports and restores (exports.ts, restore.ts, GRA-1755): a company's
// Brain written as checked files in its own bucket and read back into an
// empty store. A person's own store refuses both. The threat model is on
// GRA-1755; each test names the threats it holds. Every test has sources,
// people and teams of its own; the restores empty the shared store first,
// as a store whose storage was lost, its bucket kept.
import type {
  Access,
  AskModel,
  Embedders,
  HandOvers,
  NewEntity,
  ErasedRequest,
  NewMemory,
  PersonReader,
  Reader,
} from "@grasp-os/brain/contract";
import { graspVocabulary } from "@grasp-os/shared/brain-code";
import { instructionsMaxLength } from "@grasp-os/shared/instruction-files";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { catchUpDue } from "../src/catch-up.ts";
import {
  exportFileNameSchema,
  packItemTokens,
  removedSource,
  restoringNow,
} from "../src/contract.ts";
import {
  exportFormat,
  exportPartBytes,
  manifestSchema as storeManifestSchema,
} from "../src/exports.ts";
import {
  checkInstructions,
  proposeInstructions as instructionsFor,
} from "../src/extraction.ts";
import type { BrainStore } from "../src/store.ts";
import { workParksMax } from "../src/work.ts";
import { lookupContexts } from "./memory-contexts.ts";

type Store = DurableObjectStub<BrainStore>;

const shared = (): Store => env.BRAIN_STORE.getByName("brain");
const own = (person: string): Store =>
  env.BRAIN_STORE.getByName(`person:${person}`);

const quietAsk: AskModel = async () => {
  await Promise.resolve();
  return { kind: "answer", text: "", model: "test/model" };
};

/** No hand-overs: these tests hand nothing over. */
const noHandOvers: HandOvers = {
  handOver: async (sources) => {
    await Promise.resolve();
    return sources.map(() => ({ kind: "nothing" as const }));
  },
};

const noEmbedders: Embedders = {
  model: null,
  embed: async () => {
    await Promise.resolve();
    return { kind: "unavailable" };
  },
};

/** One tick of `store`, as the host's clock (or a person's own alarm) gives it. */
const tick = async (store: Store): Promise<void> => {
  await store.work({
    ask: quietAsk,
    at: new Date(),
    embedders: noEmbedders,
    handOvers: noHandOvers,
    contextTokens: null,
  });
};

const unique = (): string => crypto.randomUUID();

/** An RPC call awaited in a plain promise, so its refusal is the assertion's alone. */
const called = async <T>(rpc: Promise<T>): Promise<T> => await rpc;

const team = (name: string): Access => ({ kind: "audience", group: name });
const alone = (person: string): Access => ({ kind: "owner", person });
const readerOf = (person: string, groups: string[] = []): PersonReader => ({
  person,
  groups,
});

/** Adds `text` to `store` as change `change` of `source`. */
const add = async (
  store: Store,
  source: string,
  text: string,
  access: Access,
  change = "1"
): Promise<void> => {
  await store.addSource({ source, change, text, access });
};

/** Ticks `store` until the export `id` is no longer being written: at most 10 ticks. */
const settled = async (store: Store, id: string) => {
  for (let ticks = 0; ticks < 10; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    await tick(store);
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    const status = await store.exportStatus({ id });
    if (status?.state !== "writing") {
      return status;
    }
  }
  throw new Error("The export was still being written after 10 ticks");
};

const sha256 = async (text: string): Promise<string> =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
    ),
    (byte) => byte.toString(16).padStart(2, "0")
  ).join("");

const manifestSchema = z.object({
  versions: z.number(),
  parts: z.array(
    z.object({
      file: z.string(),
      sha256: z.string(),
      versions: z.number(),
      bytes: z.number(),
    })
  ),
});

const lineSchema = z.object({
  source: z.string(),
  version: z.number(),
  access: z.unknown(),
  current: z.boolean(),
  removed: z.boolean(),
  indexed: z.boolean(),
  changes: z.array(z.string()),
  text: z.string(),
});
type Line = z.infer<typeof lineSchema>;

/**
 * Every line of the done export `id`, read through `exportFile`, each part
 * checked against the manifest's SHA-256 and count.
 */
const linesOf = async (store: Store, id: string): Promise<Line[]> => {
  const manifestText = await store.exportFile({ id, file: "manifest.json" });
  if (manifestText === null) {
    throw new Error("No manifest");
  }
  const manifest = manifestSchema.parse(JSON.parse(manifestText));
  const lines: Line[] = [];
  for (const part of manifest.parts) {
    // oxlint-disable-next-line no-await-in-loop -- a part at a time
    const body = await store.exportFile({ id, file: part.file });
    if (body === null) {
      throw new Error("A part is missing");
    }
    // oxlint-disable-next-line no-await-in-loop -- a part at a time
    await expect(sha256(body)).resolves.toBe(part.sha256);
    const parsed = body
      .trimEnd()
      .split("\n")
      .map((line) => lineSchema.parse(JSON.parse(line)));
    expect(parsed).toHaveLength(part.versions);
    lines.push(...parsed);
  }
  expect(lines).toHaveLength(manifest.versions);
  return lines;
};

/** What `lines` hold of `sources`, as source, version, current and text. */
const of = (lines: readonly Line[], sources: readonly string[]) =>
  lines
    .filter(({ source }) => sources.includes(source))
    .map(
      ({
        source,
        version,
        current,
        removed,
        text,
        access,
        indexed,
        changes,
      }) => ({
        source,
        version,
        current,
        removed,
        text,
        access,
        indexed,
        changes,
      })
    )
    .toSorted((a, b) =>
      a.source === b.source
        ? a.version - b.version
        : a.source.localeCompare(b.source)
    );

/** The keys in the bucket under `prefix`. */
const keysUnder = async (prefix: string): Promise<string[]> => {
  const { objects } = await env.BRAIN_OBJECTS.list({ prefix });
  return objects.map(({ key }) => key);
};

/** A row of a table. */
type Row = Record<string, SqlStorageValue>;

/** Every table's rows: a copy of the store as it was. */
type Copy = { name: string; rows: Row[] }[];

/** Tables a table of the store makes itself (the word indexes' pages). */
// Every full-text index's own pages, whichever index: its table writes
// them.
const madeByAnother =
  /^(?:sqlite_|_cf_|(?:chunk|memory|source|skill)_(?:words|stems)_)/u;

const copyOf = async (store: Store): Promise<Copy> =>
  await runInDurableObject(store, (_instance, state) =>
    state.storage.sql
      .exec<{ name: string; sql: string }>(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table'"
      )
      .toArray()
      .filter(({ name }) => !madeByAnother.test(name))
      .map(({ name, sql: created }) => ({
        name,
        rows: state.storage.sql
          .exec<Row>(
            created.startsWith("CREATE VIRTUAL TABLE")
              ? `SELECT rowid AS rowid, * FROM "${name}"`
              : `SELECT * FROM "${name}"`
          )
          .toArray(),
      }))
  );

/**
 * `copy` put back as the store's every row, as a restore of its storage
 * would, the bucket untouched, and the store killed, as a restore restarts
 * it: so a store copied empty holds nothing again, its record of erasures
 * included, and reads its ledger from the bucket as it starts.
 */
const putBack = async (store: Store, copy: Copy): Promise<void> => {
  await runInDurableObject(store, (_instance, state) => {
    const { sql } = state.storage;
    state.storage.transactionSync(() => {
      sql.exec("PRAGMA defer_foreign_keys = ON");
      const triggers = sql
        .exec<{ name: string; sql: string }>(
          "SELECT name, sql FROM sqlite_master WHERE type = 'trigger'"
        )
        .toArray();
      for (const { name } of triggers) {
        sql.exec(`DROP TRIGGER "${name}"`);
      }
      for (const { name } of copy) {
        sql.exec(`DELETE FROM "${name}"`);
      }
      for (const { name, rows } of copy) {
        for (const row of rows) {
          const columns = Object.keys(row);
          sql.exec(
            `INSERT INTO "${name}" (${columns.map((column) => `"${column}"`).join(", ")})
            VALUES (${columns.map(() => "?").join(", ")})`,
            ...Object.values(row)
          );
        }
      }
      for (const { sql: created } of triggers) {
        sql.exec(created);
      }
    });
  });
  try {
    await runInDurableObject(store, (_instance, state) => {
      state.abort("Restored by the test");
    });
  } catch {
    // The kill ends the call it was made in.
  }
};

/** The R2 calls the store makes, passed through to the test's bucket. */
const r2Calls = ["get", "head", "put", "delete", "list"] as const;

/** Waits, polling on this context's own timers, until `done` says so: at most 10 s. */
const until = async (done: () => boolean, what: string): Promise<void> => {
  for (let waited = 0; !done(); waited += 10) {
    if (waited >= 10_000) {
      throw new Error(`Still waiting for ${what} after 10 s`);
    }
    // oxlint-disable-next-line no-await-in-loop -- a poll, bounded above
    await scheduler.wait(10);
  }
};

/**
 * `store`'s bucket swapped for one that holds each read of a key `holds`
 * takes until `release`, and says when one is held (`reached`): so an
 * erasure can land, deterministically, while the store waits for that
 * read. Each side waits on flags in shared memory with its own timers, as
 * a promise resolved from another request's context may never wake the
 * store's.
 */
const holdingBucket = async (
  store: Store,
  holds: (key: string) => boolean,
  call: (typeof r2Calls)[number] = "get"
): Promise<{
  reached: () => Promise<void>;
  release: () => void;
  heal: () => Promise<void>;
}> => {
  const bucket = env.BRAIN_OBJECTS;
  const through = async (name: string, args: unknown[]): Promise<unknown> => {
    const method: unknown = Reflect.get(bucket, name);
    if (typeof method !== "function") {
      throw new TypeError(`R2 has no ${name}`);
    }
    const result: unknown = await Reflect.apply(method, bucket, args);
    return result;
  };
  const flags = { reached: false, released: false };
  const swapped = Object.fromEntries(
    r2Calls.map((name) => [
      name,
      async (...args: unknown[]) => {
        const [key] = args;
        if (name === call && typeof key === "string" && holds(key)) {
          flags.reached = true;
          await until(() => flags.released, "the read's release");
        }
        return await through(name, args);
      },
    ])
  );
  const swap = async (to: unknown): Promise<void> => {
    await runInDurableObject(store, (instance) => {
      const objectEnv: unknown = Reflect.get(instance, "env");
      if (typeof objectEnv !== "object" || objectEnv === null) {
        throw new TypeError("The store has no env");
      }
      Reflect.set(instance, "env", { ...objectEnv, BRAIN_OBJECTS: to });
    });
  };
  await swap(swapped);
  return {
    reached: async () => {
      await until(() => flags.reached, "the read to be held");
    },
    release: () => {
      flags.released = true;
    },
    heal: async () => {
      flags.released = true;
      await swap(bucket);
    },
  };
};

/**
 * `store`'s bucket swapped for one that, at the `nth` call `call` of `key`
 * (before or after it lands), never answers, as a store that stopped there:
 * `reached` says when. The test then stops the store.
 */
const stoppingBucket = async (
  store: Store,
  call: (typeof r2Calls)[number],
  key: string,
  nth: number,
  before: boolean
): Promise<{ reached: () => boolean }> => {
  const flags = { reached: false, seen: 0 };
  const bucket = env.BRAIN_OBJECTS;
  const through = async (name: string, args: unknown[]): Promise<unknown> => {
    const method: unknown = Reflect.get(bucket, name);
    if (typeof method !== "function") {
      throw new TypeError(`R2 has no ${name}`);
    }
    const result: unknown = await Reflect.apply(method, bucket, args);
    return result;
  };
  const stopsHere = async (): Promise<void> => {
    flags.reached = true;
    await until(() => false, "a store that stopped");
  };
  await runInDurableObject(store, (instance) => {
    const objectEnv: unknown = Reflect.get(instance, "env");
    if (typeof objectEnv !== "object" || objectEnv === null) {
      throw new TypeError("The store has no env");
    }
    const swapped = Object.fromEntries(
      r2Calls.map((name) => [
        name,
        async (...args: unknown[]) => {
          const hit = name === call && args[0] === key;
          if (hit) {
            flags.seen += 1;
          }
          const here = hit && flags.seen === nth;
          if (here && before) {
            await stopsHere();
          }
          const result = await through(name, args);
          if (here && !before) {
            await stopsHere();
          }
          return result;
        },
      ])
    );
    Reflect.set(instance, "env", { ...objectEnv, BRAIN_OBJECTS: swapped });
  });
  return { reached: () => flags.reached };
};

/**
 * `store`'s bucket swapped for one whose deletes of keys under `prefix`
 * fail, as R2 erring would: `heal` puts the bucket back.
 */
const failingDeletes = async (
  store: Store,
  prefix: string
): Promise<{ heal: () => Promise<void> }> => {
  const bucket = env.BRAIN_OBJECTS;
  const swap = async (to: unknown): Promise<void> => {
    await runInDurableObject(store, (instance) => {
      const objectEnv: unknown = Reflect.get(instance, "env");
      if (typeof objectEnv !== "object" || objectEnv === null) {
        throw new TypeError("The store has no env");
      }
      Reflect.set(instance, "env", { ...objectEnv, BRAIN_OBJECTS: to });
    });
  };
  await swap(
    Object.fromEntries(
      r2Calls.map((name) => [
        name,
        async (...args: unknown[]) => {
          const [keys] = args;
          const named = Array.isArray(keys) ? keys : [keys];
          if (
            name === "delete" &&
            named.some(
              (key) => typeof key === "string" && key.startsWith(prefix)
            )
          ) {
            throw new Error("R2 failed for the test");
          }
          const method: unknown = Reflect.get(bucket, name);
          if (typeof method !== "function") {
            throw new TypeError(`R2 has no ${name}`);
          }
          const result: unknown = await Reflect.apply(method, bucket, args);
          return result;
        },
      ])
    )
  );
  return {
    heal: async () => {
      await swap(bucket);
    },
  };
};

/** Stops `store`, as a crash or a deploy would. */
const stop = async (store: Store): Promise<void> => {
  try {
    await runInDurableObject(store, (_instance, state) => {
      state.abort("Stopped by the test");
    });
  } catch {
    // The kill ends the call it was made in.
  }
};

/** Ticks the shared store until the restore of `id` is no longer running: at most 10 ticks. */
const restoreSettled = async (id: string) => {
  for (let ticks = 0; ticks < 10; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    await tick(shared());
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    const status = await shared().restoreStatus(id);
    if (status?.state !== "running") {
      return status;
    }
  }
  throw new Error("The restore was still running after 10 ticks");
};

/** Ticks the shared store until its catch-up of quotes is done (catch-up.ts): at most 10 ticks. */
const caughtUp = async (): Promise<void> => {
  for (let ticks = 0; ticks < 10; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    const due = await runInDurableObject(shared(), (_instance, state) =>
      catchUpDue(state.storage.sql)
    );
    if (!due) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    await tick(shared());
  }
  throw new Error("The catch-up of quotes was still due after 10 ticks");
};

/** How many versions the shared store holds. */
const versionsHeld = async (): Promise<number> =>
  await runInDurableObject(
    shared(),
    (_instance, state) =>
      state.storage.sql
        .exec<{ count: number }>(
          "SELECT count(*) AS count FROM source_versions"
        )
        .one().count
  );

/**
 * Starts restoring `id` into the shared store and takes its item off the
 * queue before any part is checked, as an outage or a throw that parks it
 * for good would: then ticks twice, so the tick settles it.
 */
const startedAndStopped = async (id: string): Promise<void> => {
  await shared().startRestore(id, "test");
  await runInDurableObject(shared(), (_instance, state) => {
    state.storage.sql.exec(
      "DELETE FROM work_items WHERE kind = 'brain.restore' AND key = ?",
      `restore:${id}`
    );
  });
  await tick(shared());
  await tick(shared());
};

/**
 * The files of `files` (keys under `exports/<id>/`) the shared store
 * serves, of those a download may ask for.
 */
const servedOf = async (id: string, files: readonly string[]) => {
  const served: string[] = [];
  for (const key of files) {
    const file = key.slice(`exports/${id}/`.length);
    if (!exportFileNameSchema.safeParse(file).success) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one file at a time
    if ((await shared().exportFile({ id, file })) !== null) {
      served.push(file);
    }
  }
  return served;
};

/** A customer entity of an add, under key `c`. */
const customer = (extra: Partial<NewEntity> = {}): NewEntity => ({
  key: "c",
  kind: "customer",
  names: ["Acme"],
  ...extra,
});

/** A memory about `c`, its renewal, resting on `basis`. */
const renewal = (
  value: string,
  basis: NewMemory["basis"],
  extra: Partial<NewMemory> = {}
): NewMemory => ({
  about: "c",
  attribute: "renewal_date",
  value,
  type: "fact",
  statement: `Acme renews in ${value}`,
  speaker: { kind: "system" },
  basis,
  ...extra,
});

/** A writer's own word, as `person`. */
const said = (person: string): Pick<NewMemory, "basis" | "speaker"> => ({
  basis: { kind: "writer", writer: person },
  speaker: { kind: "internal", person },
});

/** A memory about `c`, a system's fact, drawn from version 1 of `source`. */
const drawn = (source: string, statement: string): NewMemory => ({
  about: "c",
  type: "fact",
  statement,
  speaker: { kind: "system" },
  basis: { kind: "source", source, version: 1, quote: "words" },
});

/** A memory about `c`, a system's fact, written by `writer`. */
const writtenBy = (writer: string, statement: string): NewMemory => ({
  about: "c",
  type: "fact",
  statement,
  speaker: { kind: "system" },
  basis: { kind: "writer", writer },
});

/** The text of the object at `key` in the bucket: empty when there is none. */
const textAt = async (key: string): Promise<string> => {
  const object = await env.BRAIN_OBJECTS.get(key);
  return (await object?.text()) ?? "";
};

/**
 * Each part of the done export `id` rewritten by `edit`, its checksum and
 * size in the manifest made to match: what a restore's own checks of a
 * line, past the manifest's, must catch.
 */
const rewriteParts = async (
  id: string,
  edit: (body: string) => string
): Promise<void> => {
  const key = `exports/${id}/manifest.json`;
  const manifest = storeManifestSchema.parse(JSON.parse(await textAt(key)));
  const parts = await Promise.all(
    manifest.parts.map(async (part) => {
      const file = `exports/${id}/${part.file}`;
      const body = edit(await textAt(file));
      await env.BRAIN_OBJECTS.put(file, body);
      return {
        ...part,
        sha256: await sha256(body),
        bytes: new TextEncoder().encode(body).byteLength,
      };
    })
  );
  await env.BRAIN_OBJECTS.put(key, JSON.stringify({ ...manifest, parts }));
};

/** A value of the store's own, read in it. */
const inStore = async <T>(read: (sql: SqlStorage) => T): Promise<T> =>
  await runInDurableObject(shared(), (_instance, state) =>
    read(state.storage.sql)
  );

const latestStamp = async (): Promise<number> =>
  await inStore(
    (sql) =>
      sql
        .exec<{ latest: number }>(
          "SELECT coalesce(max(latest), 0) AS latest FROM memory_stamps"
        )
        .one().latest
  );

const exportFilesLeft = async (id: string): Promise<boolean> => {
  const keys = await keysUnder(`exports/${id}/`);
  return keys.length > 0;
};

describe("exports and restores", () => {
  /** The shared store as it was before any test added to it: empty. */
  let emptyShared: Copy = [];

  beforeAll(async () => {
    emptyShared = await copyOf(shared());
  });

  // Removal can land before a part records its holdings, while its bytes
  // are on their way to the bucket, or while an old link is downloading.
  it.each(["source read", "part write", "download"] as const)(
    "expires a personal export when a held source is removed during a %s",
    async (stage) => {
      const person = unique();
      const store = own(person);
      const source = `test:${unique()}`;
      const text = `Mine alone ${unique()}`;
      await add(store, source, text, alone(person));
      const { id } = await store.startOwnExport({ person, deployment: "test" });
      const file = "part-0000.jsonl";
      if (stage === "download") {
        await tick(store);
        await tick(store);
      }
      const suffix =
        stage === "source read"
          ? `/sources/${await sha256(text)}`
          : `/exports/${id}/${file}`;
      const held = await holdingBucket(
        store,
        (key) => key.endsWith(suffix),
        stage === "part write" ? "put" : "get"
      );
      try {
        const pending =
          stage === "download"
            ? store.ownExportFile({ person, id, file })
            : tick(store);
        await held.reached();
        await store.removeSources({ sources: [source] });
        held.release();
        const result = await pending;
        expect(result).toBe(stage === "download" ? null : undefined);
      } finally {
        await held.heal();
      }
      await expect(store.ownExport({ person })).resolves.toMatchObject({
        id,
        state: "expired",
        files: [],
      });
      await tick(store);
      await tick(store);
      await expect(
        keysUnder(`people/${await sha256(person)}/exports/${id}/`)
      ).resolves.toStrictEqual([]);
    }
  );

  describe("a company's export", () => {
    // What one person alone may read is never in the shared store, whose
    // export this is: it refuses it (personal.test.ts).
    it("holds every version a group may read, with its readers and history, and nothing no one known may read (threats 4, 5)", async () => {
      const teamSource = `test:${unique()}`;
      const removedKey = `test:${unique()}`;
      const nobodys = `test:${unique()}`;
      const instructions = `instructions:${unique()}`;
      const group = `team:${unique()}`;
      await add(shared(), teamSource, "first words", team(group));
      await add(shared(), teamSource, "second words", team(group), "2");
      await add(shared(), nobodys, "nobody's words", { kind: "none" });
      // Removed (removal.ts): held by the version that was current then,
      // marked removed, as its history.
      await add(shared(), removedKey, "kept words", team(group), "1");
      await add(shared(), removedKey, "removed words", team(group), "2");
      await shared().removeSources({ sources: [removedKey] });
      await shared().addInstructions({
        source: instructions,
        change: "1",
        text: "the company's instructions",
        access: team(group),
      });

      const { id } = await shared().startExport("test");
      await expect(settled(shared(), id)).resolves.toMatchObject({
        state: "done",
      });
      const lines = await linesOf(shared(), id);

      expect(
        of(lines, [teamSource, removedKey, nobodys, instructions])
      ).toStrictEqual(
        [
          {
            source: teamSource,
            version: 1,
            current: false,
            removed: false,
            text: "first words",
            access: team(group),
            indexed: true,
            changes: ["1"],
          },
          {
            source: teamSource,
            version: 2,
            current: true,
            removed: false,
            text: "second words",
            access: team(group),
            indexed: true,
            changes: ["2"],
          },
          {
            source: removedKey,
            version: 1,
            current: false,
            removed: false,
            text: "kept words",
            access: team(group),
            indexed: true,
            changes: ["1"],
          },
          {
            source: removedKey,
            version: 2,
            current: false,
            removed: true,
            text: "removed words",
            access: team(group),
            indexed: true,
            changes: ["2"],
          },
          {
            source: instructions,
            version: 1,
            current: true,
            removed: false,
            text: "the company's instructions",
            access: team(group),
            indexed: false,
            changes: ["1"],
          },
        ].toSorted((a, b) =>
          a.source === b.source
            ? a.version - b.version
            : a.source.localeCompare(b.source)
        )
      );
    });

    it("is never in a person's own store, which refuses every export call (threat 4)", async () => {
      const person = unique();
      await add(own(person), `test:${unique()}`, "theirs alone", alone(person));
      const refused = "only the shared store takes this";
      await expect(called(own(person).startExport("test"))).rejects.toThrow(
        refused
      );
      await expect(
        called(own(person).exportStatus({ id: unique() }))
      ).rejects.toThrow(refused);
      await expect(
        called(own(person).startRestore(unique(), "test"))
      ).rejects.toThrow("a restore goes only into the shared store");
    });

    it("is stale only once it holds what was erased: then never served, and its files deleted; an erasure of anything else leaves it be (threats 6, 11)", async () => {
      const kept = `test:${unique()}`;
      const erased = `test:${unique()}`;
      const unrelated = `test:${unique()}`;
      const group = `team:${unique()}`;
      await add(shared(), kept, "kept words", team(group));
      await add(shared(), erased, "erased words", team(group));
      const { id: done } = await shared().startExport("test");
      await settled(shared(), done);
      // Retention erases what the export doesn't hold: it stays.
      await add(shared(), unrelated, "unrelated words", team(group));
      await shared().eraseSource({ source: unrelated, reason: "retention" });
      await tick(shared());
      const afterUnrelated = await shared().exportStatus({
        id: done,
      });
      // Started, not yet written: the erasure lands before its first part,
      // so it never holds what was erased, and carries on.
      const { id: writing } = await shared().startExport("test");

      await shared().eraseSource({ source: erased, reason: "deleted" });

      const doneNow = await shared().exportStatus({ id: done });
      const served = await shared().exportFile({
        id: done,
        file: "manifest.json",
      });
      await settled(shared(), writing);
      const written = of(await linesOf(shared(), writing), [kept, erased]).map(
        ({ source }) => source
      );
      await tick(shared());
      await tick(shared());
      expect({
        afterUnrelated: afterUnrelated?.state,
        doneNow: doneNow?.state,
        served,
        written,
        doneFiles: await keysUnder(`exports/${done}/`),
      }).toStrictEqual({
        afterUnrelated: "done",
        doneNow: "erased",
        served: null,
        written: [kept],
        doneFiles: [],
      });
    });

    it("is replaced, its files deleted, once a newer one is done", async () => {
      await add(
        shared(),
        `test:${unique()}`,
        "words",
        team(`team:${unique()}`)
      );
      const { id: older } = await shared().startExport("test");
      await settled(shared(), older);
      const { id: newer } = await shared().startExport("test");
      await settled(shared(), newer);
      await tick(shared());
      const replaced = await shared().exportStatus({
        id: older,
      });
      const kept = await shared().exportStatus({ id: newer });
      expect({
        replaced: replaced?.state,
        olderFiles: await keysUnder(`exports/${older}/`),
        kept: kept?.state,
      }).toStrictEqual({ replaced: "expired", olderFiles: [], kept: "done" });
    });

    it("is made stale by an erasure that lands while a part's versions are read, before the part is recorded (threat 11)", async () => {
      const source = `test:${unique()}`;
      const text = `read while it is erased ${unique()}`;
      await add(shared(), source, text, team(`team:${unique()}`));
      const { id } = await shared().startExport("test");
      const fileKey = `sources/${await sha256(text)}`;
      const held = await holdingBucket(shared(), (key) => key === fileKey);
      try {
        const ticking = tick(shared());
        await held.reached();
        await shared().eraseSource({ source, reason: "deleted" });
        held.release();
        await ticking;
      } finally {
        await held.heal();
      }
      const status = await shared().exportStatus({ id });
      expect(status?.state).toBe("erased");
    });

    it("serves no file of an export an erasure makes stale while the file is read (threat 11)", async () => {
      const source = `test:${unique()}`;
      await add(
        shared(),
        source,
        "served, then erased",
        team(`team:${unique()}`)
      );
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      const part = `exports/${id}/part-0000.jsonl`;
      const held = await holdingBucket(shared(), (key) => key === part);
      let served: string | null = "";
      try {
        const reading = shared().exportFile({
          id,
          file: "part-0000.jsonl",
        });
        await held.reached();
        await shared().eraseSource({ source, reason: "deleted" });
        held.release();
        served = await reading;
      } finally {
        await held.heal();
      }
      expect(served).toBeNull();
    });

    it("deletes every file of a stale export, a part written while it was being retired among them (threat 9)", async () => {
      const group = `team:${unique()}`;
      const erased = `test:${unique()}`;
      await add(shared(), erased, `first ${unique()}`, team(group));
      for (let index = 0; index < 49; index += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one add at a time
        await add(shared(), `test:${unique()}`, `filler ${index}`, team(group));
      }
      // Its second version is the next part's.
      await add(shared(), erased, `second ${unique()}`, team(group), "2");
      const { id } = await shared().startExport("test");
      const secondPart = `exports/${id}/part-0001.jsonl`;
      const held = await holdingBucket(
        shared(),
        (key) => key === secondPart,
        "put"
      );
      try {
        const ticking = tick(shared());
        await held.reached();
        await shared().eraseSource({ source: erased, reason: "deleted" });
        // Ticks while the part's write is held: the export is retired.
        await tick(shared());
        await tick(shared());
        held.release();
        await ticking;
      } finally {
        await held.heal();
      }
      await tick(shared());
      await tick(shared());
      const status = await shared().exportStatus({ id });
      expect({
        state: status?.state,
        files: await keysUnder(`exports/${id}/`),
      }).toStrictEqual({ state: "erased", files: [] });
    });

    it("keeps the older export when the newer one turns stale as it finishes (threat 6)", async () => {
      const group = `team:${unique()}`;
      await add(shared(), `test:${unique()}`, `kept ${unique()}`, team(group));
      const { id: older } = await shared().startExport("test");
      await settled(shared(), older);
      const erased = `test:${unique()}`;
      await add(shared(), erased, `erased ${unique()}`, team(group));
      const { id: newer } = await shared().startExport("test");
      const manifest = `exports/${newer}/manifest.json`;
      const held = await holdingBucket(
        shared(),
        (key) => key === manifest,
        "put"
      );
      try {
        const ticking = tick(shared());
        await held.reached();
        await shared().eraseSource({ source: erased, reason: "deleted" });
        held.release();
        await ticking;
      } finally {
        await held.heal();
      }
      await tick(shared());
      const olderNow = await shared().exportStatus({
        id: older,
      });
      const newerNow = await shared().exportStatus({
        id: newer,
      });
      expect({ older: olderNow?.state, newer: newerNow?.state }).toStrictEqual({
        older: "done",
        newer: "erased",
      });
    });

    it("leaves no erased version in a done export's files when the store stops between a part's write and its record (threat 9)", async () => {
      const marker = `marker${unique()}`;
      const source = `test:${unique()}`;
      await add(shared(), source, marker, team(`team:${unique()}`));
      const { id } = await shared().startExport("test");
      const partKey = `exports/${id}/part-0000.jsonl`;
      const flags = { landed: false };
      const bucket = env.BRAIN_OBJECTS;
      const through = async (
        name: string,
        args: unknown[]
      ): Promise<unknown> => {
        const method: unknown = Reflect.get(bucket, name);
        if (typeof method !== "function") {
          throw new TypeError(`R2 has no ${name}`);
        }
        const result: unknown = await Reflect.apply(method, bucket, args);
        return result;
      };
      // The part lands, then the store stops before it records it.
      await runInDurableObject(shared(), (instance) => {
        const objectEnv: unknown = Reflect.get(instance, "env");
        if (typeof objectEnv !== "object" || objectEnv === null) {
          throw new TypeError("The store has no env");
        }
        const swapped = Object.fromEntries(
          r2Calls.map((name) => [
            name,
            async (...args: unknown[]) => {
              const result = await through(name, args);
              if (name === "put" && args[0] === partKey) {
                flags.landed = true;
                await until(() => false, "a store that stopped");
              }
              return result;
            },
          ])
        );
        Reflect.set(instance, "env", { ...objectEnv, BRAIN_OBJECTS: swapped });
      });
      const ticking = called(tick(shared())).catch(() => {});
      await until(() => flags.landed, "the part to land");
      try {
        await runInDurableObject(shared(), (_instance, state) => {
          state.abort("Stopped between the part and its record");
        });
      } catch {
        // The kill ends the call it was made in.
      }
      await ticking;
      await shared().eraseSource({ source, reason: "deleted" });
      await settled(shared(), id);
      for (let ticks = 0; ticks < 4; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await tick(shared());
      }
      const leaked: string[] = [];
      for (const key of await keysUnder(`exports/${id}/`)) {
        // oxlint-disable-next-line no-await-in-loop -- one file at a time
        const object = await bucket.get(key);
        // oxlint-disable-next-line no-await-in-loop -- one file at a time
        const body = (await object?.text()) ?? "";
        if (body.includes(marker)) {
          leaked.push(key);
        }
      }
      expect(leaked).toStrictEqual([]);
    });

    it("goes on after the store restarts", async () => {
      const source = `test:${unique()}`;
      await add(shared(), source, "words to keep", team(`team:${unique()}`));
      const { id } = await shared().startExport("test");
      try {
        await runInDurableObject(shared(), (_instance, state) => {
          state.abort("Killed by the test");
        });
      } catch {
        // The kill ends the call it was made in.
      }
      await expect(settled(shared(), id)).resolves.toMatchObject({
        state: "done",
      });
      expect(
        of(await linesOf(shared(), id), [source]).map(({ text }) => text)
      ).toStrictEqual(["words to keep"]);
    });
  });

  describe("a restore of a company export", () => {
    it("brings it back into an empty store as it was, leaving out what the ledger names (threats 7, 9)", async () => {
      const group = `team:${unique()}`;
      const kept = `test:${unique()}`;
      const erased = `test:${unique()}`;
      const nobodys = `test:${unique()}`;
      await add(shared(), kept, "kept, first", team(group));
      await add(shared(), kept, "kept, second", team(group), "2");
      await add(shared(), erased, "erased words", team(group));
      await add(shared(), nobodys, "nobody's words", { kind: "none" });
      const { id } = await shared().startExport("test");
      await settled(shared(), id);

      // The store's storage lost, its bucket kept: its export's record gone.
      // A source is erased after the export was made, by the ledger alone.
      await putBack(shared(), emptyShared);
      await shared().eraseSource({ source: erased, reason: "deleted" });
      await expect(shared().startRestore(id, "test")).resolves.toMatchObject({
        state: "running",
      });
      // Killed before it ran: it goes on as the store starts again.
      try {
        await runInDurableObject(shared(), (_instance, state) => {
          state.abort("Killed by the test");
        });
      } catch {
        // The kill ends the call it was made in.
      }
      for (let ticks = 0; ticks < 10; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await tick(shared());
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        const status = await shared().restoreStatus(id);
        if (status?.state !== "running") {
          break;
        }
      }
      await expect(shared().restoreStatus(id)).resolves.toMatchObject({
        state: "done",
      });

      const reader = readerOf(unique(), [group]);
      const read = async (source: string, version: number) => {
        const found = await shared().readVersion({ source, version, reader });
        return found?.text ?? null;
      };
      const current = await shared().readCurrent({
        sources: [kept, erased],
        reader,
      });
      const recalled = await shared().recall({
        question: "kept second erased",
        budget: { tokens: 2000 },
        reader,
      });
      const nobodysRead = await shared().readCurrent({
        sources: [nobodys],
        reader: readerOf(unique(), [group]),
      });
      expect({
        first: await read(kept, 1),
        second: await read(kept, 2),
        erased: await read(erased, 1),
        current: current.map(({ text }) => text),
        found: recalled.items.map(({ source }) => source),
        // Nobody's stays nobody's.
        nobodys: nobodysRead.length,
      }).toStrictEqual({
        first: "kept, first",
        second: "kept, second",
        erased: null,
        current: ["kept, second"],
        found: [kept],
        nobodys: 0,
      });
      // A producer's retry of a change made before answers with its version.
      await expect(
        shared().addSource({
          source: kept,
          change: "1",
          text: "kept, first",
          access: team(group),
        })
      ).resolves.toStrictEqual({ source: kept, version: 1 });
      // A restore goes only into a store that holds nothing.
      await expect(
        called(shared().startRestore(unique(), "test"))
      ).rejects.toThrow("a store that holds nothing");
    });

    it("fails on a damaged part and writes nothing of it (threat 8)", async () => {
      await add(
        shared(),
        `test:${unique()}`,
        "words",
        team(`team:${unique()}`)
      );
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      const part = `exports/${id}/part-0000.jsonl`;
      const object = await env.BRAIN_OBJECTS.get(part);
      const body = (await object?.text()) ?? "";
      await env.BRAIN_OBJECTS.put(part, body.replace("words", "wordz"));

      await putBack(shared(), emptyShared);
      await shared().startRestore(id, "test");
      await tick(shared());

      await expect(shared().restoreStatus(id)).resolves.toMatchObject({
        state: "failed",
        restored: 0,
      });
      await expect(
        runInDurableObject(
          shared(),
          (_instance, state) =>
            state.storage.sql
              .exec<{ count: number }>(
                "SELECT count(*) AS count FROM source_versions"
              )
              .one().count
        )
      ).resolves.toBe(0);
    });

    it("refuses every add while it runs, and never moves a current pointer back", async () => {
      const group = `team:${unique()}`;
      const source = `test:${unique()}`;
      await add(shared(), source, "wide, first", team(group));
      await add(shared(), source, "wide, second", team(group), "2");
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      await putBack(shared(), emptyShared);
      await shared().startRestore(id, "test");

      // An add lands while the restore runs: it changes the source's readers.
      await expect(
        called(
          shared().addSource({
            source,
            change: "3",
            text: "narrowed",
            access: team(`team:${unique()}`),
          })
        )
      ).rejects.toThrow("restoring an export");
      await tick(shared());

      const restored = await shared().restoreStatus(id);
      const current = await shared().readCurrent({
        sources: [source],
        reader: readerOf(unique(), [group]),
      });
      expect({
        state: restored?.state,
        current: current.map(({ text }) => text),
      }).toStrictEqual({ state: "done", current: ["wide, second"] });
      // Once it is done, adds are taken again.
      await expect(
        shared().addSource({
          source,
          change: "3",
          text: "narrowed",
          access: team(group),
        })
      ).resolves.toStrictEqual({ source, version: 3 });
    });

    it("deletes the files of an export the store lost its record of, once the ledger names a version they hold", async () => {
      const source = `test:${unique()}`;
      await add(shared(), source, "to be erased", team(`team:${unique()}`));
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      await expect(keysUnder(`exports/${id}/`)).resolves.not.toStrictEqual([]);

      await putBack(shared(), emptyShared);
      await shared().eraseSource({ source, reason: "deleted" });
      await tick(shared());
      await tick(shared());

      await expect(keysUnder(`exports/${id}/`)).resolves.toStrictEqual([]);
    });

    it("checks every part before it writes any, keeps parts within their byte budget, and gives up a restore whose check found a damaged part", async () => {
      const group = `team:${unique()}`;
      // Five versions of some 0.9 MB of text in three bytes a character:
      // more than a part's budget of encoded bytes.
      const large = Array.from({ length: 5 }, () => `test:${unique()}`);
      for (const [index, source] of large.entries()) {
        // oxlint-disable-next-line no-await-in-loop -- one large add at a time
        await add(
          shared(),
          source,
          `${index} ${"漢字 ".repeat(130_000)}`,
          team(group)
        );
      }
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      const manifestText = await shared().exportFile({
        id,
        file: "manifest.json",
      });
      const manifest = manifestSchema.parse(JSON.parse(manifestText ?? "{}"));
      expect({
        several: manifest.parts.length > 1,
        withinBudget: manifest.parts.every(
          ({ bytes }) => bytes <= exportPartBytes
        ),
      }).toStrictEqual({ several: true, withinBudget: true });

      // The last part damaged: the check finds it before anything is written.
      const lastPart = `exports/${id}/${manifest.parts.at(-1)?.file ?? ""}`;
      const object = await env.BRAIN_OBJECTS.get(lastPart);
      const body = (await object?.text()) ?? "";
      await env.BRAIN_OBJECTS.put(lastPart, body.replace("字", "子"));
      await putBack(shared(), emptyShared);
      await shared().startRestore(id, "test");
      for (let ticks = 0; ticks < 3; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await tick(shared());
      }
      // Damaged before its check ended: the restore is given up, its
      // export's files go, and it can't be started again.
      const status = await shared().restoreStatus(id);
      const held = await versionsHeld();
      const files = await keysUnder(`exports/${id}/`);
      await expect(called(shared().startRestore(id, "test"))).rejects.toThrow(
        "given up"
      );
      expect({ status, held, files }).toStrictEqual({
        status: { export: id, state: "abandoned", restored: 0 },
        held: 0,
        files: [],
      });
    });

    it("settles an export whose item of the queue is gone as failed, and deletes its files", async () => {
      await add(
        shared(),
        `test:${unique()}`,
        "words",
        team(`team:${unique()}`)
      );
      const { id } = await shared().startExport("test");
      await runInDurableObject(shared(), (_instance, state) => {
        state.storage.sql.exec(
          "DELETE FROM work_items WHERE kind = 'brain.export' AND key = ?",
          `export:${id}`
        );
      });
      await tick(shared());
      await tick(shared());

      expect({
        status: await shared().exportStatus({ id }),
        files: await keysUnder(`exports/${id}/`),
      }).toStrictEqual({
        status: { id, state: "failed", versions: 0, files: [] },
        files: [],
      });
      // The next one is not held up.
      const { id: next } = await shared().startExport("test");
      expect(next).not.toBe(id);
      await settled(shared(), next);
    });

    it("refuses another deployment's export", async () => {
      await add(
        shared(),
        `test:${unique()}`,
        "words",
        team(`team:${unique()}`)
      );
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      await putBack(shared(), emptyShared);

      await expect(
        called(shared().startRestore(id, "elsewhere"))
      ).rejects.toThrow("no whole company export of this deployment");
    });

    it("after a storage loss, deletes an export holding what was erased, and keeps and restores one that holds nothing erased", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const kept = `test:${unique()}`;
      const gone = `test:${unique()}`;
      await add(shared(), kept, "kept words", team(group));
      await add(shared(), gone, "gone words", team(group));
      const { id: before } = await shared().startExport("test");
      await settled(shared(), before);
      await shared().eraseSource({ source: gone, reason: "deleted" });
      await tick(shared());
      const { id: after } = await shared().startExport("test");
      await settled(shared(), after);
      // Retention erases a source the export after doesn't hold.
      const later = `test:${unique()}`;
      await add(shared(), later, "added after it", team(group));
      await shared().eraseSource({ source: later, reason: "retention" });

      await putBack(shared(), emptyShared);
      for (let ticks = 0; ticks < 3; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await tick(shared());
      }
      const afterKeys = await keysUnder(`exports/${after}/`);
      await shared().startRestore(after, "test");
      const status = await restoreSettled(after);
      const current = await shared().readCurrent({
        sources: [kept, gone],
        reader: readerOf(unique(), [group]),
      });
      expect({
        beforeKeys: await keysUnder(`exports/${before}/`),
        afterKept: afterKeys.length > 0,
        status: status?.state,
        current: current.map(({ text }) => text),
      }).toStrictEqual({
        beforeKeys: [],
        afterKept: true,
        status: "done",
        current: ["kept words"],
      });
    });

    it("closes again after a restore a key removed before any version was added under it, and one removed with its history, and leaves one erased since to the ledger", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const [before, after, erased] = [
        `test:${unique()}`,
        `test:${unique()}`,
        `test:${unique()}`,
      ];
      // Removed before its first add landed: a mark with no version.
      await shared().removeSources({ sources: [before] });
      // Removed with its history: a version marked removed.
      await add(shared(), after, "kept words", team(group));
      await shared().removeSources({ sources: [after] });
      // Removed before any add, then erased: the erasure closes it alone.
      await shared().removeSources({ sources: [erased] });
      await shared().eraseSource({ source: erased, reason: "deleted" });
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      // The keys its removal lines name, read from its parts as downloaded.
      const manifest = z
        .looseObject({ parts: z.array(z.looseObject({ file: z.string() })) })
        .parse(
          JSON.parse(
            (await shared().exportFile({ id, file: "manifest.json" })) ?? ""
          )
        );
      const bodies = await Promise.all(
        manifest.parts.map(
          async ({ file }) => (await shared().exportFile({ id, file })) ?? ""
        )
      );
      const removalLines = bodies
        .flatMap((body) => body.trimEnd().split("\n"))
        .map((line) =>
          z.looseObject({ kind: z.string().optional() }).parse(JSON.parse(line))
        )
        .filter(({ kind }) => kind === "removal");
      await putBack(shared(), emptyShared);
      await shared().startRestore(id, "test");
      const done = await restoreSettled(id);
      const added = async (source: string) => {
        try {
          await shared().addSource({
            source,
            change: unique(),
            text: "new words",
            access: team(group),
          });
          return "added";
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      };

      expect({
        done: done?.state,
        keys: await Promise.all(
          [before, after].map(async (key) => await shared().keyState(key))
        ),
        adds: await Promise.all([before, after].map(added)),
        // The erasure was in the ledger the restored store replays.
        erasedKey: await shared().keyState(erased),
        // The key removed before any version; the other is marked on its
        // version's line; the erased one is in no line at all.
        removalLines,
      }).toStrictEqual({
        done: "done",
        keys: ["held", "held"],
        adds: [removedSource, removedSource],
        erasedKey: "erased",
        removalLines: [{ kind: "removal", source: before }],
      });
    });

    it("is erased once the ledger erases a key it holds as removed before any version, its files deleted", async () => {
      await putBack(shared(), emptyShared);
      const removed = `test:${unique()}`;
      await shared().removeSources({ sources: [removed] });
      const { id } = await shared().startExport("test");
      const written = await settled(shared(), id);
      await shared().eraseSource({ source: removed, reason: "deleted" });
      const erased = await shared().exportStatus({ id });
      await tick(shared());
      await tick(shared());

      expect({
        written: written?.state,
        erased: erased?.state,
        files: await keysUnder(`exports/${id}/`),
      }).toStrictEqual({ written: "done", erased: "erased", files: [] });
    });

    it("restores when each version's text was read, so no earlier read replaces it after a restore; a version that never said restores with none", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const [saidRead, unsaid] = [`test:${unique()}`, `test:${unique()}`];
      await shared().addSource({
        source: saidRead,
        change: "1",
        text: "read at two",
        access: team(group),
        readAt: 2000,
      });
      await add(shared(), unsaid, "read whenever", team(group));
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      await putBack(shared(), emptyShared);
      await shared().startRestore(id, "test");
      const done = await restoreSettled(id);

      const earlierRead = async (source: string) =>
        await shared().addSource({
          source,
          change: "2",
          text: "read at one",
          access: team(group),
          readAt: 1000,
        });
      const earlier = await earlierRead(saidRead);
      const unsaidEarlier = await earlierRead(unsaid);
      expect({
        done: done?.state,
        earlier: { version: earlier.version, newer: earlier.newer },
        unsaidEarlier: {
          version: unsaidEarlier.version,
          newer: unsaidEarlier.newer,
        },
      }).toStrictEqual({
        done: "done",
        earlier: { version: 1, newer: true },
        unsaidEarlier: { version: 2, newer: undefined },
      });
    });

    it("starts a failed restore again from the same export, whatever erasure landed meanwhile, and counts the whole restore", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const sources = Array.from({ length: 60 }, () => `test:${unique()}`);
      for (const source of sources) {
        // oxlint-disable-next-line no-await-in-loop -- one add at a time
        await add(shared(), source, `words of ${source}`, team(group));
      }
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      await putBack(shared(), emptyShared);
      await shared().startRestore(id, "test");
      // An unrelated erasure lands while it runs.
      await shared().eraseSource({
        source: `test:${unique()}`,
        reason: "retention",
      });
      // Checked whole; then the second part is lost before it is written.
      await runInDurableObject(shared(), (_instance, state) => {
        state.storage.sql.exec(
          "UPDATE restores SET checked = 2 WHERE export = ?",
          id
        );
      });
      const lost = `exports/${id}/part-0001.jsonl`;
      const object = await env.BRAIN_OBJECTS.get(lost);
      const body = (await object?.text()) ?? "";
      await env.BRAIN_OBJECTS.delete(lost);
      const failed = await restoreSettled(id);
      const filesKept = await keysUnder(`exports/${id}/`);

      await env.BRAIN_OBJECTS.put(lost, body);
      const again = await shared().startRestore(id, "test");
      const done = await restoreSettled(id);
      expect({
        failed: failed?.state,
        filesKept: filesKept.length,
        again: again.state,
        done: done?.state,
        restored: done?.restored,
        held: await versionsHeld(),
      }).toStrictEqual({
        failed: "failed",
        // Its manifest, each part's holdings and the part not lost.
        filesKept: 4,
        again: "running",
        done: "done",
        restored: 60,
        held: 60,
      });
    });

    it("exports and restores the company's own skills, never the host's built-ins, and refuses an export while it runs", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      await add(shared(), `test:${unique()}`, "a document", team(group));
      // The company's own skill, kept whole; and one the host ships, which
      // each release adds again, so no export holds it.
      await shared().addInstructions({
        source: "skill:company:budget",
        change: "1",
        text: "---\nname: budget\ndescription: Project quarterly spending.\n---\nReview.",
        access: team(group),
      });
      await shared().addInstructions({
        source: `skill:bundled:${unique()}`,
        change: "1",
        text: "a skill the host ships",
        access: team(group),
      });
      // A skill's key is never a document's.
      await expect(
        called(
          add(shared(), `skill:company:${unique()}`, "a skill", team(group))
        )
      ).rejects.toThrow("added with addInstructions");
      const { id } = await shared().startExport("test");
      const exported = await settled(shared(), id);
      await putBack(shared(), emptyShared);
      await shared().startRestore(id, "test");
      await expect(called(shared().startExport("test"))).rejects.toThrow(
        "restoring an export"
      );
      const status = await restoreSettled(id);
      const restored = await shared().selectSkillCards({
        held: [],
        overrides: [],
        shipped: [],
        reader: readerOf(unique(), [group]),
        prefixes: ["skill:"],
        task: "spending",
      });
      expect(
        restored.skills
          .filter((card) => card.score > 0)
          .map((card) => card.title)
      ).toStrictEqual(["budget"]);
      expect({
        exported: exported?.versions,
        restore: status?.state,
        held: await versionsHeld(),
      }).toStrictEqual({ exported: 2, restore: "done", held: 2 });
    });

    it("restores an emptied instruction file and skill as they were, each by the rule its add took it by", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const instructions = `instructions:${unique()}`;
      const skill = `skill:company:${unique()}`;
      // An emptied file is a version of its own: whitespace alone, or nothing.
      for (const [source, text] of [
        [instructions, "the company's instructions"],
        [instructions, " \n\t"],
        [skill, ""],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one version at a time
        await shared().addInstructions({
          source,
          change: unique(),
          text,
          access: team(group),
        });
      }
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      await putBack(shared(), emptyShared);

      await shared().startRestore(id, "test");
      const status = await restoreSettled(id);
      const reader = readerOf(unique(), [group]);
      const first = await shared().readVersion({
        source: instructions,
        version: 1,
        reader,
      });
      const current = await shared().readCurrent({
        sources: [instructions, skill],
        reader,
      });
      expect({
        status: status?.state,
        first: first?.text,
        current: current.map(({ source, text }) => ({ source, text })),
      }).toStrictEqual({
        status: "done",
        first: "the company's instructions",
        current: [
          { source: instructions, text: " \n\t" },
          { source: skill, text: "" },
        ],
      });
    });

    it.each(["oversized text", "an evidence week"])(
      "rejects an instruction file with %s and restores nothing (threat 8)",
      async (invalid) => {
        await putBack(shared(), emptyShared);
        const marker = unique();
        await shared().addInstructions({
          source: `instructions:${unique()}`,
          change: "1",
          text: marker,
          access: team(`team:${unique()}`),
        });
        const { id } = await shared().startExport("test");
        await settled(shared(), id);
        // Within what a document's text may be, past an instruction file's.
        await rewriteParts(id, (body) =>
          invalid === "oversized text"
            ? body.replace(marker, "x".repeat(instructionsMaxLength + 1))
            : body.replace('"evidenceWeek":null', '"evidenceWeek":"2026-W12"')
        );
        await putBack(shared(), emptyShared);
        await shared().startRestore(id, "test");
        const restore = await restoreSettled(id);

        expect({
          state: restore?.state,
          held: await versionsHeld(),
        }).toStrictEqual({ state: "failed", held: 0 });
      }
    );

    it("restores into a store that holds only built-in skills, which stay", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const document = `test:${unique()}`;
      await add(shared(), document, "a document", team(group));
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      await putBack(shared(), emptyShared);
      // A release installs built-in skills into the fresh store first.
      const skill = `skill:bundled:${unique()}`;
      await shared().addInstructions({
        source: skill,
        change: "1",
        text: "a skill the host ships",
        access: team(group),
      });

      await shared().startRestore(id, "test");
      const status = await restoreSettled(id);
      const current = await shared().readCurrent({
        sources: [document, skill],
        reader: readerOf(unique(), [group]),
      });
      expect({
        status: status?.state,
        current: current.map(({ text }) => text),
      }).toStrictEqual({
        status: "done",
        current: ["a document", "a skill the host ships"],
      });
    });

    it("keeps a sweep's pass going when an erasure lands during it, and checks that erasure against every export, those it passed too (threat 6)", async () => {
      await putBack(shared(), emptyShared);
      const source = `test:${unique()}`;
      await add(
        shared(),
        source,
        `swept ${unique()}`,
        team(`team:${unique()}`)
      );
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      const bucket = env.BRAIN_OBJECTS;
      const files = await keysUnder(`exports/${id}/`);
      // Copies of it the store will have no record of, around it in order.
      const ids = [id];
      for (let copy = 0; copy < 25; copy += 1) {
        const other = crypto.randomUUID();
        ids.push(other);
        for (const key of files) {
          // oxlint-disable-next-line no-await-in-loop -- one file at a time
          const object = await bucket.get(key);
          // oxlint-disable-next-line no-await-in-loop -- one file at a time
          const body = (await object?.text()) ?? "";
          // oxlint-disable-next-line no-await-in-loop -- one file at a time
          await bucket.put(key.replace(id, other), body);
        }
      }
      ids.sort();
      await putBack(shared(), emptyShared);
      // An unrelated erasure starts a sweep.
      const unrelated = `test:${unique()}`;
      await add(shared(), unrelated, "unrelated", team(`team:${unique()}`));
      await shared().eraseSource({ source: unrelated, reason: "deleted" });
      const heldKey = `exports/${ids[2] ?? ""}/part-0000.holds.json`;
      const held = await holdingBucket(shared(), (key) => key === heldKey);
      let place: string | null = null;
      try {
        const ticking = tick(shared());
        await held.reached();
        // The source every copy holds is erased while the sweep is past
        // the first ones.
        await shared().eraseSource({ source, reason: "deleted" });
        await tick(shared());
        // The pass the erasure landed in keeps its place: it is not
        // started over from the first key.
        place = await runInDurableObject(
          shared(),
          (_instance, state) =>
            state.storage.sql
              .exec<{ cursor: string | null }>(
                "SELECT cursor FROM export_sweep WHERE id = 1"
              )
              .one().cursor
        );
        held.release();
        await ticking;
      } finally {
        await held.heal();
      }
      for (let ticks = 0; ticks < 30; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await tick(shared());
      }
      const left: string[] = [];
      for (const each of ids) {
        // oxlint-disable-next-line no-await-in-loop -- one export at a time
        const keys = await keysUnder(`exports/${each}/`);
        if (keys.length > 0) {
          left.push(each);
        }
      }
      expect({
        place: place?.slice(0, 44) ?? null,
        left,
      }).toStrictEqual({ place: heldKey.slice(0, 44), left: [] });
    });

    it("serves no file of an export a restore adopted until it has checked what every part holds, and drops it once the ledger names any (threats 6, 7)", async () => {
      await putBack(shared(), emptyShared);
      const marker = `marker${unique()}`;
      const source = `test:${unique()}`;
      await add(shared(), source, marker, team(`team:${unique()}`));
      await add(shared(), `test:${unique()}`, "kept", team(`team:${unique()}`));
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      // The store's storage lost; a source the export holds erased; the
      // restore adopts the export, and the store stops before it checks.
      await putBack(shared(), emptyShared);
      await shared().eraseSource({ source, reason: "deleted" });
      await shared().startRestore(id, "test");
      await stop(shared());
      const served = await Promise.all(
        ["manifest.json", "part-0000.jsonl"].map(
          async (file) => await shared().exportFile({ id, file })
        )
      );
      const status = await shared().exportStatus({ id });
      await restoreSettled(id);
      await tick(shared());
      await tick(shared());
      expect({
        served,
        state: status?.state,
        files: await keysUnder(`exports/${id}/`),
      }).toStrictEqual({ served: [null, null], state: "restoring", files: [] });
    });

    it("names parts past 9,999 as the writer does, and every rule that reads a part's name takes them (threat 8)", async () => {
      const part = {
        file: "part-10000.jsonl",
        sha256: "0".repeat(64),
        versions: 1,
        memories: 0,
        bytes: 1,
      };
      const manifest = storeManifestSchema.safeParse({
        format: exportFormat,
        id: crypto.randomUUID(),
        deployment: "test",
        scope: "company",
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        versions: 1,
        memories: 0,
        stamp: 0,
        parts: [part],
      });
      expect({
        name: exportFileNameSchema.safeParse("part-10000.jsonl").success,
        // Only the writer's own form: no other spelling of the same part.
        padded: exportFileNameSchema.safeParse("part-00001.jsonl").success,
        short: exportFileNameSchema.safeParse("part-1.jsonl").success,
        manifest: manifest.success,
        // Asked of the store, a five-digit name is a file it may serve.
        served: await shared().exportFile({
          id: crypto.randomUUID(),
          file: "part-10000.jsonl",
        }),
      }).toStrictEqual({
        name: true,
        padded: false,
        short: false,
        manifest: true,
        served: null,
      });
    });

    it("never serves an adopted export with a damaged part and no holdings beside it, and deletes its files (threats 6, 8)", async () => {
      await putBack(shared(), emptyShared);
      const marker = `marker${unique()}`;
      const source = `test:${unique()}`;
      await add(shared(), source, marker, team(`team:${unique()}`));
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      await putBack(shared(), emptyShared);
      // A part damaged, and its holdings gone: nothing says what it holds.
      const partKey = `exports/${id}/part-0000.jsonl`;
      const object = await env.BRAIN_OBJECTS.get(partKey);
      const body = (await object?.text()) ?? "";
      await env.BRAIN_OBJECTS.put(partKey, `${body}\n`);
      await env.BRAIN_OBJECTS.delete(`exports/${id}/part-0000.holds.json`);
      await shared().startRestore(id, "test");
      await restoreSettled(id);
      await shared().eraseSource({ source, reason: "deleted" });
      await tick(shared());
      await tick(shared());
      const served = await shared().exportFile({ id, file: "part-0000.jsonl" });
      const holding: string[] = [];
      for (const key of await keysUnder(`exports/${id}/`)) {
        // oxlint-disable-next-line no-await-in-loop -- one file at a time
        const file = await env.BRAIN_OBJECTS.get(key);
        // oxlint-disable-next-line no-await-in-loop -- one file at a time
        const text = (await file?.text()) ?? "";
        if (text.includes(marker)) {
          holding.push(key);
        }
      }
      expect({ served, holding }).toStrictEqual({ served: null, holding: [] });
    });

    it("makes an adopted export of no parts done once its restore is done", async () => {
      await putBack(shared(), emptyShared);
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      await putBack(shared(), emptyShared);
      await shared().startRestore(id, "test");
      const restore = await restoreSettled(id);
      const status = await shared().exportStatus({ id });
      expect({ restore: restore?.state, export: status?.state }).toStrictEqual({
        restore: "done",
        export: "done",
      });
    });

    it("keeps an adopted export whose restore stopped before its check ended, serving none of it, and restores it when started again (threat 9)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const sources = [`test:${unique()}`, `test:${unique()}`];
      for (const source of sources) {
        // oxlint-disable-next-line no-await-in-loop -- one source at a time
        await add(shared(), source, `kept ${unique()}`, team(group));
      }
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      const files = await keysUnder(`exports/${id}/`);
      await putBack(shared(), emptyShared);
      await startedAndStopped(id);
      const served = await servedOf(id, files);
      const kept = await keysUnder(`exports/${id}/`);
      const stopped = await shared().restoreStatus(id);
      await shared().startRestore(id, "test");
      const again = await restoreSettled(id);
      const status = await shared().exportStatus({ id });
      expect({
        kept,
        served,
        stopped: stopped?.state,
        again: again?.state,
        restored: again?.restored,
        export: status?.state,
      }).toStrictEqual({
        kept: files,
        served: [],
        stopped: "failed",
        again: "done",
        restored: 2,
        export: "done",
      });
    });

    // GRA-1979: an erasure of what it holds leaves it to start again.
    it.each([
      ["a source's erasure", "source"],
      ["an App's data reset", "writer"],
    ] as const)(
      "keeps an adopted export handed back by a stopped check through %s naming what it holds, while its restore can start again; started again it leaves that out, and the export goes once the restore is through (threats 6, 9)",
      async (_case, erasure) => {
        await putBack(shared(), emptyShared);
        const group = `team:${unique()}`;
        const reader = readerOf(`person:${unique()}`, [group]);
        const source = `test:${unique()}`;
        const keptSource = `test:${unique()}`;
        const writer = `app:${unique()}`;
        await add(shared(), source, `erased ${unique()}`, team(group));
        await add(shared(), keptSource, "words", team(group));
        const made = await shared().addMemories({
          change: unique(),
          access: team(group),
          entities: [customer()],
          memories: [
            drawn(keptSource, "Acme has words"),
            writtenBy(writer, "Acme goes"),
          ],
        });
        const { id } = await shared().startExport("test");
        await settled(shared(), id);
        const files = await keysUnder(`exports/${id}/`);
        await putBack(shared(), emptyShared);
        await startedAndStopped(id);
        await (erasure === "source"
          ? shared().eraseSource({ source, reason: "deleted" })
          : shared().eraseWriter({
              writer,
              reason: "deleted",
              change: unique(),
            }));
        for (let ticks = 0; ticks < 4; ticks += 1) {
          // oxlint-disable-next-line no-await-in-loop -- a tick at a time
          await tick(shared());
        }
        const stopped = await shared().restoreStatus(id);
        const kept = await keysUnder(`exports/${id}/`);
        const again = await called(shared().startRestore(id, "test"))
          .then(({ state }) => state)
          .catch((error: unknown) =>
            error instanceof Error ? error.message : ""
          );
        const done = await restoreSettled(id);
        const { memories } = await shared().readMemories({
          entity: made.entities.c ?? "",
          reader,
        });
        const sources = await Promise.all(
          [source, keptSource].map(
            async (key) =>
              (await shared().readVersion({
                source: key,
                version: 1,
                reader,
              })) !== null
          )
        );
        await tick(shared());
        await tick(shared());

        expect({
          stopped: stopped?.state,
          kept,
          again,
          done: done?.state,
          memories: memories.map(({ statement }) => statement).toSorted(),
          sources,
          after: await keysUnder(`exports/${id}/`),
        }).toStrictEqual({
          stopped: "failed",
          kept: files,
          again: "running",
          done: "done",
          memories:
            erasure === "source"
              ? ["Acme goes", "Acme has words"]
              : ["Acme has words"],
          sources: [erasure !== "source", true],
          after: [],
        });
      }
    );

    it("holds no file past the parts its manifest names once a restore adopts it (threats 6, 8)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const sources = Array.from({ length: 60 }, () => `test:${unique()}`);
      for (const source of sources) {
        // oxlint-disable-next-line no-await-in-loop -- one source at a time
        await add(shared(), source, `words ${source}`, team(group));
      }
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      // A manifest naming only the first part: the second's files are
      // never checked, so nothing records what they hold.
      const manifestKey = `exports/${id}/manifest.json`;
      const manifestFile = await env.BRAIN_OBJECTS.get(manifestKey);
      const manifest = storeManifestSchema.parse(
        JSON.parse((await manifestFile?.text()) ?? "")
      );
      const [first] = manifest.parts;
      if (first === undefined || manifest.parts.length < 2) {
        throw new Error("The export has fewer than two parts");
      }
      const second = await env.BRAIN_OBJECTS.get(
        `exports/${id}/part-0001.jsonl`
      );
      const unnamed = lineSchema.parse(
        JSON.parse(((await second?.text()) ?? "").split("\n")[0] ?? "")
      ).source;
      await env.BRAIN_OBJECTS.put(
        manifestKey,
        JSON.stringify({
          ...manifest,
          versions: first.versions,
          parts: [first],
        })
      );
      await putBack(shared(), emptyShared);
      await shared().startRestore(id, "test");
      await restoreSettled(id);
      // Every file the manifest names is still there: only those past it went.
      const adopted = await keysUnder(`exports/${id}/`);
      await shared().eraseSource({ source: unnamed, reason: "deleted" });
      await tick(shared());
      await tick(shared());
      const holding: string[] = [];
      for (const key of await keysUnder(`exports/${id}/`)) {
        // oxlint-disable-next-line no-await-in-loop -- one file at a time
        const file = await env.BRAIN_OBJECTS.get(key);
        // oxlint-disable-next-line no-await-in-loop -- one file at a time
        if (((await file?.text()) ?? "").includes(`words ${unnamed}`)) {
          holding.push(key);
        }
      }
      expect({ adopted, holding }).toStrictEqual({
        adopted: [
          `exports/${id}/manifest.json`,
          `exports/${id}/part-0000.holds.json`,
          `exports/${id}/part-0000.jsonl`,
        ],
        holding: [],
      });
    });

    it("keeps the files of an export whose deletion was queued before a restore adopted it, once its check stopped, when that deletion is tried again (threats 6, 9)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const reader = readerOf(`person:${unique()}`, [group]);
      const erased = `test:${unique()}`;
      const kept = `test:${unique()}`;
      await add(shared(), erased, `erased ${unique()}`, team(group));
      await add(shared(), kept, "words", team(group));
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      const files = await keysUnder(`exports/${id}/`);
      // The storage lost, the source erased: the sweep puts the deletion
      // of the export's files on the queue, and R2 fails it.
      await putBack(shared(), emptyShared);
      const failing = await failingDeletes(shared(), `exports/${id}/`);
      await shared().eraseSource({ source: erased, reason: "deleted" });
      for (let ticks = 0; ticks < 3; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await tick(shared());
      }
      const queued = await runInDurableObject(
        shared(),
        (_instance, state) =>
          state.storage.sql
            .exec(
              "SELECT 1 FROM work_items WHERE kind = 'brain.export' AND key = ?",
              `export:${id}`
            )
            .toArray().length
      );
      // A restore adopts it, and its check stops: handed back, still failed.
      await startedAndStopped(id);
      const stopped = await shared().restoreStatus(id);
      // R2 heals; the deletion is tried again, past its backoff.
      await failing.heal();
      for (let ticks = 1; ticks <= 3; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await shared().work({
          ask: quietAsk,
          at: new Date(Date.now() + ticks * 3_600_000),
          embedders: noEmbedders,
          handOvers: noHandOvers,
          contextTokens: null,
        });
      }
      const left = await keysUnder(`exports/${id}/`);
      const again = await called(shared().startRestore(id, "test"))
        .then(({ state }) => state)
        .catch((error: unknown) =>
          error instanceof Error ? error.message : ""
        );
      const done = await restoreSettled(id);
      const sources = await Promise.all(
        [erased, kept].map(
          async (source) =>
            (await shared().readVersion({ source, version: 1, reader })) !==
            null
        )
      );

      expect({
        queued,
        stopped: stopped?.state,
        kept: left,
        again,
        done: done?.state,
        sources,
      }).toStrictEqual({
        queued: 1,
        stopped: "failed",
        kept: files,
        again: "running",
        done: "done",
        sources: [false, true],
      });
    });

    it("drops a handed-back export whose holdings an erasure named while its restore was stuck, once that restore is given up, with no erasure after (threats 6, 9)", async () => {
      await putBack(shared(), emptyShared);
      const source = `test:${unique()}`;
      await add(
        shared(),
        source,
        `erased ${unique()}`,
        team(`team:${unique()}`)
      );
      await add(
        shared(),
        `test:${unique()}`,
        `kept ${unique()}`,
        team(`team:${unique()}`)
      );
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      await putBack(shared(), emptyShared);
      await shared().startRestore(id, "test");
      const restoreItem = async (set: string): Promise<void> => {
        await runInDurableObject(shared(), (_instance, state) => {
          state.storage.sql.exec(
            `UPDATE work_items SET ${set} WHERE kind = 'brain.restore' AND key = ?`,
            `restore:${id}`
          );
        });
      };
      // Parked, not for good: the restore runs no further, and its export,
      // still adopted, is held.
      await restoreItem(`parked_at = ${Date.now()}, parks = 1`);
      // An erasure of what it holds: its sweep pass passes the export by,
      // as the store has a record of it.
      await shared().eraseSource({ source, reason: "deleted" });
      for (let ticks = 0; ticks < 4; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await tick(shared());
      }
      const held = await keysUnder(`exports/${id}/`);
      // Parked for good: the tick hands the export back, its files kept
      // while the restore can start again.
      await restoreItem(`parks = ${workParksMax}`);
      for (let ticks = 0; ticks < 6; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await tick(shared());
      }
      const handedBack = await keysUnder(`exports/${id}/`);
      // The store used: the restore is given up, and with no erasure
      // after, a pass still judges its files.
      await add(
        shared(),
        `test:${unique()}`,
        "in use",
        team(`team:${unique()}`)
      );
      for (let ticks = 0; ticks < 6; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await tick(shared());
      }
      const given = await shared().restoreStatus(id);
      expect({
        held: held.length > 0,
        handedBack,
        given: given?.state,
        after: await keysUnder(`exports/${id}/`),
      }).toStrictEqual({
        held: true,
        handedBack: held,
        given: "abandoned",
        after: [],
      });
    });

    it("goes on with a sweep pass whose item went before it ended, from its saved place (threat 6)", async () => {
      await putBack(shared(), emptyShared);
      const source = `test:${unique()}`;
      await add(
        shared(),
        source,
        `swept ${unique()}`,
        team(`team:${unique()}`)
      );
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      // The store's storage lost, then the source erased: the export's files
      // are unknown to the store and hold what was erased.
      await putBack(shared(), emptyShared);
      await shared().eraseSource({ source, reason: "deleted" });
      // A pass started for that erasure and stopped at its first key, its
      // item gone (as one parked for good): checked and started for alike.
      await runInDurableObject(shared(), (_instance, state) => {
        const { sql } = state.storage;
        const { last } = sql
          .exec<{ last: number }>(
            "SELECT coalesce(max(rowid), 0) AS last FROM erasures"
          )
          .one();
        sql.exec(
          `INSERT OR REPLACE INTO export_sweep (id, through, checked, cursor)
          VALUES (1, ?, ?, 'exports/')`,
          last,
          last
        );
        sql.exec("DELETE FROM work_items WHERE kind = 'brain.export_sweep'");
      });
      for (let ticks = 0; ticks < 3; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await tick(shared());
      }
      await expect(keysUnder(`exports/${id}/`)).resolves.toStrictEqual([]);
    });

    it("settles a restore whose item of the queue is gone as failed, with what it wrote, and lets it start again and finish (threat 9)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const sources = Array.from({ length: 60 }, () => `test:${unique()}`);
      for (const source of sources) {
        // oxlint-disable-next-line no-await-in-loop -- one add at a time
        await add(shared(), source, `words of ${source}`, team(group));
      }
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      await putBack(shared(), emptyShared);
      // The write pass's read of the second part (its second read) stops
      // the store, its first part written.
      const stopping = await stoppingBucket(
        shared(),
        "get",
        `exports/${id}/part-0001.jsonl`,
        2,
        true
      );
      await shared().startRestore(id, "test");
      const ticking = called(tick(shared())).catch(() => {});
      await until(stopping.reached, "the second part's write-pass read");
      // Its item gone, as one parked for good, and the store stopped.
      await runInDurableObject(shared(), (_instance, state) => {
        state.storage.sql.exec(
          "DELETE FROM work_items WHERE kind = 'brain.restore'"
        );
      });
      await stop(shared());
      await ticking;
      const halfway = await versionsHeld();
      await tick(shared());
      await tick(shared());
      const stuck = await shared().restoreStatus(id);
      const again = await shared().startRestore(id, "test");
      const done = await restoreSettled(id);
      expect({
        halfway,
        stuck: stuck?.state,
        again: again.state,
        done: done?.state,
        restored: done?.restored,
        held: await versionsHeld(),
      }).toStrictEqual({
        halfway: 50,
        stuck: "failed",
        again: "running",
        done: "done",
        restored: 60,
        held: 60,
      });
    });

    // GRA-1979: an App's data reset is an erasure, not a write: it leaves a
    // failed restore to start again, and its export's files with it.
    it.each([
      ["an App the export holds nothing of", false],
      ["the App whose memories the export holds", true],
    ] as const)(
      "keeps a restore failed in its write pass, and its export's files, through data resets of %s (retried, a second App's, a restart between); started again it brings back none of that App's memories (threats 6, 9)",
      async (_case, held) => {
        await putBack(shared(), emptyShared);
        const group = `team:${unique()}`;
        const reader = readerOf(`person:${unique()}`, [group]);
        const source = `test:${unique()}`;
        await add(shared(), source, "words", team(group));
        const reset = `app:${unique()}`;
        const made = await shared().addMemories({
          change: unique(),
          access: team(group),
          entities: [customer()],
          memories: [
            drawn(source, "Acme has words"),
            writtenBy(`app:${unique()}`, "Acme stays"),
            ...(held ? [writtenBy(reset, "Acme goes")] : []),
          ],
        });
        const entity = made.entities.c ?? "";
        const statements = async (): Promise<string[]> => {
          const { memories } = await shared().readMemories({ entity, reader });
          return memories.map(({ statement }) => statement).toSorted();
        };
        const { id } = await shared().startExport("test");
        await settled(shared(), id);
        const files = await keysUnder(`exports/${id}/`);
        await putBack(shared(), emptyShared);
        // The write pass stops the store at its read of the last part, the
        // memories written before it.
        const manifest = storeManifestSchema.parse(
          JSON.parse(await textAt(`exports/${id}/manifest.json`))
        );
        const last = manifest.parts.at(-1)?.file ?? "";
        const stopping = await stoppingBucket(
          shared(),
          "get",
          `exports/${id}/${last}`,
          2,
          true
        );
        await shared().startRestore(id, "test");
        const ticking = called(tick(shared())).catch(() => {});
        await until(stopping.reached, "the last part's write-pass read");
        await runInDurableObject(shared(), (_instance, state) => {
          state.storage.sql.exec(
            "DELETE FROM work_items WHERE kind = 'brain.restore'"
          );
        });
        await stop(shared());
        await ticking;
        await tick(shared());
        const failed = await shared().restoreStatus(id);
        const halfway = await statements();
        // The App's data reset, asked again with its change; the store
        // restarted; another App's data reset.
        const change = unique();
        await shared().eraseWriter({
          writer: reset,
          reason: "deleted",
          change,
        });
        await shared().eraseWriter({
          writer: reset,
          reason: "deleted",
          change,
        });
        await stop(shared());
        await shared().eraseWriter({
          writer: `app:${unique()}`,
          reason: "deleted",
          change: unique(),
        });
        for (let ticks = 0; ticks < 3; ticks += 1) {
          // oxlint-disable-next-line no-await-in-loop -- a tick at a time
          await tick(shared());
        }
        const still = await shared().restoreStatus(id);
        const kept = await keysUnder(`exports/${id}/`);
        const again = await called(shared().startRestore(id, "test"))
          .then(({ state }) => state)
          .catch((error: unknown) =>
            error instanceof Error ? error.message : ""
          );
        const done = await restoreSettled(id);
        await tick(shared());
        const after = await shared().exportStatus({ id });

        expect({
          failed: failed?.state,
          halfway,
          still: still?.state,
          kept,
          again,
          done: done?.state,
          restored: await statements(),
          // What the reset names in it, the export is let go of once
          // the restore is through.
          after: after?.state,
        }).toStrictEqual({
          failed: "failed",
          halfway: [
            "Acme has words",
            ...(held ? ["Acme goes"] : []),
            "Acme stays",
          ].toSorted(),
          still: "failed",
          kept: files,
          again: "running",
          done: "done",
          restored: ["Acme has words", "Acme stays"],
          after: held ? "erased" : "done",
        });
      }
    );

    it.each([
      ["after an App's data reset left it to start again", "reset first"],
      ["and then an App's data is reset, before the next tick", "write first"],
    ] as const)(
      "gives up a failed restore once a memory is written %s (threat 9)",
      async (_case, order) => {
        await putBack(shared(), emptyShared);
        const group = `team:${unique()}`;
        await add(shared(), `test:${unique()}`, "words", team(group));
        const { id } = await shared().startExport("test");
        await settled(shared(), id);
        await putBack(shared(), emptyShared);
        await startedAndStopped(id);
        const reset = async (): Promise<void> => {
          await shared().eraseWriter({
            writer: `app:${unique()}`,
            reason: "deleted",
            change: unique(),
          });
        };
        const write = async (): Promise<void> => {
          await shared().addMemories({
            change: unique(),
            access: team(group),
            entities: [customer()],
            memories: [writtenBy(`app:${unique()}`, "Acme is new")],
          });
        };
        if (order === "reset first") {
          await reset();
          await tick(shared());
        }
        const before = await shared().restoreStatus(id);
        await write();
        if (order === "write first") {
          await reset();
        }
        await tick(shared());
        const after = await shared().restoreStatus(id);

        expect({
          before: before?.state,
          after: after?.state,
        }).toStrictEqual({ before: "failed", after: "abandoned" });
        await expect(called(shared().startRestore(id, "test"))).rejects.toThrow(
          "given up"
        );
      }
    );

    it("lets go of a failed restore's export once the ledger names what it holds, and won't restart it into a store in use (threats 6, 7)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const marker = `marker${unique()}`;
      const source = `test:${unique()}`;
      await add(shared(), source, marker, team(group));
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      const part = `exports/${id}/part-0000.jsonl`;
      const object = await env.BRAIN_OBJECTS.get(part);
      const good = (await object?.text()) ?? "";
      await env.BRAIN_OBJECTS.put(part, good.replace("marker", "mended"));
      await putBack(shared(), emptyShared);
      await shared().startRestore(id, "test");
      await tick(shared());
      const failed = await shared().restoreStatus(id);
      // The part mended; the store used again, and the source erased.
      await env.BRAIN_OBJECTS.put(part, good);
      await add(shared(), `test:${unique()}`, "in use", team(group));
      await shared().eraseSource({ source, reason: "deleted" });
      for (let ticks = 0; ticks < 6; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await tick(shared());
      }
      const files = await keysUnder(`exports/${id}/`);
      await expect(called(shared().startRestore(id, "test"))).rejects.toThrow(
        "refused"
      );
      expect({ failed: failed?.state, files }).toStrictEqual({
        failed: "failed",
        files: [],
      });
    });
  });

  /** Exports the shared store, loses its storage, and restores the export: done. */
  const exportedAndRestored = async (
    between: () => Promise<void> = async () => {
      await Promise.resolve();
    }
  ): Promise<string> => {
    const { id } = await shared().startExport("test");
    await expect(settled(shared(), id)).resolves.toMatchObject({
      state: "done",
    });
    await putBack(shared(), emptyShared);
    await between();
    await shared().startRestore(id, "test");
    await expect(restoreSettled(id)).resolves.toMatchObject({
      state: "done",
    });
    return id;
  };

  it("restores refreshed evidence without changing the cited version", async () => {
    await putBack(shared(), emptyShared);
    const group = unique();
    const reader = readerOf(unique(), [group]);
    const source = `drawing:${unique()}`;
    const drawing = {
      source,
      access: team(group),
      text: "Quartz delivery",
      change: unique(),
    };
    await expect(
      called(shared().addSource({ ...drawing, evidenceWeek: "2025-W54" }))
    ).rejects.toThrow("evidenceWeek");
    await shared().addSource({ ...drawing, evidenceWeek: "2025-W42" });
    const refreshed = { ...drawing, evidenceWeek: "2026-W04" };
    await shared().addSource(refreshed);
    await exportedAndRestored();
    await expect(
      shared().readVersion({ source, version: 1, reader })
    ).resolves.toMatchObject({
      text: drawing.text,
      evidenceWeek: refreshed.evidenceWeek,
    });
    const citation = { source, version: 1, position: 0, text: drawing.text };
    const request = {
      reader,
      question: "Quartz",
      budget: { tokens: packItemTokens(citation) },
    };
    await expect(shared().recall(request)).resolves.toMatchObject({
      items: [
        { ...citation, evidenceWeek: refreshed.evidenceWeek, whole: true },
      ],
    });
    // The backing can become unknown under a new change key too.
    await shared().addSource({
      ...drawing,
      change: unique(),
      evidenceWeek: null,
    });
    const cleared = await shared().recall(request);
    expect(cleared.items).toMatchObject([{ ...citation, whole: true }]);
    expect(cleared.items[0]?.evidenceWeek).toBeUndefined();
  });

  // GRA-1840: memories, entities, names, confirmations, extraction marks,
  // change keys and the write stamp in an export, and back. The threat
  // model is on GRA-1840; each test names the threats it holds.
  describe("memories in a company's export", () => {
    it("rebuilds evidence from format 8 after titled passages change boundaries", async () => {
      await putBack(shared(), emptyShared);
      const group = unique();
      const access = team(group);
      const reader = readerOf(unique(), [group]);
      const title = "Brief";
      const passage = "# Terms\n\nAcme words";
      const text = `${title}\n\n${passage}`;
      const earlier = unique();
      const recent = unique();
      for (const source of [earlier, recent]) {
        // oxlint-disable-next-line no-await-in-loop -- one version at a time
        await shared().addSource({
          source,
          access,
          title,
          text,
          change: unique(),
        });
      }
      await shared().addMemories({
        access,
        change: unique(),
        entities: [customer()],
        memories: [
          drawn(earlier, "Acme prefers mail"),
          drawn(recent, "Acme prefers calls"),
        ],
      });
      // As on an upgrade, an earlier memory has no local coordinates.
      const copy = await copyOf(shared());
      const older = copy
        .find(({ name }) => name === "memories")
        ?.rows.find((row) => row.source === earlier);
      if (!older) {
        throw new Error("Missing earlier memory");
      }
      older.chunk_position = null;
      older.quote_start = null;
      older.quote_end = null;
      await putBack(shared(), copy);
      expect.soft(exportFormat).toBe(8);
      await exportedAndRestored();
      const rows = await inStore((sql) =>
        sql
          .exec("SELECT chunk_position,quote_start,quote_end FROM memories")
          .toArray()
      );
      expect.soft(rows).toStrictEqual(
        [earlier, recent].map(() => ({
          chunk_position: 1,
          quote_start: passage.indexOf("words"),
          quote_end: passage.length,
        }))
      );
      const finding = await shared().find({
        reader,
        question: "Acme",
        budget: { tokens: 2000 },
      });
      const { contexts, queries } = await lookupContexts(
        shared(),
        finding.memories.entities,
        reader
      );
      expect(queries).toHaveLength(1);
      expect(contexts).toStrictEqual(
        [earlier, recent].map(() => ({ position: 1, text: passage }))
      );
    });

    it("rebuilds semantic memory codes after restoring the statements alone", async () => {
      await putBack(shared(), emptyShared);
      const group = unique();
      const model = { name: "test", build: "123" };
      const query = {
        question: "verlofbeleid",
        reader: readerOf(unique(), [group]),
        budget: { tokens: 1000 },
        meaning: { model, vector: [1, 0], floor: 0.9 },
      };
      const embed = async () => {
        await shared().work({
          ask: quietAsk,
          at: new Date(),
          handOvers: noHandOvers,
          contextTokens: null,
          embedders: {
            model,
            embed: async ({ texts }) =>
              await Promise.resolve({
                kind: "vectors",
                model,
                results: texts.map(() => [1, 0]),
              }),
          },
        });
      };
      const {
        memories: [memory],
      } = await shared().addMemories({
        change: unique(),
        access: team(group),
        entities: [customer()],
        memories: [writtenBy(unique(), "Vacation policy")],
      });
      await embed();
      const before = await shared().recall(query);
      expect(before.memories).toMatchObject([{ memory, found: "meaning" }]);
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      await putBack(shared(), emptyShared);
      await shared().startRestore(id, "test");
      await expect(restoreSettled(id)).resolves.toMatchObject({
        state: "done",
      });
      const restored = await shared().find(query);
      expect(restored.memories.meaning).toStrictEqual([]);
      await embed();
      await expect(shared().recall(query)).resolves.toStrictEqual(before);
    });

    // GRA-1807: what a chat showed of a memory is replaced only for what
    // the ledger erased, which outlives a lost storage; never because the
    // storage lacks it until the restore puts it back.
    it("answers a memory a host once read as kept while the storage is lost, refuses while it restores, and keeps it after; one whose source or writer was erased answers erased throughout", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const reader = readerOf(`person:${unique()}`, [group]);
      const kept = `test:${unique()}`;
      const erased = `test:${unique()}`;
      await add(shared(), kept, "words kept", team(group));
      await add(shared(), erased, "words erased", team(group));
      const keptWriter = `app:${unique()}`;
      const erasedWriter = `app:${unique()}`;
      const added = await shared().addMemories({
        change: unique(),
        access: team(group),
        entities: [customer()],
        memories: [
          drawn(kept, "Acme keeps its words"),
          drawn(erased, "Acme erases its words"),
          writtenBy(keptWriter, "Acme keeps its writer"),
          writtenBy(erasedWriter, "Acme erases its writer"),
        ],
      });
      const [onKept = "", onErased = "", byKept = "", byErased = ""] =
        added.memories;
      // What a host pinned as each was handed over: what it rests on.
      const { memories } = await shared().readMemories({
        entity: added.entities.c ?? "",
        reader,
      });
      const asked: ErasedRequest = {
        sources: [kept, erased],
        memories: [onKept, onErased, byKept, byErased].flatMap((id) =>
          memories.flatMap(
            ({ id: held, source, writer, learnedAt, speaker, about, object }) =>
              held === id
                ? [
                    {
                      memory: id,
                      source: source?.source ?? null,
                      writer,
                      learnedAt: learnedAt.getTime(),
                      speaker,
                      about,
                      object,
                    },
                  ]
                : []
          )
        ),
      };
      await shared().eraseSource({ source: erased, reason: "deleted" });
      await shared().eraseWriter({
        writer: erasedWriter,
        reason: "deleted",
        change: unique(),
      });
      const erasedOnly = {
        sources: [erased],
        memories: asked.memories
          .filter(({ memory }) => memory === onErased || memory === byErased)
          .map(({ memory, about, object }) => ({ memory, about, object })),
      };
      const before = await shared().erasedOf(asked);

      const { id } = await shared().startExport("test");
      await expect(settled(shared(), id)).resolves.toMatchObject({
        state: "done",
      });
      // Its storage lost, its bucket kept: the ledger is read again.
      await putBack(shared(), emptyShared);
      const lost = await shared().erasedOf(asked);
      const started = await shared().startRestore(id, "test");
      const restoring = await called(shared().erasedOf(asked))
        .then(() => "answered")
        .catch((error: unknown) =>
          error instanceof Error ? error.message : ""
        );
      await expect(restoreSettled(id)).resolves.toMatchObject({
        state: "done",
      });
      const after = await shared().erasedOf(asked);

      expect({
        asked: asked.memories.map(({ memory }) => memory),
        before,
        lost,
        started: started.state,
        restoring,
        after,
      }).toStrictEqual({
        asked: [onKept, onErased, byKept, byErased],
        before: erasedOnly,
        lost: erasedOnly,
        started: "running",
        restoring: restoringNow,
        after: erasedOnly,
      });
    });

    it("brings back what each reader read of memories, contested facts, confirmations, entities and their names, and recall, and never lowers the write stamp (threats 1, 4, 7)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const other = `team:${unique()}`;
      const person = `person:${unique()}`;
      const source = `test:${unique()}`;
      const word = `w${unique().replaceAll("-", "")}`;
      await add(shared(), source, `Acme renews in March ${word}`, team(group));
      await add(
        shared(),
        source,
        `Acme renews in April ${word}`,
        team(group),
        "2"
      );
      const first = await shared().addMemories({
        change: "extracted 1",
        access: team(group),
        entities: [
          customer({
            identifiers: [{ type: "email", value: "buy@acme.test" }],
          }),
        ],
        memories: [
          renewal("March", {
            kind: "source",
            source,
            version: 1,
            quote: "renews in March",
          }),
        ],
      });
      const acme = first.entities.c ?? "";
      const reader = readerOf(person, [group]);
      const known = customer({ id: acme, names: ["Acme Corp"] });
      // The second version, fully extracted: the first's memory ends.
      await shared().addMemories({
        change: "extracted 2",
        access: team(group),
        reader,
        entities: [known],
        memories: [
          renewal("April", {
            kind: "source",
            source,
            version: 2,
            quote: "renews in April",
          }),
        ],
        extracted: { source, version: 2 },
      });
      // A person's word against the source's: contested, and confirmed.
      const word1 = await shared().addMemories({
        change: "said May",
        access: team(group),
        reader,
        entities: [known],
        memories: [
          renewal("May", { kind: "writer", writer: person }, said(person)),
        ],
      });
      await expect(
        shared().confirmMemory({ memory: word1.memories[0] ?? "", reader })
      ).resolves.toBe("done");
      // A writer's two words on one attribute, the later retired: the
      // earlier is current again.
      const status = (value: string): NewMemory => ({
        about: "c",
        attribute: "status",
        value,
        type: "fact",
        statement: `Acme is ${value}`,
        ...said(person),
      });
      await shared().addMemories({
        change: "active",
        access: team(group),
        reader,
        entities: [known],
        memories: [status("active")],
      });
      const churned = await shared().addMemories({
        change: "churned",
        access: team(group),
        reader,
        entities: [known],
        memories: [status("churned")],
      });
      await expect(
        shared().retireMemory({
          memory: churned.memories[0] ?? "",
          reader,
          writer: person,
          change: "retire",
        })
      ).resolves.not.toBeNull();
      // Another team's customer, hidden from the first.
      const globex = await shared().addMemories({
        change: "globex",
        access: team(other),
        entities: [customer({ names: ["Globex"] })],
        memories: [
          {
            about: "c",
            type: "fact",
            statement: `Globex is new ${word}`,
            speaker: { kind: "system" },
            basis: { kind: "writer", writer: `person:${unique()}` },
          },
        ],
      });
      const readers = [
        reader,
        readerOf(`person:${unique()}`, [other]),
        readerOf(`person:${unique()}`),
      ];
      const entities = [acme, globex.entities.c ?? ""];
      /** All `as` reads, but the moments reads are given at. */
      const readsAs = async (as: Reader) => {
        const memories = await Promise.all(
          entities.map(async (entity) => {
            const page = await shared().readMemories({
              entity,
              reader: as,
              history: true,
            });
            return page.memories;
          })
        );
        const contested = await shared().listContested({ reader: as });
        const seen = await Promise.all(
          entities.map(
            async (entity) => await shared().readEntity({ entity, reader: as })
          )
        );
        const names = await Promise.all(
          entities.map(async (entity) => {
            const page = await shared().readEntityNames({ entity, reader: as });
            return page.names;
          })
        );
        const found = await shared().findEntities({
          reader: as,
          identifier: { type: "email", value: "buy@acme.test" },
        });
        const recalled = await shared().recall({
          question: `Acme renews ${word}`,
          budget: { tokens: 2000 },
          reader: as,
        });
        return {
          memories,
          contested: contested.facts,
          entities: seen,
          names,
          found: found.entities,
          recalled: recalled.items,
        };
      };
      const readsOf = async () =>
        await Promise.all(readers.map(async (as) => await readsAs(as)));
      const before = await readsOf();
      const stampBefore = await latestStamp();

      await exportedAndRestored();
      // Restored sources are judged by the catch-up's next ticks
      // (catch-up.ts): the first memory's quote left the second version.
      await caughtUp();
      const after = await readsOf();
      // A producer's retry of an add made before answers as it did.
      const again = await shared().addMemories({
        change: "extracted 1",
        access: team(group),
        entities: [
          customer({
            identifiers: [{ type: "email", value: "buy@acme.test" }],
          }),
        ],
        memories: [
          renewal("March", {
            kind: "source",
            source,
            version: 1,
            quote: "renews in March",
          }),
        ],
      });

      expect({
        after,
        again,
        stampKept: (await latestStamp()) >= stampBefore,
        // Not an empty answer, read twice.
        held: before[0]?.memories[0]?.length,
        contested: before[0]?.contested.length,
      }).toStrictEqual({
        after: before,
        again: first,
        stampKept: true,
        held: 5,
        contested: 1,
      });
    });

    it("carries which prompts and models drew each memory through an export and a restore", async () => {
      await putBack(shared(), emptyShared);
      const source = `test:${unique()}`;
      const text = "Acme renews its contract on 1 March.";
      // The host's model: a careful read and a quick check, each named.
      const drawing: AskModel = async ({ purpose, role, input }) => {
        await Promise.resolve();
        const answer =
          purpose === "brain.extract"
            ? {
                entities: [{ key: "c", kind: "customer", names: ["Acme"] }],
                memories: [
                  {
                    about: "c",
                    type: "fact",
                    statement: text,
                    quote: "Acme renews its contract on 1 March",
                  },
                ],
              }
            : {
                supported: z
                  .object({ statements: z.array(z.object({ index: z.int() })) })
                  .parse(JSON.parse(input))
                  .statements.map(({ index }) => index),
              };
        return {
          kind: "answer",
          text: JSON.stringify(answer),
          model: `test/${role}`,
        };
      };
      await shared().addSource({
        source,
        change: unique(),
        text,
        access: team(`team:${unique()}`),
        extract: {
          speaker: { kind: "outside" },
          saidAt: new Date(),
          timeZone: "Europe/Amsterdam",
          priority: "conversation",
        },
      });
      await shared().work({
        ask: drawing,
        at: new Date(),
        embedders: noEmbedders,
        handOvers: noHandOvers,
        contextTokens: null,
      });
      /** What a done export `id` holds of the memories drawn from `source`. */
      const drawnIn = async (id: string) => {
        const { parts } = z
          .looseObject({ parts: z.array(z.looseObject({ file: z.string() })) })
          .parse(
            JSON.parse(
              (await shared().exportFile({ id, file: "manifest.json" })) ??
                "null"
            )
          );
        const lines: unknown[] = [];
        for (const { file } of parts) {
          // oxlint-disable-next-line no-await-in-loop -- a part at a time
          const body = await shared().exportFile({ id, file });
          lines.push(
            ...(body ?? "")
              .split("\n")
              .filter(Boolean)
              .map((line): unknown => JSON.parse(line))
          );
        }
        return z
          .array(
            z.looseObject({
              kind: z.string().optional(),
              source: z.string().nullable().optional(),
              statement: z.string().optional(),
              extractor: z.unknown().optional(),
            })
          )
          .parse(lines)
          .filter((line) => line.kind === "memory" && line.source === source)
          .map(({ statement, extractor }) => ({ statement, extractor }));
      };

      const { id } = await shared().startExport("test");
      await expect(settled(shared(), id)).resolves.toMatchObject({
        state: "done",
      });
      const exported = await drawnIn(id);
      await putBack(shared(), emptyShared);
      await shared().startRestore(id, "test");
      await expect(restoreSettled(id)).resolves.toMatchObject({
        state: "done",
      });
      const { id: again } = await shared().startExport("test");
      await expect(settled(shared(), again)).resolves.toMatchObject({
        state: "done",
      });

      expect({ exported, restored: await drawnIn(again) }).toStrictEqual({
        exported: [
          {
            statement: text,
            extractor: {
              read: {
                prompt: await sha256(instructionsFor(graspVocabulary)),
                model: "test/careful",
              },
              check: {
                prompt: await sha256(checkInstructions),
                model: "test/quick",
              },
            },
          },
        ],
        restored: exported,
      });
    });

    it("keys a memory filed under no attribute as it is restored, so a restatement after the restore merges with it (GRA-1752)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const person = `person:${unique()}`;
      const reader = readerOf(person, [group]);
      const restated: NewMemory = {
        about: "c",
        type: "fact",
        statement: "Acme works from Delft.",
        speaker: { kind: "system" },
        basis: { kind: "writer", writer: person },
      };
      const before = await shared().addMemories({
        change: "before",
        access: team(group),
        entities: [customer()],
        memories: [restated],
      });

      await exportedAndRestored();
      const entity = before.entities.c ?? "";
      const after = await shared().addMemories({
        change: "after",
        access: team(group),
        reader,
        entities: [customer({ id: entity, names: [] })],
        memories: [restated],
      });
      const { memories } = await shared().readMemories({
        entity,
        reader,
        history: true,
      });
      const stateOf = (id: string | undefined) => {
        const memory = memories.find((read) => read.id === id);
        if (memory === undefined) {
          return "unread";
        }
        return memory.endedAt === null ? "current" : "ended";
      };

      expect({
        restored: stateOf(before.memories[0]),
        restatement: stateOf(after.memories[0]),
      }).toStrictEqual({ restored: "ended", restatement: "current" });
    });

    it("leaves out a memory drawn from a source erased after the export was made: not in the store, and in no file left in the bucket (threats 2, 3)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const erased = `test:${unique()}`;
      const kept = `test:${unique()}`;
      const marker = `marker${unique().replaceAll("-", "")}`;
      await add(shared(), erased, "erased words", team(group));
      await add(shared(), kept, "kept words", team(group));
      await shared().addMemories({
        change: "erased",
        access: team(group),
        entities: [customer()],
        memories: [drawn(erased, `Acme said ${marker}`)],
        extracted: { source: erased, version: 1 },
      });
      await shared().addMemories({
        change: "kept",
        access: team(group),
        entities: [customer()],
        memories: [drawn(kept, "Acme said something else")],
      });

      // Erased by the ledger alone, after the export was made and its
      // store's storage lost.
      const id = await exportedAndRestored(async () => {
        await shared().eraseSource({ source: erased, reason: "deleted" });
      });
      for (let ticks = 0; ticks < 6; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await tick(shared());
      }
      const stored = await inStore((sql) => ({
        memories: sql
          .exec<{ statement: string }>("SELECT statement FROM memories")
          .toArray()
          .map(({ statement }) => statement),
        marks: sql
          .exec<{ count: number }>(
            "SELECT count(*) AS count FROM memory_extractions"
          )
          .one().count,
        // The erased add's change key went with its memory: only the
        // kept one answers.
        changes: sql
          .exec<{ count: number }>(
            "SELECT count(*) AS count FROM memory_changes"
          )
          .one().count,
      }));
      const inBucket: string[] = [];
      for (const key of await keysUnder("")) {
        // oxlint-disable-next-line no-await-in-loop -- one object at a time
        const text = await textAt(key);
        if (text.includes(marker)) {
          inBucket.push(key);
        }
      }

      expect({
        stored,
        inBucket,
        files: await keysUnder(`exports/${id}/`),
      }).toStrictEqual({
        stored: {
          memories: ["Acme said something else"],
          marks: 0,
          changes: 1,
        },
        inBucket: [],
        files: [],
      });
    });

    it("refuses every write of memories while a restore runs, takes none into a store holding a memory, and gives up a failed restore once one is written (threats 5, 8)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const person = `person:${unique()}`;
      const reader = readerOf(person, [group]);
      const memory = (statement: string): NewMemory => ({
        about: "c",
        type: "fact",
        statement,
        ...said(person),
      });
      const made = await shared().addMemories({
        change: unique(),
        access: team(group),
        entities: [customer()],
        memories: [memory("Acme is a customer")],
      });
      const restoring = unique();
      await inStore((sql) => {
        sql.exec(
          `INSERT INTO restores (export, checked, part, restored, state, started_at)
          VALUES (?, 0, 0, 0, 'running', ?)`,
          restoring,
          Date.now()
        );
      });
      try {
        await expect(
          called(
            shared().addMemories({
              change: unique(),
              access: team(group),
              entities: [customer()],
              memories: [memory("Acme is big")],
            })
          )
        ).rejects.toThrow("restoring an export");
        await expect(
          called(
            shared().confirmMemory({ memory: made.memories[0] ?? "", reader })
          )
        ).rejects.toThrow("restoring an export");
        await expect(
          called(
            shared().retireMemory({
              memory: made.memories[0] ?? "",
              reader,
              writer: person,
              change: "retire",
            })
          )
        ).rejects.toThrow("restoring an export");
      } finally {
        await inStore((sql) => {
          sql.exec("DELETE FROM restores WHERE export = ?", restoring);
        });
      }
      // An export of a version, made and lost with the store.
      await add(shared(), `test:${unique()}`, "words", team(group));
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      // A store holding only a writer's memory is not empty.
      await putBack(shared(), emptyShared);
      await shared().addMemories({
        change: unique(),
        access: team(group),
        entities: [customer()],
        memories: [memory("Acme is a customer")],
      });
      await expect(called(shared().startRestore(id, "test"))).rejects.toThrow(
        "a store that holds nothing"
      );
      // A restore that failed (a damaged part), then a memory written.
      await putBack(shared(), emptyShared);
      const part = `exports/${id}/part-0000.jsonl`;
      const good = await textAt(part);
      await env.BRAIN_OBJECTS.put(part, good.replace("words", "wordz"));
      await shared().startRestore(id, "test");
      await tick(shared());
      const failed = await shared().restoreStatus(id);
      await env.BRAIN_OBJECTS.put(part, good);
      await shared().addMemories({
        change: unique(),
        access: team(group),
        entities: [customer()],
        memories: [memory("Acme is a customer")],
      });
      await tick(shared());
      const givenUp = await shared().restoreStatus(id);

      expect({
        failed: failed?.state,
        givenUp: givenUp?.state,
      }).toStrictEqual({ failed: "failed", givenUp: "abandoned" });
    });

    it("refuses an export an older or a newer release made, saying which, writes nothing, and then restores a current one into that store (threat 10)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const source = `test:${unique()}`;
      await add(shared(), source, "current words", team(group));
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      const key = `exports/${id}/manifest.json`;
      const current = await textAt(key);
      const manifest = z
        .looseObject({ parts: z.array(z.looseObject({})) })
        .parse(JSON.parse(current));
      const { memories: _memories, stamp: _stamp, ...older } = manifest;
      await putBack(shared(), emptyShared);
      /** What a restore of `id` answers with its manifest as `written`. */
      const refusalOf = async (written: unknown): Promise<string> => {
        await env.BRAIN_OBJECTS.put(key, JSON.stringify(written));
        try {
          await shared().startRestore(id, "test");
          return "started";
        } catch (error) {
          return String(error);
        }
      };
      // As an older release wrote it (format 1, versions only), and as a
      // newer one might (a format past this one's, with what this one
      // doesn't know).
      const refusedOlder = await refusalOf({
        ...older,
        format: 1,
        parts: manifest.parts.map(({ memories: _none, ...part }) => part),
      });
      await expect(refusalOf({ ...manifest, format: 7 })).resolves.toContain(
        "made by an older release, which this one can't restore"
      );
      const refusedNewer = await refusalOf({
        ...manifest,
        format: exportFormat + 1,
        somethingNew: true,
      });
      const held = await inStore(
        (sql) =>
          sql
            .exec<{ count: number }>(
              `SELECT (SELECT count(*) FROM source_versions)
                + (SELECT count(*) FROM exports)
                + (SELECT count(*) FROM restores) AS count`
            )
            .one().count
      );
      // As this release wrote it: restored into the same store.
      await env.BRAIN_OBJECTS.put(key, current);
      await shared().startRestore(id, "test");
      const restored = await restoreSettled(id);
      const read = await shared().readCurrent({
        sources: [source],
        reader: readerOf(unique(), [group]),
      });

      expect({
        older: refusedOlder.includes(
          "made by an older release, which this one can't restore"
        ),
        newer: refusedNewer.includes("made by a newer release"),
        held,
        restored: restored?.state,
        read: read.map(({ text }) => text),
      }).toStrictEqual({
        older: true,
        newer: true,
        held: 0,
        restored: "done",
        read: ["current words"],
      });
    });

    it("keeps export files the store has no record of whatever release wrote them, and drops only one holding what the ledger names (threats 2, 10)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      await add(shared(), `test:${unique()}`, "kept words", team(group));
      const { id: kept } = await shared().startExport("test");
      await settled(shared(), kept);
      const erased = `test:${unique()}`;
      /**
       * `kept`'s files copied as another export, its manifest as `edit`
       * makes it, and its holdings naming `erased` too when `holds` says.
       */
      const copied = async (
        edit: (manifest: Record<string, unknown>) => Record<string, unknown>,
        holds = false
      ): Promise<string> => {
        const other = unique();
        for (const key of await keysUnder(`exports/${kept}/`)) {
          // oxlint-disable-next-line no-await-in-loop -- one file at a time
          let body = await textAt(key);
          if (key.endsWith("/manifest.json")) {
            const manifest = z.looseObject({}).parse(JSON.parse(body));
            body = JSON.stringify(edit({ ...manifest, id: other }));
          }
          if (holds && key.endsWith(".holds.json")) {
            const held = z.array(z.unknown()).parse(JSON.parse(body));
            // oxlint-disable-next-line no-await-in-loop -- one file at a time
            body = JSON.stringify([...held, [await sha256(erased), 1]]);
          }
          // oxlint-disable-next-line no-await-in-loop -- one file at a time
          await env.BRAIN_OBJECTS.put(key.replace(kept, other), body);
        }
        return other;
      };
      const older = await copied((manifest) => ({ ...manifest, format: 1 }));
      const newer = await copied((manifest) => ({
        ...manifest,
        format: exportFormat + 1,
        somethingNew: true,
      }));
      const holding = await copied((manifest) => manifest, true);

      // Storage lost: the store has no record of any of them. Then an
      // erasure, and the sweep's passes.
      await putBack(shared(), emptyShared);
      await shared().eraseSource({ source: erased, reason: "deleted" });
      for (let ticks = 0; ticks < 30; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await tick(shared());
      }

      expect({
        current: await exportFilesLeft(kept),
        older: await exportFilesLeft(older),
        newer: await exportFilesLeft(newer),
        holding: await exportFilesLeft(holding),
      }).toStrictEqual({
        current: true,
        older: true,
        newer: true,
        holding: false,
      });
    });

    it("restores an entity two of a memory's entities resolved to, with every name that memory gave it (threat 6)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const email = {
        type: "email" as const,
        value: `pat${unique()}@acme.test`,
      };
      const named = (key: string): NewEntity => ({
        key,
        kind: "person",
        names: Array.from({ length: 20 }, (_, index) => `${key} name ${index}`),
        identifiers: [email],
      });
      // Two entities of the add by one id: one entity, which the memory's
      // both mentions name, 40 names in all.
      const known = await shared().addMemories({
        change: unique(),
        access: team(group),
        entities: [{ key: "a", kind: "person", identifiers: [email] }],
        memories: [
          {
            about: "a",
            type: "fact",
            statement: "Pat works here",
            speaker: { kind: "system" },
            basis: { kind: "writer", writer: `person:${unique()}` },
          },
        ],
      });
      const id = known.entities.a ?? "";
      const made = await shared().addMemories({
        change: unique(),
        access: team(group),
        entities: [
          { ...named("a"), id },
          { ...named("b"), id },
        ],
        memories: [
          {
            about: "a",
            attribute: "manager",
            object: "b",
            type: "fact",
            statement: "Pat manages themself",
            speaker: { kind: "system" },
            basis: { kind: "writer", writer: `person:${unique()}` },
          },
        ],
      });
      const entity = made.entities.a ?? "";
      const reader = readerOf(unique(), [group]);
      const namesOf = async () => {
        const page = await shared().readEntityNames({ entity, reader });
        return page.names;
      };
      const before = await namesOf();

      await exportedAndRestored();

      expect({ names: await namesOf(), count: before.length }).toStrictEqual({
        names: before,
        count: 41,
      });
    });

    it("holds the memories of exactly the versions it wrote, whatever their sources' readers became before its memories were written (threats 1, 2)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      // Written, then its source closed to everyone before the memories
      // are: its memory goes with it.
      const written = `test:${unique()}`;
      await add(shared(), written, `written ${unique()}`, team(group));
      // Not written (its source's current version no one known read
      // then), then opened to the group before the memories are: its
      // memory stays out with it.
      const unwritten = `test:${unique()}`;
      await add(shared(), unwritten, `unwritten ${unique()}`, team(group));
      await add(shared(), unwritten, "closed", { kind: "none" }, "2");
      for (const [source, statement] of [
        [written, "Acme said it was written"],
        [unwritten, "Acme said it was not"],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one add at a time
        await shared().addMemories({
          change: unique(),
          access: team(group),
          entities: [customer()],
          memories: [drawn(source, statement)],
        });
      }
      // Enough versions for a second part, whose first read is held.
      const last = `last ${unique()}`;
      for (let index = 0; index < 50; index += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one source at a time
        await add(
          shared(),
          `test:${unique()}`,
          index === 49 ? last : `filler ${index} ${unique()}`,
          team(group)
        );
      }
      const { id } = await shared().startExport("test");
      const lastKey = `sources/${await sha256(last)}`;
      const held = await holdingBucket(shared(), (key) => key === lastKey);
      try {
        const ticking = tick(shared());
        await held.reached();
        await add(shared(), written, "closed", { kind: "none" }, "2");
        await add(shared(), unwritten, "opened", team(group), "3");
        held.release();
        await ticking;
      } finally {
        await held.heal();
      }
      const status = await settled(shared(), id);
      const files = status?.files ?? [];
      const bodies: string[] = [];
      for (const file of files.filter((name) => name !== "manifest.json")) {
        // oxlint-disable-next-line no-await-in-loop -- one part at a time
        bodies.push((await shared().exportFile({ id, file })) ?? "");
      }
      const statements = bodies
        .flatMap((body) => body.trimEnd().split("\n"))
        .map((line) => z.looseObject({}).parse(JSON.parse(line)))
        .flatMap((line) =>
          line.kind === "memory" && typeof line.statement === "string"
            ? [line.statement]
            : []
        );

      expect(statements).toStrictEqual(["Acme said it was written"]);
    });

    it("fails a restore whose parts hold no count of memories, rather than finish it without them (threat 10)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const source = `test:${unique()}`;
      await add(shared(), source, "words", team(group));
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      await putBack(shared(), emptyShared);
      await shared().startRestore(id, "test");
      // Restoring, its parts recorded with no count of memories.
      await inStore((sql) => {
        sql.exec(
          "UPDATE export_parts SET memories = NULL WHERE export = ?",
          id
        );
      });
      const restore = await restoreSettled(id);

      expect({
        state: restore?.state,
        versions: await inStore(
          (sql) =>
            sql
              .exec<{ count: number }>(
                "SELECT count(*) AS count FROM source_versions"
              )
              .one().count
        ),
      }).toStrictEqual({ state: "failed", versions: 0 });
    });

    it("fails an export written with no stamp or bound of change keys, rather than finish it as whole without memories (threat 10)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const source = `test:${unique()}`;
      await add(shared(), source, "words", team(group));
      await shared().addMemories({
        change: unique(),
        access: team(group),
        entities: [customer()],
        memories: [drawn(source, "Acme said words")],
      });
      const { id } = await shared().startExport("test");
      // Written, with no stamp or bound of change keys.
      await inStore((sql) => {
        sql.exec(
          "UPDATE exports SET stamp = NULL, changes_up_to = NULL WHERE id = ?",
          id
        );
      });
      const status = await settled(shared(), id);
      for (let ticks = 0; ticks < 3; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await tick(shared());
      }

      expect({
        state: status?.state,
        files: await keysUnder(`exports/${id}/`),
      }).toStrictEqual({ state: "failed", files: [] });
    });

    it("fails a restore whose memory an add would refuse, and writes nothing of it (threat 6)", async () => {
      await putBack(shared(), emptyShared);
      const group = `team:${unique()}`;
      const person = `person:${unique()}`;
      await add(shared(), `test:${unique()}`, "words", team(group));
      await shared().addMemories({
        change: unique(),
        access: team(group),
        entities: [customer()],
        memories: [
          {
            about: "c",
            type: "fact",
            statement: "Acme likes mail",
            ...said(person),
          },
        ],
      });
      const { id } = await shared().startExport("test");
      await settled(shared(), id);
      // The memory made into an instruction to a group: an add refuses an
      // instruction anyone but its writer may read.
      await rewriteParts(id, (body) =>
        body.replace('"type":"fact"', '"type":"instruction"')
      );
      await putBack(shared(), emptyShared);
      await shared().startRestore(id, "test");
      const restore = await restoreSettled(id);

      expect({
        state: restore?.state,
        held: await inStore(
          (sql) =>
            sql
              .exec<{ count: number }>(
                `SELECT (SELECT count(*) FROM memories)
                  + (SELECT count(*) FROM source_versions) AS count`
              )
              .one().count
        ),
      }).toStrictEqual({ state: "failed", held: 0 });
    });
  });
});
