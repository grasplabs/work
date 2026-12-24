// A person's erasure in the shared store and a restore of a company export
// (restore.ts, people.ts; GRA-1747): an erasure recorded while her card is
// not in the store (the store lost, a restore given up or failed) is still
// whole once the export comes back, as the restore finds her cards in the
// export by the identifiers erasures closed before it writes any line.
// Each test starts from a Brain no earlier test touched (`brainAsNew`).
import type {
  Identifier,
  NewEntity,
  NewMemory,
  Reader,
} from "@grasp-os/brain/contract";
import { restoringNow } from "@grasp-os/brain/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { identifierSubjectOf } from "../src/people.ts";
import type { BrainStore } from "../src/store.ts";
import { exportSettled } from "./export-reads.ts";
import { tick } from "./quiet-host.ts";
import { copyOf, restore } from "./store-copy.ts";
import type { Copy } from "./store-copy.ts";

type Store = DurableObjectStub<BrainStore>;
const shared = (): Store => env.BRAIN_STORE.getByName("brain");
const unique = (name: string): string => `${name}${crypto.randomUUID()}`;
// Keep the markers alphabetic for search and equal in length for raw
// substring checks. Dropping digits could leave "wee" inside a second mark.
let wordIndex = 0;
const word = (): string => {
  wordIndex += 1;
  return `w${String(wordIndex)
    .padStart(10, "0")
    .replaceAll(/\d/gu, (digit) => String.fromCodePoint(97 + Number(digit)))}`;
};
const email = (local: string): Identifier => ({
  type: "email",
  value: `${local}@acme.test`,
});
const fromApp = (
  about: string,
  statement: string,
  extra: Partial<NewMemory> = {}
): NewMemory => ({
  about,
  type: "fact",
  statement,
  speaker: { kind: "agent", agent: "app:hr" },
  basis: { kind: "writer", writer: "app:hr" },
  ...extra,
});
const erase = async (person: string, identifiers: Identifier[]) => {
  await shared().erasePersonShared({
    person,
    identifiers,
    reason: "person_erased",
  });
};
const erased = async (person: string, identifiers: Identifier[]) =>
  await erase(person, identifiers)
    .then(() => "erased")
    .catch(String);

/**
 * A company's Brain: Anna's card by her name first, her address on it in a
 * later memory, Bob and Carl reporting to her; Greta's card holding Anna's
 * address too; a project holding it; Dora with her own address; and what
 * is no one's.
 */
const world = async () => {
  const group = unique("g");
  const reader: Reader = { person: unique("reader-"), groups: [group] };
  const anna = unique("anna-");
  const dora = unique("dora-");
  const annaLocal = word();
  const doraLocal = word();
  const annaName = `Anna ${word()}`;
  const doraName = `Dora ${word()}`;
  const bobName = `Bob ${word()}`;
  const gretaName = `Greta ${word()}`;
  const projectName = `Audit ${word()}`;
  // A marker for each memory of the world, by what it says.
  const mark = (): string => `mk${word()}`;
  const marker = {
    unrelated: mark(),
    nameOnly: mark(),
    tea: mark(),
    bobReports: mark(),
    address: mark(),
    budgets: mark(),
    carlReports: mark(),
    gretaSales: mark(),
    gretaDesk: mark(),
    projectBudget: mark(),
    projectContact: mark(),
    doraLegal: mark(),
    doraSigns: mark(),
    doraReviews: mark(),
    projectEnds: mark(),
    bobChess: mark(),
  };
  const add = async (entities: NewEntity[], memories: NewMemory[]) =>
    await shared().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group },
      reader,
      entities,
      memories,
    });
  const first = await add(
    [{ key: "p", kind: "project", names: [projectName] }],
    [fromApp("p", `${projectName} starts ${marker.unrelated}`)]
  );
  const project = first.entities.p ?? "";
  const named = await add(
    [{ key: "a", kind: "person", names: [annaName] }],
    [fromApp("a", `${annaName} is on leave ${marker.nameOnly}`)]
  );
  const annaCard = named.entities.a ?? "";
  const bob = await add(
    [{ key: "b", kind: "person", names: [bobName] }],
    [fromApp("b", `${bobName} plays chess ${marker.bobChess}`)]
  );
  const bobCard = bob.entities.b ?? "";
  await add(
    [{ key: "a", id: annaCard, kind: "person" }],
    [fromApp("a", `${annaName} likes tea ${marker.tea}`)]
  );
  await add(
    [
      { key: "b", id: bobCard, kind: "person" },
      { key: "a", id: annaCard, kind: "person" },
    ],
    [
      fromApp("b", `${bobName} reports to ${annaName} ${marker.bobReports}`, {
        attribute: "manager",
        object: "a",
      }),
    ]
  );
  await add(
    [
      {
        key: "a",
        id: annaCard,
        kind: "person",
        identifiers: [email(annaLocal)],
      },
    ],
    [fromApp("a", `${annaName} leads finance ${marker.address}`)]
  );
  await add(
    [{ key: "a", id: annaCard, kind: "person" }],
    [fromApp("a", `${annaName} approves budgets ${marker.budgets}`)]
  );
  await add(
    [
      { key: "c", kind: "person", names: [`Carl ${word()}`] },
      { key: "a", id: annaCard, kind: "person" },
    ],
    [
      fromApp("c", `Carl reports to ${annaName} ${marker.carlReports}`, {
        attribute: "manager",
        object: "a",
      }),
    ]
  );
  const greta = await add(
    [{ key: "g", kind: "person", names: [gretaName] }],
    [fromApp("g", `${gretaName} runs sales ${marker.gretaSales}`)]
  );
  const gretaCard = greta.entities.g ?? "";
  await add(
    [
      {
        key: "g",
        id: gretaCard,
        kind: "person",
        identifiers: [email(annaLocal)],
      },
    ],
    [fromApp("g", `${gretaName} owns the desk ${marker.gretaDesk}`)]
  );
  await add(
    [{ key: "p", id: project, kind: "project" }],
    [fromApp("p", `${projectName} budget ${marker.projectBudget}`)]
  );
  await add(
    [
      {
        key: "p",
        id: project,
        kind: "project",
        identifiers: [email(annaLocal)],
      },
    ],
    [fromApp("p", `${projectName} contact ${marker.projectContact}`)]
  );
  const legal = await add(
    [{ key: "d", kind: "person", names: [doraName] }],
    [fromApp("d", `${doraName} works in legal ${marker.doraLegal}`)]
  );
  const doraCard = legal.entities.d ?? "";
  await add(
    [
      {
        key: "d",
        id: doraCard,
        kind: "person",
        identifiers: [email(doraLocal)],
      },
    ],
    [fromApp("d", `${doraName} signs ${marker.doraSigns}`)]
  );
  await add(
    [{ key: "d", id: doraCard, kind: "person" }],
    [fromApp("d", `${doraName} reviews ${marker.doraReviews}`)]
  );
  await add(
    [
      {
        key: "p",
        id: project,
        kind: "project",
        identifiers: [{ type: "ref", value: `projects:${project}` }],
      },
    ],
    [fromApp("p", `${projectName} ends ${marker.projectEnds}`)]
  );
  return {
    reader,
    anna,
    dora,
    annaLocal,
    doraLocal,
    annaName,
    doraName,
    bobName,
    gretaName,
    projectName,
    marker,
    cards: [annaCard, bobCard, gretaCard, doraCard, project],
  };
};
type World = Awaited<ReturnType<typeof world>>;

