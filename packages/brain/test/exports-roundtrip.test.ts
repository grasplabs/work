// A round trip of the company's export (exports.ts, restore.ts, GRA-1840),
// generative: small stores of memories, made by a seeded random series of
// adds, confirmations, retirements, new versions and erasures, exported,
// restored into an empty store, and every public read compared for three
// readers. The seeds are fixed, chosen so that together they make every
// feature below at least once, which the test checks: a generator changed
// so that a seed no longer makes one fails here, not silently.
import { changeTaken } from "@grasp-os/brain/contract";
import type {
  Access,
  NewEntity,
  NewMemory,
  PersonReader,
} from "@grasp-os/brain/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import {
  differences,
  everyRead,
  exportSettled,
  restoredAfterLoss,
  tick,
} from "./export-reads.ts";
import type { Store } from "./export-reads.ts";
import { copyOf, kill, restore } from "./store-copy.ts";
import type { Copy } from "./store-copy.ts";

const shared = (): Store => env.BRAIN_STORE.getByName("brain");

/** What a call is refused with while a replay of the ledger goes on. */
const catchingUp = "The Brain is applying its erasure ledger after a restore";

/**
 * The seeds the test runs: together they make every feature. Seeds 1 to
 * 40 were each run once when these were chosen, and all passed; of them,
 * only 30 settles a fact sources disagree on (a confirmation). 28 relates
 * a person known by id to themself, with more names than an entity of an
 * add takes, since two of an add sharing an email no longer make one.
 * 44 writes a newer fact of the same lineage on the same explicit
 * anchor. A reader can also see a replacement across distinct anchors.
 */
const seeds = [9, 25, 28, 30, 44];

/** What a store a seed makes may hold, each checked to be made by some seed. */
const features = [
  "a one-value attribute",
  "a many-value attribute",
  "a relation",
  "a memory with no attribute",
  "a memory drawn from a source",
  "three writers",
  "a lineage's newer memory ending an older one",
  "a contested fact",
  "a confirmation",
  "a retirement",
  "an extraction mark",
  "an entity linked by its id",
  "an entity linked by its email",
  "more names for one entity from one memory than one entity of an add takes",
  "a source narrowed after its memories",
  "an erased source",
  "a source removed with its history",
  "a key removed before its first version",
] as const;
type Feature = (typeof features)[number];

/** The Park–Miller generator's modulus and multiplier (MINSTD). */
const modulus = 2_147_483_647;
const multiplier = 48_271;

/** A seeded series of numbers in [0, 1): MINSTD, plain arithmetic. */
const seriesOf = (seed: number): (() => number) => {
  let state = (seed % (modulus - 1)) + 1;
  return (): number => {
    state = (state * multiplier) % modulus;
    return (state - 1) / (modulus - 1);
  };
};

const names = ["Acme", "Acme BV", "Beta", "Gamma"];

/** What a seed's series of operations works with, and what it made so far. */
interface Series {
  seed: number;
  random: () => number;
  pick: <T>(items: readonly T[]) => T;
  tag: string;
  people: string[];
  readers: PersonReader[];
  accesses: Access[];
  emails: string[];
  sources: { source: string; versions: number }[];
  known: string[];
  /** Of those, the people's. */
  knownPeople: string[];
  memories: { id: string; writer: string | null }[];
  made: Set<Feature>;
}

/** The series of seed `seed`, before any operation. */
const seriesFor = (seed: number): Series => {
  const random = seriesOf(seed);
  const pick = <T>(items: readonly T[]): T => {
    const item = items[Math.floor(random() * items.length)];
    if (item === undefined) {
      throw new Error("Picked from nothing");
    }
    return item;
  };
  const tag = `${seed}-${crypto.randomUUID().slice(0, 8)}`;
  const groups = [`team:one-${tag}`, `team:two-${tag}`];
  const [one = "", two = ""] = groups;
  const people = ["p1", "p2", "p3"].map((person) => `${person}-${tag}`);
  return {
    seed,
    random,
    pick,
    tag,
    people,
    readers: people.map((person, index) => ({
      person,
      groups: [[one], [one, two], [two]][index] ?? [],
    })),
    accesses: groups.map((group) => ({ kind: "audience", group })),
    emails: [`a@${tag}.test`, `b@${tag}.test`],
    sources: Array.from({ length: 3 }, (_, index) => ({
      source: `test:${tag}-${index}`,
      versions: 1,
    })),
    known: [],
    knownPeople: [],
    memories: [],
    made: new Set(),
  };
};