const exportNow = async (): Promise<string> => {
  const { id } = await shared().startExport("test");
  await expect(exportSettled(shared, id)).resolves.toBe("done");
  return id;
};

/** Ticks, an hour apart (past a retry's wait), until the restore of `id` is no longer running: its state then. */
const restoreEnded = async (id: string): Promise<string | undefined> => {
  for (let ticks = 0; ticks < 40; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one tick after another
    const status = await shared().restoreStatus(id);
    if (status?.state !== "running") {
      return status?.state;
    }
    // oxlint-disable-next-line no-await-in-loop -- one tick after another
    await tick(shared(), { at: new Date(Date.now() + ticks * 3_600_000) });
  }
  return "running";
};

/** Lose the queue item and let the next tick settle the restore. */
const stopRestore = async (id: string): Promise<string | undefined> => {
  await runInDurableObject(shared(), (_instance, state) => {
    state.storage.sql.exec(
      "DELETE FROM work_items WHERE kind = 'brain.restore'"
    );
  });
  await tick(shared());
  const status = await shared().restoreStatus(id);
  return status?.state;
};

/** Starts restoring `id`, and lets it fail before it writes anything: its item gone, settled as failed by the tick. */
const failedRestore = async (id: string): Promise<string | undefined> => {
  await shared().startRestore(id, "test");
  return await stopRestore(id);
};

/** What the export `id` serves once a restore of it is through: its state, the files it lists, and a file. */
const servedOf = async (id: string) => {
  const status = await shared().exportStatus({ id });
  const manifest = await shared().exportFile({ id, file: "manifest.json" });
  return { state: status?.state, files: status?.files.length, manifest };
};
const refusedForGood = { state: "erased", files: 0, manifest: null };

/** Every read a teammate makes of the world, as text. */
const reads = async (w: World): Promise<string> => {
  const store = shared();
  const { reader } = w;
  const all = await Promise.all([
    ...w.cards.flatMap((entity) => [
      store.readMemories({ entity, reader, history: true }),
      store.readEntity({ entity, reader }),
      store.readEntityNames({ entity, reader }),
      store.readCard({ entity, reader }),
    ]),
    ...[w.annaName, w.doraName, w.bobName, w.gretaName, w.projectName].map(
      async (name) => await store.findEntities({ reader, name })
    ),
    store.findEntities({ reader, identifier: email(w.annaLocal) }),
    store.findEntities({ reader, identifier: email(w.doraLocal) }),
    store.findEntities({ reader, kind: "person" }),
    store.recall({
      question: `${w.annaName} ${w.doraName} ${w.bobName}`,
      reader,
      budget: { tokens: 4000 },
    }),
  ]);
  return JSON.stringify(all);
};

/** A new export's lines, as text. */
const exported = async (): Promise<string> => {
  const id = await exportNow();
  const status = await shared().exportStatus({ id });
  const files = await Promise.all(
    (status?.files ?? []).map(
      async (file) => (await shared().exportFile({ id, file })) ?? ""
    )
  );
  return files.join("\n");
};

/** The rows of memories and names that hold any of `needles`. */
const rowsHolding = async (needles: readonly string[]): Promise<string[]> =>
  await runInDurableObject(shared(), (_instance, state) =>
    ["memories", "entity_names"]
      .flatMap((table) =>
        state.storage.sql
          .exec(`SELECT * FROM "${table}"`)
          .toArray()
          .flatMap((row) =>
            needles
              .filter((needle) => JSON.stringify(row).includes(needle))
              .map((needle) => `${table}:${needle}`)
          )
      )
      .toSorted()
  );

/** What is left of the erased (Anna, and Dora when `dora`) and of what is no one's, once the tick ran. */
const leftOf = async (w: World, dora: boolean) => {
  await tick(shared());
  await tick(shared());
  const seen = await reads(w);
  const text = await exported();
  const { marker } = w;
  const hers: string[] = [
    marker.nameOnly,
    marker.tea,
    marker.bobReports,
    marker.address,
    marker.budgets,
    marker.carlReports,
    w.annaName,
    w.annaLocal,
    marker.gretaSales,
    marker.gretaDesk,
    w.gretaName,
    ...(dora
      ? [
          marker.doraLegal,
          marker.doraSigns,
          marker.doraReviews,
          w.doraName,
          w.doraLocal,
        ]
      : []),
  ];
  const kept = [
    marker.unrelated,
    marker.projectBudget,
    marker.projectContact,
    marker.projectEnds,
    marker.bobChess,
    w.projectName,
    w.bobName,
  ];
  return {
    seen: hers.filter((needle) => seen.includes(needle)),
    exported: hers.filter((needle) => text.includes(needle)),
    rows: await rowsHolding(hers),
    kept: kept.filter((needle) => !seen.includes(needle)),
    keptExported: kept.filter((needle) => !text.includes(needle)),
  };
};
const gone = {
  seen: [],
  exported: [],
  rows: [],
  kept: [],
  keptExported: [],
};

/**
 * A company's Brain where her address comes late: her card by name, Bob's
 * and Carl's relations to her, then enough of a project's memories to fill
 * a part of an export, then her address on her card and on Greta's.
 */
const lateWorld = async (
  anotherMention: boolean | "namesake" | "same address" = false
) => {
  const group = unique("g");
  const reader: Reader = { person: unique("reader-"), groups: [group] };
  const local = word();
  const name = `Anna ${word()}`;
  const gretaName = `Greta ${word()}`;
  const doraName = `Dora ${word()}`;
  const doraLocal = word();
  const filler = `Filler ${word()}`;
  const mark = (): string => `mk${word()}`;
  const marker = {
    nameOnly: mark(),
    bobReports: mark(),
    carlReports: mark(),
    address: mark(),
    gretaDesk: mark(),
    bobChess: mark(),
    doraNameOnly: mark(),
    doraAddress: mark(),
  };
  const add = async (entities: NewEntity[], memories: NewMemory[]) =>
    await shared().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group },
      reader,
      entities,
      memories,
    });
  const dora = await add(
    [{ key: "d", kind: "person", names: [doraName] }],
    [fromApp("d", `${doraName} works in legal ${marker.doraNameOnly}`)]
  );
  const her = await add(
    [{ key: "a", kind: "person", names: [name] }],
    [fromApp("a", `${name} is on leave ${marker.nameOnly}`)]
  );
  const card = her.entities.a ?? "";
  if (typeof anotherMention === "string") {
    const alias = `Annie ${word()}`;
    await add(
      [{ key: "a", id: card, kind: "person", names: [alias] }],
      [fromApp("a", "Uses another name")]
    );
    await add(
      [
        {
          key: "a",
          kind: "person",
          names: [anotherMention === "namesake" ? alias : name],
        },
      ],
      [fromApp("a", "Chairs the committee")]
    );
    if (anotherMention === "namesake") {
      await add(
        [{ key: "a", kind: "person", names: [name] }],
        [fromApp("a", "Unclear which person")]
      );
    }
    await add(
      [
        {
          key: "b",
          kind: "person",
          names: [name],
          identifiers: [email(anotherMention === "namesake" ? word() : local)],
        },
      ],
      [fromApp("b", "Runs operations")]
    );
  } else if (anotherMention) {
    // A separate anchor linked by name before either address is written.
    await add(
      [{ key: "a", kind: "person", names: [name] }],
      [fromApp("a", `${name} chairs the committee`)]
    );
  }
  const bob = await add(
    [
      { key: "b", kind: "person", names: [`Bob ${word()}`] },
      { key: "a", id: card, kind: "person" },
    ],
    [
      fromApp("b", `Bob plays chess ${marker.bobChess}`),
      fromApp("b", `Bob reports to ${name} ${marker.bobReports}`, {
        attribute: "manager",
        object: "a",
      }),
    ]
  );
  await add(
    [
      { key: "c", kind: "person", names: [`Carl ${word()}`] },
      { key: "a", id: card, kind: "person" },
    ],
    [
      fromApp("c", `Carl reports to ${name} ${marker.carlReports}`, {
        attribute: "manager",
        object: "a",
      }),
    ]
  );
  const project = await add(
    [{ key: "f", kind: "project", names: [filler] }],
    [fromApp("f", `${filler} begins`)]
  );
  for (let batch = 0; batch < 6; batch += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one add after another
    await add(
      [{ key: "f", id: project.entities.f ?? "", kind: "project" }],
      Array.from({ length: 90 }, (_, n) =>
        fromApp("f", `${filler} step ${batch} ${n}`)
      )
    );
  }
  const privateAddress: Identifier = {
    type: "email",
    value: `${word()}@private.test`,
  };
  await add(
    [
      {
        key: "a",
        id: card,
        kind: "person",
        identifiers: [email(local), privateAddress],
      },
    ],
    [fromApp("a", `${name} leads finance ${marker.address}`)]
  );
  await add(
    [
      {
        key: "d",
        id: dora.entities.d ?? "",
        kind: "person",
        identifiers: [email(doraLocal)],
      },
    ],
    [fromApp("d", `${doraName} signs ${marker.doraAddress}`)]
  );
  // Her card in another group, with another address of hers, only in that
  // late part: never written if it fails.
  const otherAddress: Identifier = {
    type: "email",
    value: `${word()}@private.test`,
  };
  await shared().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: unique("g") },
    entities: [
      {
        key: "o",
        kind: "person",
        names: [name],
        identifiers: [email(local), otherAddress],
      },
    ],
    memories: [fromApp("o", `${name} chairs the board ${mark()}`)],
  });
  // Erik, whose card is only in that late part: never written if it fails.
  await add(
    [
      {
        key: "e",
        kind: "person",
        names: [`Erik ${word()}`],
        identifiers: [email(word())],
      },
    ],
    [fromApp("e", `Erik joins finance ${word()}`)]
  );
  await add(
    [
      {
        key: "g",
        kind: "person",
        names: [gretaName],
        identifiers: [email(local)],
      },
    ],
    [fromApp("g", `${gretaName} owns the desk ${marker.gretaDesk}`)]
  );
  return {
    reader,
    anna: unique("anna-"),
    local,
    name,
    marker,
    cards: [card, bob.entities.b ?? "", project.entities.f ?? ""],
    group,
    privateAddress,
    otherAddress,
    dora: {
      person: unique("dora-"),
      local: doraLocal,
      name: doraName,
      card: dora.entities.d ?? "",
    },
  };
};
type LateWorld = Awaited<ReturnType<typeof lateWorld>>;