/** An entity of an add: a name, perhaps an email, perhaps a known id. */
const entityOf = (
  { random, pick, emails, known }: Series,
  key: string,
  kind: "customer" | "person"
): NewEntity => ({
  key,
  kind,
  names: [pick(names)],
  identifiers: random() < 0.6 ? [{ type: "email", value: pick(emails) }] : [],
  ...(known.length > 0 && random() < 0.3 ? { id: pick(known) } : {}),
});

/** A memory of shape `shape` resting on `basis` by `speaker`. */
const memoryOf = (
  series: Series,
  shape: number,
  basis: NewMemory["basis"],
  speaker: NewMemory["speaker"]
): { entities: NewEntity[]; memory: NewMemory } => {
  const { pick, tag } = series;
  const about = entityOf(series, "c", "customer");
  if (shape < 0.35) {
    const value = pick(["active", "churned", "trial"]);
    return {
      entities: [about],
      memory: {
        about: "c",
        attribute: "status",
        value,
        type: "fact",
        statement: `status ${value} ${tag}`,
        speaker,
        basis,
      },
    };
  }
  if (shape < 0.55) {
    const value = pick(["sso", "audit"]);
    return {
      entities: [about],
      memory: {
        about: "c",
        attribute: "requirement",
        value,
        type: "fact",
        statement: `requires ${value} ${tag}`,
        speaker,
        basis,
      },
    };
  }
  if (shape < 0.75) {
    return {
      entities: [about, entityOf(series, "p", "person")],
      memory: {
        about: "c",
        attribute: "contact",
        object: "p",
        type: "fact",
        statement: `contact ${tag}`,
        speaker,
        basis,
      },
    };
  }
  if (shape < 0.85) {
    // Two people of the add by one known id: one entity, which the memory
    // names twice, with all their names. With none known yet, two by one
    // email, the related one a new entity: no add relates an entity to
    // itself on evidence (remember.ts `entityRowsOf`).
    const email = { type: "email" as const, value: `boss@${tag}.test` };
    const id =
      series.knownPeople.length > 0 ? pick(series.knownPeople) : undefined;
    const many = (key: string): NewEntity => ({
      key,
      kind: "person",
      names: Array.from({ length: 20 }, (_, index) => `${key} ${index}`),
      identifiers: [email],
      ...(id === undefined ? {} : { id }),
    });
    return {
      entities: [many("m"), many("n")],
      memory: {
        about: "m",
        attribute: "manager",
        object: "n",
        type: "fact",
        statement: `manages ${tag}`,
        speaker,
        basis,
      },
    };
  }
  return {
    entities: [about],
    memory: {
      about: "c",
      type: "decision",
      statement: `decided ${pick(names)} ${tag}`,
      speaker,
      basis,
    },
  };
};

/** Operation `operation` of the series: an add of a memory. */
const addOne = async (series: Series, operation: number): Promise<void> => {
  const { random, pick, people, sources, tag, accesses, readers } = series;
  const writer = random() < 0.5 ? pick(people) : null;
  const drawnFrom = pick(sources);
  const basis: NewMemory["basis"] =
    writer === null
      ? {
          kind: "source",
          source: drawnFrom.source,
          version: 1 + Math.floor(random() * drawnFrom.versions),
          quote: "words",
        }
      : { kind: "writer", writer };
  const { entities, memory } = memoryOf(
    series,
    random(),
    basis,
    writer === null ? { kind: "system" } : { kind: "internal", person: writer }
  );
  const extracted =
    basis.kind === "source" && random() < 0.3
      ? { source: basis.source, version: basis.version }
      : undefined;
  const added = await shared().addMemories({
    change: `m${operation}-${tag}`,
    access: pick(accesses),
    entities,
    memories: [memory],
    ...(extracted === undefined ? {} : { extracted }),
    reader: pick(readers),
  });
  for (const id of Object.values(added.entities)) {
    if (!series.known.includes(id)) {
      series.known.push(id);
    }
  }
  for (const { key, kind } of entities) {
    const id = added.entities[key];
    if (kind === "person" && id !== undefined) {
      series.knownPeople.push(id);
    }
  }
  if (entities.some(({ id }) => id !== undefined)) {
    series.made.add("an entity linked by its id");
  }
  series.memories.push(...added.memories.map((id) => ({ id, writer })));
};