/** How many cards a restore's check recorded by `identifier` the store still keeps (`restore_cards`), or by any when none is named. */
const cardsKept = async (identifier?: Identifier): Promise<number> => {
  const subject =
    identifier === undefined ? null : await identifierSubjectOf(identifier);
  return await runInDurableObject(
    shared(),
    (_instance, state) =>
      state.storage.sql
        .exec(
          "SELECT 1 FROM restore_cards WHERE ?1 IS NULL OR subject = ?1",
          subject
        )
        .toArray().length
  );
};

/** What of Dora any read or raw row of the store shows. */
const doraLeft = async (w: LateWorld): Promise<string[]> => {
  const store = shared();
  const { reader } = w;
  const seen = JSON.stringify(
    await Promise.all([
      store.readMemories({ entity: w.dora.card, reader, history: true }),
      store.readEntityNames({ entity: w.dora.card, reader }),
      store.findEntities({ reader, name: w.dora.name }),
      store.findEntities({ reader, kind: "person" }),
      store.recall({ question: w.dora.name, reader, budget: { tokens: 4000 } }),
    ])
  );
  const raw = await runInDurableObject(shared(), (_instance, state) =>
    JSON.stringify([
      ...state.storage.sql.exec("SELECT * FROM memories").toArray(),
      ...state.storage.sql.exec("SELECT * FROM entity_names").toArray(),
    ])
  );
  const needles = [
    w.dora.name,
    w.dora.local,
    w.marker.doraNameOnly,
    w.marker.doraAddress,
  ];
  return needles.filter(
    (needle) => seen.includes(needle) || raw.includes(needle)
  );
};

/** How many rows of `restore_cards` name a card the store holds nothing of. */
const cardsNotHeld = async (): Promise<number> =>
  await runInDurableObject(
    shared(),
    (_instance, state) =>
      state.storage.sql
        .exec(
          "SELECT 1 FROM restore_cards WHERE entity NOT IN (SELECT id FROM entities)"
        )
        .toArray().length
  );

/** How many files of export `id` the bucket holds. */
const filesInBucket = async (id: string): Promise<number> => {
  const listed = await env.BRAIN_OBJECTS.list();
  return listed.objects.filter(({ key }) => key.includes(`exports/${id}/`))
    .length;
};

/** What export `id` serves now: the files it lists, and its manifest. */
const servedNow = async (id: string) => {
  const status = await shared().exportStatus({ id });
  const manifest = await shared().exportFile({ id, file: "manifest.json" });
  return { files: status?.files.length ?? 0, manifest };
};

/** What of her any read or raw row of the store shows. */
const herLeft = async (w: LateWorld): Promise<string[]> => {
  const store = shared();
  const { reader } = w;
  const seen = JSON.stringify(
    await Promise.all([
      ...w.cards.flatMap((entity) => [
        store.readMemories({ entity, reader, history: true }),
        store.readEntityNames({ entity, reader }),
        store.readCard({ entity, reader }),
      ]),
      store.findEntities({ reader, name: w.name }),
      store.findEntities({ reader, identifier: email(w.local) }),
      store.findEntities({ reader, kind: "person" }),
      store.recall({ question: w.name, reader, budget: { tokens: 4000 } }),
    ])
  );
  const raw = await runInDurableObject(shared(), (_instance, state) =>
    JSON.stringify([
      ...state.storage.sql.exec("SELECT * FROM memories").toArray(),
      ...state.storage.sql.exec("SELECT * FROM entity_names").toArray(),
    ])
  );
  const needles = [
    w.name,
    w.local,
    w.marker.nameOnly,
    w.marker.bobReports,
    w.marker.carlReports,
    w.marker.address,
    w.marker.gretaDesk,
  ];
  return [
    ...needles
      .filter((needle) => seen.includes(needle))
      .map((n) => `read:${n}`),
    ...needles.filter((needle) => raw.includes(needle)).map((n) => `raw:${n}`),
  ];
};

/** Stop the restore as it first reaches a marked part in the given pass. */
const holdRestoreAt = async (
  id: string,
  marker: string,
  pass: "check" | "write"
): Promise<void> => {
  const held = new Set<string>();
  const bucket = env.BRAIN_OBJECTS;
  const partReads = new Map<string, number>();
  Reflect.set(env, "BRAIN_OBJECTS", {
    head: async (key: string) => await bucket.head(key),
    list: async (options: R2ListOptions) => await bucket.list(options),
    put: async (key: string, value: string) => await bucket.put(key, value),
    delete: async (keys: string | string[]) => {
      await bucket.delete(keys);
    },
    get: async (key: string) => {
      const object = await bucket.get(key);
      if (key.includes(`exports/${id}/part-`) && object !== null) {
        const text = await object.text();
        const seen = (partReads.get(key) ?? 0) + 1;
        partReads.set(key, seen);
        if (text.includes(marker) && (pass === "check" || seen >= 2)) {
          held.add(key);
          throw new Error("held by the test");
        }
        return await bucket.get(key);
      }
      return object;
    },
  });
  try {
    await shared().startRestore(id, "test");
    for (let ticks = 0; ticks < 8 && held.size === 0; ticks += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one tick after another
      await tick(shared());
    }
    expect(held.size).toBe(1);
  } finally {
    Reflect.set(env, "BRAIN_OBJECTS", bucket);
  }
};

/**
 * Restores export `id` until its write pass reaches the part holding her
 * address, which never reads then; its item then gone, the tick settles it
 * as failed. The parts before are written.
 */
const failedAtHerAddress = async (
  id: string,
  local: string
): Promise<string | undefined> => {
  await holdRestoreAt(id, local, "write");
  return await stopRestore(id);
};

/**
 * The store put back as `empty` and every file of the bucket deleted: a
 * Brain no earlier test of the file touched. The bucket outlives a
 * restore of the store: without this, it kept every earlier test's
 * exports and erasure ledger, which each restore replays, and the
 * file's later tests took three times as long as alone (0.8 s against
 * 0.24 s locally), past 5 s on a loaded CI runner. And a
 * test cut at its timeout left its restore running for the next test,
 * and for its own retry, to be refused by.
 */
const brainAsNew = async (empty: Copy): Promise<void> => {
  await restore(shared(), empty);
  const bucket = env.BRAIN_OBJECTS;
  let listed = await bucket.list();
  for (;;) {
    const keys = listed.objects.map(({ key }) => key);
    if (keys.length > 0) {
      // oxlint-disable-next-line no-await-in-loop -- a page at a time
      await bucket.delete(keys);
    }
    if (!listed.truncated) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    listed = await bucket.list({ cursor: listed.cursor });
  }
};

/** An undeclared card whose two mentions land in separate export parts. */
const employeeExport = async (
  firstIdentifiers: Identifier[],
  laterIdentifiers: Identifier[]
) => {
  const group = unique("staff");
  const reader = { person: null, groups: [group] };
  const add = async (entity: NewEntity, memories: NewMemory[]) =>
    await shared().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group },
      entities: [entity],
      memories,
    });
  const employee = { key: "a", kind: "employee" };
  const first = await add(
    { ...employee, names: ["Alice Smith"], identifiers: firstIdentifiers },
    [fromApp("a", "Handles orders")]
  );
  const entity = first.entities.a ?? "";
  // Fill the first 500-row memory part before the next identifier.
  for (let batch = 0; batch < 6; batch += 1) {
    // oxlint-disable-next-line no-await-in-loop -- preserve export order
    await add(
      { key: "p", kind: "project", names: ["Orders"] },
      Array.from({ length: 90 }, (_, n) => fromApp("p", `Order ${batch} ${n}`))
    );
  }
  await add({ ...employee, id: entity, identifiers: laterIdentifiers }, [
    fromApp("a", "Handles returns"),
  ]);
  const id = await exportNow();
  return { id, entity, reader, add };
};