/** A writer retiring one of their own memories, if any. */
const retireOne = async ({
  pick,
  memories,
  readers,
}: Series): Promise<void> => {
  const theirs = memories.filter(({ writer }) => writer !== null);
  if (theirs.length === 0) {
    return;
  }
  const { id, writer } = pick(theirs);
  const reader = readers.find(({ person }) => person === writer);
  if (reader !== undefined) {
    await shared().retireMemory({
      memory: id,
      reader,
      writer: reader.person,
      change: "retire",
    });
  }
};

/** A new version of a source, sometimes no one known reads. */
const newVersion = async ({ random, pick, sources, accesses }: Series) => {
  const narrowed = pick(sources);
  narrowed.versions += 1;
  await shared().addSource({
    source: narrowed.source,
    change: `${narrowed.versions}`,
    text: `words of ${narrowed.source}, ${narrowed.versions}`,
    access: random() < 0.4 ? { kind: "none" } : pick(accesses),
  });
};

/**
 * Operation `operation` of the series: an add, a confirmation, a
 * retirement, a new version or an erasure. What the store refuses (an id
 * the reader may not name, a version erased) is part of the series;
 * anything else fails, naming the seed.
 */
const operate = async (series: Series, operation: number): Promise<void> => {
  const { random, pick, memories, readers, sources } = series;
  const chance = random();
  try {
    if (chance < 0.6) {
      await addOne(series, operation);
    } else if (chance < 0.75 && memories.length > 0) {
      // Only a contested memory takes a confirmation: from the one picked
      // on, the first the reader picked settles, drawing no more of the
      // series' randomness than one pick each.
      const start = memories.indexOf(pick(memories));
      const reader = pick(readers);
      for (const { id } of [
        ...memories.slice(start),
        ...memories.slice(0, start),
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one try at a time
        if ((await shared().confirmMemory({ memory: id, reader })) === "done") {
          break;
        }
      }
    } else if (chance < 0.88) {
      await retireOne(series);
    } else if (chance < 0.95) {
      await newVersion(series);
    } else {
      await shared().eraseSource({
        source: pick(sources).source,
        reason: "deleted",
      });
      // Counted here: the store's record of erasures also holds those its
      // ledger in the bucket replays, other seeds' among them.
      series.made.add("an erased source");
    }
  } catch (error) {
    if (!String(error).includes("efused")) {
      throw new Error(
        `Seed ${series.seed}, operation ${operation}: ${String(error)}`,
        { cause: error }
      );
    }
  }
};

/** How many of each feature the store holds now. */
const featuresHeld = async (): Promise<Record<string, number>> =>
  await runInDurableObject(shared(), (_instance, state) => {
    const count = (query: string): number =>
      state.storage.sql.exec<{ count: number }>(query).one().count;
    return {
      "a one-value attribute": count(
        "SELECT count(*) AS count FROM memories WHERE attribute = 'status'"
      ),
      "a many-value attribute": count(
        "SELECT count(*) AS count FROM memories WHERE attribute = 'requirement'"
      ),
      "a relation": count(
        "SELECT count(*) AS count FROM memories WHERE object IS NOT NULL"
      ),
      "a memory with no attribute": count(
        "SELECT count(*) AS count FROM memories WHERE attribute IS NULL"
      ),
      "a memory drawn from a source": count(
        "SELECT count(*) AS count FROM memories WHERE source IS NOT NULL"
      ),
      "three writers": Math.max(
        0,
        count(
          "SELECT count(DISTINCT writer) AS count FROM memories WHERE writer IS NOT NULL"
        ) - 2
      ),
      "a lineage's newer memory ending an older one": count(
        `SELECT count(*) AS count FROM memories AS older JOIN memories AS newer
      ON newer.entity = older.entity AND newer.attribute = older.attribute
        AND newer.lineage = older.lineage AND newer.row > older.row
        AND older.one_value = 1`
      ),
      "a contested fact": count(
        `SELECT count(*) AS count FROM memories AS first JOIN memories AS other
      ON other.entity = first.entity AND other.attribute = first.attribute
        AND other.lineage != first.lineage
        AND other.value_key != first.value_key AND first.one_value = 1`
      ),
      "a confirmation": count(
        "SELECT count(*) AS count FROM memory_confirmations"
      ),
      "a retirement": count(
        "SELECT count(*) AS count FROM memories WHERE retired_at IS NOT NULL"
      ),
      "an extraction mark": count(
        "SELECT count(*) AS count FROM memory_extractions"
      ),
      "an entity linked by its email": count(
        `SELECT count(*) AS count FROM (
        SELECT 1 FROM entity_names WHERE type = 'email'
        GROUP BY entity HAVING count(DISTINCT memory) > 1
      )`
      ),
      "more names for one entity from one memory than one entity of an add takes":
        count(
          `SELECT count(*) AS count FROM (
        SELECT 1 FROM entity_names WHERE type = 'name'
        GROUP BY entity, memory HAVING count(*) > 20
      )`
        ),
      "a source narrowed after its memories": count(
        `SELECT count(*) AS count FROM memories
      JOIN current_versions ON current_versions.source = memories.source
      JOIN source_versions ON source_versions.row = current_versions.version_row
      WHERE source_versions.version > memories.version`
      ),
      "a source removed with its history": count(
        "SELECT count(*) AS count FROM removed_sources WHERE version_row IS NOT NULL"
      ),
      "a key removed before its first version": count(
        "SELECT count(*) AS count FROM removed_sources WHERE version_row IS NULL"
      ),
    };
  });

/** A store as seed `seed` makes it, and what it holds of `features`. */
const madeBy = async (seed: number) => {
  const series = seriesFor(seed);
  const { random, pick, sources, made, readers, known, emails, tag } = series;
  for (const { source } of sources) {
    // oxlint-disable-next-line no-await-in-loop -- one source at a time
    await shared().addSource({
      source,
      change: "1",
      text: `words of ${source}`,
      access: pick(series.accesses),
    });
  }
  const operations = 12 + Math.floor(random() * 10);
  for (let operation = 0; operation < operations; operation += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one operation at a time
    await operate(series, operation);
  }
  // Removals (removal.ts), after the series, so its seeds make what they
  // made before: a source with a version, removed with its history, and a
  // key removed before any version was added under it. Both keys stay
  // closed after a restore (`keys`, read by `everyRead`).
  const removed = `test:${tag}-removed`;
  const removedEarly = `test:${tag}-removed-early`;
  await shared().addSource({
    source: removed,
    change: "1",
    text: `words of ${removed}`,
    access: pick(series.accesses),
  });
  await shared().removeSources({ sources: [removed] });
  await shared().removeSources({ sources: [removedEarly] });
  for (let ticks = 0; ticks < 3; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    await tick(shared());
  }
  const held = await featuresHeld();
  for (const feature of features) {
    if ((held[feature] ?? 0) > 0) {
      made.add(feature);
    }
  }
  return {
    made,
    asked: {
      readers,
      entities: known,
      names,
      emails,
      questions: [`status ${tag}`, "words of", "requires sso"],
      asOf: new Date(Date.now() + 60_000),
      keys: [removed, removedEarly],
    },
  };
};

describe("a company's export, round trip", () => {
  /** The shared store before any test added to it: empty. */
  let empty: Copy = { tables: [], others: [] };

  beforeAll(async () => {
    empty = await copyOf(shared());
  });

  it("answers every reader alike after an export restored into an empty store, for stores made by a fixed set of seeds", async () => {
    const outcomes: string[] = [];
    const made = new Set<Feature>();
    for (const seed of seeds) {
      // oxlint-disable-next-line no-await-in-loop -- one store at a time
      await restore(shared(), empty);
      // oxlint-disable-next-line no-await-in-loop -- one store at a time
      const store = await madeBy(seed);
      for (const feature of store.made) {
        made.add(feature);
      }
      // oxlint-disable-next-line no-await-in-loop -- one store at a time
      const before = await everyRead(shared(), store.asked);
      // oxlint-disable-next-line no-await-in-loop -- one store at a time
      const { id } = await shared().startExport("test");
      // oxlint-disable-next-line no-await-in-loop -- one store at a time
      const exported = await exportSettled(shared, id);
      const restored =
        exported === "done"
          ? // oxlint-disable-next-line no-await-in-loop -- one store at a time
            await restoredAfterLoss(shared, id, empty)
          : undefined;
      // oxlint-disable-next-line no-await-in-loop -- one store at a time
      const after = await everyRead(shared(), store.asked);
      const differ = differences(before, after);
      if (exported !== "done" || restored !== "done" || differ.length > 0) {
        outcomes.push(
          `seed ${seed}: export ${exported}, restore ${restored}, reads that differ: ${differ.join("; ")}`
        );
      }
    }

    expect({
      outcomes,
      unmade: features.filter((feature) => !made.has(feature)),
    }).toStrictEqual({ outcomes: [], unmade: [] });
  });

  it("restores each upload key's consent and the first opt-in receipt", async () => {
    await restore(shared(), empty);
    const file = {
      source: "policy",
      text: "Travel needs approval.",
      access: { kind: "audience", group: "company" },
    } as const;
    const extract = {
      priority: "upload",
      speaker: { kind: "outside" },
      saidAt: null,
      timeZone: "UTC",
    } as const;
    const add = async (change: string, consent: boolean) =>
      await shared().addSource(
        { ...file, change, ...(consent ? { extract } : {}) },
        { receipt: true }
      );
    const first = await add("first", false);
    const granted = await add("grant", true);
    const { id } = await shared().startExport("test");
    await expect(exportSettled(shared, id)).resolves.toBe("done");
    await expect(restoredAfterLoss(shared, id, empty)).resolves.toBe("done");
    await expect(add("first", true)).rejects.toThrow(changeTaken);
    await expect(add("grant", false)).rejects.toThrow(changeTaken);
    expect({
      original: await add("first", false),
      replayed: await add("grant", true),
      repeated: await add("again", true),
    }).toStrictEqual({ original: first, replayed: granted, repeated: granted });
  });

  it("keeps a thread a thread through an export, and judges a document's quotes again at its next version", async () => {
    await restore(shared(), empty);
    const access: Access = { kind: "audience", group: "company" };
    const reader: PersonReader = { person: "reader", groups: ["company"] };
    const drawnFrom = async (source: string, thread: boolean) => {
      const line = `${source} pays by card`;
      const { version } = await shared().addSource({
        source,
        change: "1",
        text: `${line}.`,
        access,
        thread,
      });
      const added = await shared().addMemories({
        change: crypto.randomUUID(),
        access,
        entities: [{ key: "c", kind: "customer", names: [`${source} Group`] }],
        memories: [
          {
            about: "c",
            type: "fact",
            statement: `${line}.`,
            speaker: { kind: "outside" },
            basis: { kind: "source", source, version, quote: line },
          },
        ],
      });
      return { source, thread, entity: added.entities.c ?? "" };
    };
    const made = [
      await drawnFrom("thread-a", true),
      await drawnFrom("doc-a", false),
    ];
    const { id } = await shared().startExport("test");
    const exported = await exportSettled(shared, id);
    const restored = await restoredAfterLoss(shared, id, empty);
    const after = [];
    for (const { source, thread, entity } of made) {
      // oxlint-disable-next-line no-await-in-loop -- one source at a time
      await shared().addSource({
        source,
        change: "2",
        text: "Something else was said.",
        access,
        thread,
      });
      // oxlint-disable-next-line no-await-in-loop -- one source at a time
      const { memories } = await shared().readMemories({
        entity,
        reader,
        history: true,
      });
      after.push(memories.map(({ endedAt }) => endedAt === null));
    }

    expect({ exported, restored, current: after }).toStrictEqual({
      exported: "done",
      restored: "done",
      current: [[true], [false]],
    });
  });

  it("finds a document's later passages by its title after its readers change and after a restore", async () => {
    await restore(shared(), empty);
    const access: Access = { kind: "audience", group: "company" };
    const terms = "The notice period is sixty days.";
    const { source } = await shared().addSource({
      source: "contract",
      change: "1",
      title: "Rotterdam depot",
      text: `${"Shipping details. ".repeat(90)}\n\n${terms}`,
      access: { kind: "audience", group: "team:one" },
    });
    const found = async () => {
      const { items } = await shared().recall({
        reader: { person: "reader", groups: ["company"] },
        question: "Rotterdam depot",
        budget: { tokens: 2000 },
      });
      return items.some(({ text }) => text === terms);
    };

    await shared().changeReaders({ source, change: "2", access });
    const shareChanged = await found();
    const { id } = await shared().startExport("test");
    const exported = await exportSettled(shared, id);
    const restored = await restoredAfterLoss(shared, id, empty);

    expect({
      shareChanged,
      exported,
      restored,
      afterRestore: await found(),
    }).toStrictEqual({
      shareChanged: true,
      exported: "done",
      restored: "done",
      afterRestore: true,
    });
  });

  it("erases a restored source and an added one again when an older copy of the store comes back, keeping what was not erased across a restart", async () => {
    await restore(shared(), empty);
    const access: Access = { kind: "audience", group: "company" };
    const reader: PersonReader = { person: "reader", groups: ["company"] };
    // Keys of this test alone: the ledger it replays is the file's.
    const [restoredSource, addedSource, keptSource] = [
      "older-copy:restored",
      "older-copy:added",
      "older-copy:kept",
    ];
    const add = async (source: string) =>
      await shared().addSource({
        source,
        change: "1",
        text: `Words of ${source}.`,
        access,
      });
    await add(restoredSource);
    await add(keptSource);
    const { id } = await shared().startExport("test");
    const exported = await exportSettled(shared, id);
    const restored = await restoredAfterLoss(shared, id, empty);
    await add(addedSource);
    // A backup holding all three, as the restore and the add left them.
    const older = await copyOf(shared());
    for (const source of [restoredSource, addedSource]) {
      // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
      await shared().eraseSource({ source, reason: "deleted" });
    }
    await restore(shared(), older);
    /** The text of `source`'s first version, once the replay is through. */
    const read = async (source: string): Promise<string | null> => {
      for (;;) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- a step of the replay a call
          const version = await shared().readVersion({
            source,
            version: 1,
            reader,
          });
          return version?.text ?? null;
        } catch (error) {
          // The one refusal a call gets while the replay goes on.
          if (!String(error).includes(catchingUp)) {
            throw error;
          }
        }
      }
    };
    const texts = [
      await read(restoredSource),
      await read(addedSource),
      await read(keptSource),
    ];
    await tick(shared());
    // What the erased versions held is deleted, not only hidden.
    const held = await runInDurableObject(shared(), (_instance, state) =>
      state.storage.sql
        .exec<{ source: string }>(
          "SELECT DISTINCT source FROM source_versions ORDER BY source"
        )
        .toArray()
        .map(({ source }) => source)
    );
    // Started again, the store answers at once, as it did.
    await kill(shared());
    const afterRestart = await Promise.all(
      [restoredSource, addedSource, keptSource].map(async (source) => {
        const version = await shared().readVersion({
          source,
          version: 1,
          reader,
        });
        return version?.text ?? null;
      })
    );

    expect({ exported, restored, texts, held, afterRestart }).toStrictEqual({
      exported: "done",
      restored: "done",
      texts: [null, null, `Words of ${keptSource}.`],
      held: [keptSource],
      afterRestart: [null, null, `Words of ${keptSource}.`],
    });
  });

  it("keeps a source several groups read, its narrowing and what was drawn from it, through an export", async () => {
    await restore(shared(), empty);
    const [kept, taken] = ["team:kept", "team:taken"];
    const both: Access = { kind: "readers", groups: [kept, taken] };
    const narrowed: Access = { kind: "readers", groups: [kept, "team:new"] };
    const line = "The lease ends in March";
    await shared().addSource({
      source: "lease",
      change: "1",
      text: `${line}.`,
      access: both,
    });
    const narrowedTo = await shared().changeReaders({
      source: "lease",
      change: "2",
      access: narrowed,
    });
    const added = await shared().addMemories({
      change: crypto.randomUUID(),
      access: narrowed,
      entities: [{ key: "l", kind: "supplier", names: ["Lease Holdings"] }],
      memories: [
        {
          about: "l",
          type: "fact",
          statement: `${line}.`,
          speaker: { kind: "outside" },
          basis: {
            kind: "source",
            source: "lease",
            version: narrowedTo?.version ?? 0,
            quote: line,
          },
        },
      ],
    });
    const readsOf = async (group: string) => {
      const reader: PersonReader = { person: `in-${group}`, groups: [group] };
      const [current, first, memories] = await Promise.all([
        shared().readCurrent({ sources: ["lease"], reader }),
        shared().readVersion({ source: "lease", version: 1, reader }),
        shared().readMemories({ entity: added.entities.l ?? "", reader }),
      ]);
      return {
        current: current.map(({ version, text }) => ({ version, text })),
        first: first?.text ?? null,
        memories: memories.memories.length,
      };
    };

    const reads = async () => ({
      kept: await readsOf(kept),
      taken: await readsOf(taken),
    });
    const before = await reads();
    const { id } = await shared().startExport("test");
    const exported = await exportSettled(shared, id);
    const restored = await restoredAfterLoss(shared, id, empty);

    expect({ before, exported, restored, after: await reads() }).toStrictEqual({
      before: {
        kept: {
          current: [{ version: 2, text: `${line}.` }],
          first: `${line}.`,
          memories: 1,
        },
        taken: { current: [], first: null, memories: 0 },
      },
      exported: "done",
      restored: "done",
      after: before,
    });
  });
});