describe("a person's erasure and restores", () => {
  /** The shared store before any test of this file added to it: empty. */
  let empty: Copy = { tables: [], others: [] };
  beforeAll(async () => {
    empty = await copyOf(shared());
  });
  beforeEach(async () => {
    await brainAsNew(empty);
  });

  describe("a person's erasure and a restore of a company export", () => {
    it.each(["independent reference", "second contact", "no identifier"])(
      "waits for the later part with %s when replaying an erasure during checking",
      async (later) => {
        const alice = email("alice");
        const bob = email("bob");
        const independent = later === "independent reference";
        const reference: Identifier = { type: "ref", value: "hr:emp-1" };
        const identifiers =
          later === "no identifier" ? [] : [independent ? reference : bob];
        const { id, entity, reader } = await employeeExport(
          [alice],
          identifiers
        );
        await restore(shared(), empty);
        await holdRestoreAt(id, "Handles returns", "check");
        const checking = await copyOf(shared());
        expect(
          checking.tables.find(({ name }) => name === "restores")?.rows
        ).toMatchObject([{ checked: 1, state: "running" }]);

        // A live erasure is refused during restore. Roll back to this point
        // with the erasure in the ledger, so replay lands between checks.
        await restore(shared(), empty);
        await erase("alice", [alice]);
        if (later === "second contact") {
          await erase("bob", [bob]);
        }
        await restore(shared(), checking);
        await expect(restoreEnded(id)).resolves.toBe("done");
        const { memories } = await shared().readMemories({ entity, reader });
        const { names } = await shared().readEntityNames({ entity, reader });
        expect(
          memories.map(({ statement }) => statement).toSorted()
        ).toStrictEqual(
          independent ? ["Handles orders", "Handles returns"] : []
        );
        expect(names.map(({ value }) => value).toSorted()).toStrictEqual(
          independent ? ["Alice Smith", "hr:emp-1"] : []
        );
      }
    );

    it.each(["lost work item", "damaged part"])(
      "keeps an independently identified card on ledger replay after a failed check (%s)",
      async (failure) => {
        const alice = email("alice");
        const reference: Identifier = { type: "ref", value: "hr:emp-1" };
        const { id, entity, reader } = await employeeExport(
          [alice],
          [reference]
        );
        await restore(shared(), empty);
        await holdRestoreAt(id, "Handles returns", "check");
        await expect(cardsNotHeld()).resolves.toBe(1);
        const key = `exports/${id}/part-0001.jsonl`;
        const part = await env.BRAIN_OBJECTS.get(key);
        const body = await part?.text();
        expect(body).toContain("Handles returns");
        let state: string | undefined;
        if (failure === "lost work item") {
          state = await stopRestore(id);
        } else {
          await env.BRAIN_OBJECTS.delete(key);
          state = await restoreEnded(id);
          await env.BRAIN_OBJECTS.put(key, body ?? "");
        }
        expect(state).toBe("failed");
        const partial = await cardsNotHeld();
        await erase("alice", [alice]);

        // Only the ledger survives this loss. The later part proves the
        // card is independent, so the erasure must have taken just the email.
        await restore(shared(), empty);
        await shared().startRestore(id, "test");
        await expect(restoreEnded(id)).resolves.toBe("done");
        const { names } = await shared().readEntityNames({ entity, reader });
        expect({
          partial,
          names: names.map(({ value }) => value).toSorted(),
        }).toStrictEqual({
          partial: 0,
          names: ["Alice Smith", reference.value],
        });
      }
    );

    it.each(["first", "second"])(
      "keeps a card given a live reference after a partial restore with its email in the %s part",
      async (part) => {
        const alice = email("alice");
        const { id, entity, reader, add } = await employeeExport(
          part === "first" ? [alice] : [],
          part === "second" ? [alice] : []
        );
        await restore(shared(), empty);
        await holdRestoreAt(id, "Handles returns", "write");
        await expect(stopRestore(id)).resolves.toBe("failed");
        const reference: Identifier = { type: "ref", value: "hr:emp-1" };
        await add(
          { key: "a", kind: "employee", id: entity, identifiers: [reference] },
          [fromApp("a", "Handles invoices")]
        );
        await tick(shared());
        const status = await shared().restoreStatus(id);
        expect(status?.state).toBe("abandoned");
        await expect(cardsKept()).resolves.toBe(1);
        await erase("alice", [alice]);
        const { names } = await shared().readEntityNames({ entity, reader });
        const closed = await runInDurableObject(shared(), (_instance, state) =>
          state.storage.sql
            .exec(
              "SELECT subject FROM person_erasure_subjects WHERE subject = ?",
              `entity:${entity}`
            )
            .toArray()
        );
        expect({
          closed,
          names: names.map(({ value }) => value).toSorted(),
        }).toStrictEqual({
          closed: [],
          names: ["Alice Smith", reference.value],
        });
      }
    );

    it("leaves two people out of a restore of an export from before their erasures, which ran on the store emptied by its loss", async () => {
      const w = await world();
      const id = await exportNow();
      await restore(shared(), empty);
      await erase(w.anna, [email(w.annaLocal)]);
      await erase(w.dora, [email(w.doraLocal)]);
      await shared().startRestore(id, "test");
      const state = await restoreEnded(id);
      await tick(shared());

      expect({
        state,
        served: await servedOf(id),
        left: await leftOf(w, true),
      }).toStrictEqual({
        state: "done",
        served: refusedForGood,
        left: gone,
      });
    });

    it("serves no file of an export from before her erasure once it is restored after the store's loss, nor restores it again, and a new export holds nothing of her", async () => {
      const w = await world();
      const id = await exportNow();
      await erase(w.anna, [email(w.annaLocal)]);
      // Lost before any tick: the export's files are still in the bucket.
      await restore(shared(), empty);
      await shared().startRestore(id, "test");
      const state = await restoreEnded(id);
      await tick(shared());

      expect({
        state,
        served: await servedOf(id),
        left: await leftOf(w, false),
      }).toStrictEqual({
        state: "done",
        served: refusedForGood,
        left: gone,
      });
    });

    it("refuses an erasure a restore starts under while it hashes, and erases her whole once the restore is through", async () => {
      const w = await world();
      const id = await exportNow();
      await restore(shared(), empty);
      const realDigest = crypto.subtle.digest.bind(crypto.subtle);
      let started = false;
      const digest = vi
        .spyOn(crypto.subtle, "digest")
        .mockImplementation(async (algorithm, data) => {
          if (!started) {
            started = true;
            await shared().startRestore(id, "test");
          }
          return await realDigest(algorithm, data);
        });
      let meanwhile: string;
      try {
        meanwhile = await erased(w.anna, [email(w.annaLocal)]);
      } finally {
        digest.mockRestore();
      }
      const state = await restoreEnded(id);
      await erase(w.anna, [email(w.annaLocal)]);

      expect({ meanwhile, state, left: await leftOf(w, false) }).toStrictEqual({
        meanwhile: `Error: ${restoringNow}`,
        state: "done",
        left: gone,
      });
    });

    it("leaves her out of a restore started again after one given up at the part holding her address, her erasure run between", async () => {
      const w = await world();
      const id = await exportNow();
      await restore(shared(), empty);
      // The part holding her address never gets through.
      const realDigest = crypto.subtle.digest.bind(crypto.subtle);
      const decoder = new TextDecoder();
      const digest = vi
        .spyOn(crypto.subtle, "digest")
        .mockImplementation(async (algorithm, data) => {
          const bytes = ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : new Uint8Array(data);
          if (decoder.decode(bytes).includes(w.marker.address)) {
            throw new Error("held by the test");
          }
          return await realDigest(algorithm, data);
        });
      let given: string | undefined;
      try {
        given = await failedRestore(id);
      } finally {
        digest.mockRestore();
      }
      const between = await erased(w.anna, [email(w.annaLocal)]);
      await shared().startRestore(id, "test");
      const state = await restoreEnded(id);

      expect({
        given,
        between,
        state,
        left: await leftOf(w, false),
      }).toStrictEqual({
        given: "failed",
        between: "erased",
        state: "done",
        left: gone,
      });
    });

    it("leaves her out of a failed restore's retry, her erasure run while it had failed before her memories came back", async () => {
      const w = await world();
      const id = await exportNow();
      await restore(shared(), empty);
      const failed = await failedRestore(id);
      const between = await erased(w.anna, [email(w.annaLocal)]);
      await shared().startRestore(id, "test");
      const state = await restoreEnded(id);

      expect({
        failed,
        between,
        state,
        left: await leftOf(w, false),
      }).toStrictEqual({
        failed: "failed",
        between: "erased",
        state: "done",
        left: gone,
      });
    });
  });

  describe("a person's erasure on a store a restore half filled", () => {
    it.each(["namesake", "same address"] as const)(
      "closes the checked card and its alias through erasure and restart with a second holder (%s)",
      async (holder) => {
        const expected =
          holder === "namesake"
            ? ["Unclear which person", "Runs operations"]
            : [];
        const w = await lateWorld(holder);
        const id = await exportNow();
        await restore(shared(), empty);
        await expect(failedAtHerAddress(id, w.marker.address)).resolves.toBe(
          "failed"
        );
        const remaining = async () => {
          const { memories } = await shared().listWritten({
            writer: "app:hr",
            reader: w.reader,
            limit: 50,
          });
          return memories
            .flatMap(({ memory }) => memory?.statement ?? [])
            .filter(
              (statement) =>
                statement.includes(w.marker.nameOnly) ||
                [
                  "Unclear which person",
                  "Runs operations",
                  "Chairs the committee",
                  "Uses another name",
                ].includes(statement)
            );
        };
        await expect(remaining()).resolves.toHaveLength(
          holder === "namesake" ? 5 : 4
        );
        await erase(w.anna, [email(w.local)]);
        await expect(remaining()).resolves.toStrictEqual(expected);
        // Exercise both an in-place restart and a fresh ledger replay.
        if (holder === "same address") {
          await restore(shared(), empty);
        }
        await shared().startRestore(id, "test");
        await expect(restoreEnded(id)).resolves.toBe("done");
        await expect(remaining()).resolves.toStrictEqual(expected);
      }
    );

    it("takes her card the restore wrote by name only, and it stays gone once the store is used", async () => {
      const w = await lateWorld(true);
      const id = await exportNow();
      await restore(shared(), empty);
      const failed = await failedAtHerAddress(id, w.local);
      const before = await herLeft(w);
      const recorded = await cardsKept(email(w.local));
      const erasedNow = await erased(w.anna, [email(w.local)]);
      // What the check recorded of her cards goes with them: by her address,
      // and by her other addresses, which the erasure wasn't given (one on
      // a card the restore never wrote).
      const keptAfter =
        (await cardsKept(email(w.local))) +
        (await cardsKept(w.privateAddress)) +
        (await cardsKept(w.otherAddress));
      await tick(shared());
      await tick(shared());
      const after = await herLeft(w);
      // The store is used: the failed restore can't start again.
      await shared().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: w.group },
        reader: w.reader,
        entities: [{ key: "x", kind: "project", names: [`New ${word()}`] }],
        memories: [fromApp("x", `A new project ${word()}`)],
      });
      await tick(shared());
      // Given up for good: no row is kept for a card the store doesn't hold.
      const keptUsed = await cardsNotHeld();

      expect({
        failed,
        before: before.length > 0,
        recorded: recorded > 0,
        erasedNow,
        keptAfter,
        keptUsed,
        after,
        used: await herLeft(w),
      }).toStrictEqual({
        failed: "failed",
        before: true,
        recorded: true,
        erasedNow: "erased",
        keptAfter: 0,
        keptUsed: 0,
        after: [],
        used: [],
      });
    });

    it("takes the cards of two people the restore wrote by name only, erased after the restore was given up for good", async () => {
      const w = await lateWorld();
      const id = await exportNow();
      await restore(shared(), empty);
      const failed = await failedAtHerAddress(id, w.local);
      // Something unrelated is added: the tick gives the restore up.
      await shared().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: w.group },
        reader: w.reader,
        entities: [{ key: "x", kind: "project", names: [`New ${word()}`] }],
        memories: [fromApp("x", `A new project ${word()}`)],
      });
      await tick(shared());
      const status = await shared().restoreStatus(id);
      // Kept for the cards the store holds (hers and Dora's), none other.
      const kept = await cardsKept();
      const notHeld = await cardsNotHeld();
      const before = { her: await herLeft(w), dora: await doraLeft(w) };
      const anna = await erased(w.anna, [email(w.local)]);
      const dora = await erased(w.dora.person, [email(w.dora.local)]);
      await tick(shared());
      await tick(shared());

      expect({
        failed,
        given: status?.state,
        kept: kept > 0,
        notHeld,
        before: before.her.length > 0 && before.dora.length > 0,
        anna,
        dora,
        her: await herLeft(w),
        doraLeft: await doraLeft(w),
      }).toStrictEqual({
        failed: "failed",
        given: "abandoned",
        kept: true,
        notHeld: 0,
        before: true,
        anna: "erased",
        dora: "erased",
        her: [],
        doraLeft: [],
      });
    });

    it.each([
      ["her erasure ran on the emptied store", "before"],
      ["her erasure asked while the restore had failed", "while"],
    ] as const)(
      "keeps a failed restore and its export when %s, serves the export to no one, and a restart leaves her out",
      async (_case, when) => {
        const w = await lateWorld();
        const id = await exportNow();
        await restore(shared(), empty);
        if (when === "before") {
          await erase(w.anna, [email(w.local)]);
        }
        const failed = await failedAtHerAddress(id, w.local);
        if (when === "while") {
          await erase(w.anna, [email(w.local)]);
        }
        await tick(shared());
        await tick(shared());
        const status = await shared().restoreStatus(id);
        const files = await filesInBucket(id);
        const served = await servedNow(id);
        await shared().startRestore(id, "test");
        const state = await restoreEnded(id);
        await tick(shared());
        const unrelated = await shared().readMemories({
          entity: w.cards[1] ?? "",
          reader: w.reader,
        });
        const after = await shared().exportStatus({ id });

        expect({
          failed,
          still: status?.state,
          files: files > 0,
          served,
          state,
          her: await herLeft(w),
          bobChess: unrelated.memories.some(({ statement }) =>
            statement.includes(w.marker.bobChess)
          ),
          after: after?.state,
        }).toStrictEqual({
          failed: "failed",
          still: "failed",
          files: true,
          served: { files: 0, manifest: null },
          state: "done",
          her: [],
          bobChess: true,
          after: "erased",
        });
      }
    );

    it("takes her card a failed restore wrote by name, Dora erased on the emptied store before it", async () => {
      const w = await lateWorld();
      const id = await exportNow();
      await restore(shared(), empty);
      await erase(w.dora.person, [email(w.dora.local)]);
      const failed = await failedAtHerAddress(id, w.local);
      await tick(shared());
      const status = await shared().restoreStatus(id);
      const before = await herLeft(w);
      const anna = await erased(w.anna, [email(w.local)]);
      await tick(shared());
      await tick(shared());

      expect({
        failed,
        still: status?.state,
        before: before.length > 0,
        anna,
        her: await herLeft(w),
        dora: await doraLeft(w),
      }).toStrictEqual({
        failed: "failed",
        still: "failed",
        before: true,
        anna: "erased",
        her: [],
        dora: [],
      });
    });

    it("lets what a restore given up recorded of a card go with the card", async () => {
      const w = await lateWorld();
      const id = await exportNow();
      await restore(shared(), empty);
      await failedAtHerAddress(id, w.local);
      await shared().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: w.group },
        reader: w.reader,
        entities: [{ key: "x", kind: "project", names: [`New ${word()}`] }],
        memories: [fromApp("x", `A new project ${word()}`)],
      });
      await tick(shared());
      const kept = await cardsKept(email(w.dora.local));
      // The App that wrote Dora's card has its data reset: her card goes.
      await shared().eraseWriter({
        writer: "app:hr",
        reason: "deleted",
        change: crypto.randomUUID(),
      });
      await tick(shared());
      await tick(shared());

      expect({
        kept,
        after: await cardsKept(email(w.dora.local)),
      }).toStrictEqual({ kept: 1, after: 0 });
    });

    it("leaves her out of the failed restore started again after her erasure on the half-filled store", async () => {
      const w = await lateWorld();
      const id = await exportNow();
      await restore(shared(), empty);
      const failed = await failedAtHerAddress(id, w.local);
      const erasedNow = await erased(w.anna, [email(w.local)]);
      await shared().startRestore(id, "test");
      const state = await restoreEnded(id);
      // What a reader sees the moment it is through, before any tick.
      const leftAtDone = await herLeft(w);
      const atDone = leftAtDone.filter((left) => left.startsWith("read:"));
      const keptAtDone = await cardsKept();
      await tick(shared());
      await tick(shared());

      expect({
        failed,
        erasedNow,
        state,
        atDone,
        keptAtDone,
        left: await herLeft(w),
      }).toStrictEqual({
        failed: "failed",
        erasedNow: "erased",
        state: "done",
        atDone: [],
        keptAtDone: 0,
        left: [],
      });
    });
  });
});
