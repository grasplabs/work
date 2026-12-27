import { env } from "cloudflare:workers";

import * as coreBrain from "../../src/brain/index.ts";
import { markedText, oversizedText } from "./asked.ts";
import type { MemoryFixture } from "./memory-fixture.ts";
import { memoryFixture, othersOwnMemory } from "./memory-fixture.ts";
import { personMemoryProbes } from "./person-memories.ts";
import { stranger, answer, showingEntities, unchecked } from "./probe.ts";
import type { Answer, Probing, Probe } from "./probe.ts";
import { store, pastAll } from "./store-access.ts";

// Probes of the pages of memories and entities a person reads and
// corrects, held alike at core's brain/index.ts, at
// brain/memory-actions.ts and at the RPC.

/**
 * A supplier everyone in the company may read of, whose status two
 * writers give otherwise: a fact the reader may see contested.
 */
const contestedSupplier = async (): Promise<void> => {
  const name = `Contested supplier ${crypto.randomUUID()}`;
  const said = (value: string) => {
    const writer = stranger();
    return {
      about: "s",
      attribute: "status",
      value,
      type: "fact" as const,
      statement: `${name} is ${value}`,
      speaker: { kind: "agent" as const, agent: writer },
      basis: { kind: "writer" as const, writer },
    };
  };
  await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: "company" },
    entities: [{ key: "s", kind: "supplier", names: [name] }],
    memories: [said("Active"), said("Paused")],
  });
};

/**
 * The Brain's Memories page (GRA-1746) for `personId`, as a surface
 * reaches it: core's functions (brain/index.ts), the callers' that audit
 * (brain/memory-actions.ts) or the page's RPC (brain/memories-rpc.ts). Places
 * and cursors are as core's functions take them, their moments dates; a
 * surface that carries them as text converts them itself.
 */
interface MemoryPageCalls {
  shelf: (
    personId: string,
    search: unknown,
    from?: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  memories: (
    personId: string,
    entity: Readonly<Record<string, unknown>>,
    after?: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  contested: (
    personId: string,
    from?: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  confirm: (
    personId: string,
    memory: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  correct: (
    personId: string,
    correction: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  remember: (
    personId: string,
    adding: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
}

/**
 * The entities a probe of the page asks of: one no one added (`nothing`),
 * and as hidden: one only hidden memories name, one drawn from a hidden
 * source, and one in someone else's own store, asked of in the reader's.
 */
const pageEntities = (
  fixture: MemoryFixture,
  others: { entity: string }
): [string, Readonly<Record<string, unknown>>, Answer["about"]][] => [
  [
    "an entity no one added",
    { store: "shared", id: crypto.randomUUID() },
    "nothing",
  ],
  [
    "one only hidden memories name",
    { store: "shared", id: fixture.hidden },
    "hidden",
  ],
  [
    "one drawn from a hidden source",
    { store: "shared", id: fixture.drawn },
    "hidden",
  ],
  [
    "one in someone else's own store",
    { store: "own", id: others.entity },
    "hidden",
  ],
];

/**
 * The memories a probe of the page asks of: one no one saved (`nothing`),
 * and as hidden: a hidden one, and one in someone else's own store, asked
 * of in the reader's.
 */
const pageMemories = (
  fixture: MemoryFixture,
  others: { entity: string; memory: string }
): [string, Readonly<Record<string, unknown>>, Answer["about"]][] => [
  [
    "a memory no one saved",
    { store: "shared", entity: fixture.hidden, memory: crypto.randomUUID() },
    "nothing",
  ],
  [
    "a hidden memory",
    { store: "shared", entity: fixture.hidden, memory: fixture.hiddenMemory },
    "hidden",
  ],
  [
    "a memory in someone else's own store",
    { store: "own", entity: others.entity, memory: others.memory },
    "hidden",
  ],
];

/** A plain correction of `wrong`, holding no marker. */
const plainCorrection = (wrong: Readonly<Record<string, unknown>>) => ({
  wrong,
  right: "Plain correction",
  change: crypto.randomUUID(),
});

/** A store's place in a listing past every item: a page after it is empty. */
const placePast = (entity: string) => ({
  at: new Date(),
  learnedAt: pastAll,
  entity,
});

export const memoryScene = async (probing: Probing) =>
  await Promise.all([memoryFixture(probing), othersOwnMemory(probing.markers)]);

/** A plain add about `about`, under an id of its own. */
const plainAdd = (about: unknown) => ({
  about,
  statement: "Plain note",
  change: crypto.randomUUID(),
});

/** The probes of the Memories page over `calls`, one per call. */
export const memoryPageProbes = (calls: MemoryPageCalls) =>
  /** The fixture of hidden memories, and someone else's own memory. */
  ({
    shelf: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture] = await memoryScene(probing);
      const list = async (
        name: string,
        {
          search,
          from,
          about,
          as = personId,
        }: {
          search?: unknown;
          from?: Readonly<Record<string, unknown>>;
          about?: Answer["about"];
          as?: string;
        } = {}
      ) =>
        await answer(
          name,
          async () => await calls.shelf(as, search, from),
          about
        );
      return [
        await list("every entity they may see"),
        await list("their own store's first page", { from: { store: "own" } }),
        await list("the shared store's first page", {
          from: { store: "shared" },
        }),
        await list("after an entity no one added", {
          from: { store: "shared", after: placePast(crypto.randomUUID()) },
          about: "nothing",
        }),
        await list("after a hidden entity", {
          from: { store: "shared", after: placePast(fixture.hidden) },
          about: "hidden",
        }),
        await list("a search nothing matches", {
          search: crypto.randomUUID(),
          about: "nothing",
        }),
        // Only hidden names and statements hold every word of it.
        await list("a search of what only hidden memories say", {
          search: markedText(markers),
          about: "hidden",
        }),
        await list("a search of a name they may see", { search: "Plain" }),
        await list("as someone who isn't a member", { as: stranger() }),
        await list("a store named by the markers", {
          from: { store: markers.join("") },
        }),
        await list("after a place named by the markers", {
          from: {
            store: "shared",
            after: {
              ...placePast(markers.join("")),
              learnedAt: markers.join(" "),
            },
          },
        }),
        await list("a search that isn't text", { search: { markers } }),
        await list("a search longer than a name", {
          search: oversizedText(markers),
        }),
      ];
    },
    memories: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await memoryScene(probing);
      return [
        ...(await Promise.all(
          pageEntities(fixture, others).map(
            async ([name, entity, about]) =>
              await answer(
                name,
                async () => await calls.memories(personId, entity),
                about
              )
          )
        )),
        // The reader's entity, which hidden memories end and contest.
        await answer(
          "an entity they may see",
          async () =>
            await calls.memories(personId, {
              store: "shared",
              id: fixture.seen,
            })
        ),
        await answer(
          "as someone who isn't a member",
          async () =>
            await calls.memories(stranger(), {
              store: "own",
              id: others.entity,
            })
        ),
        await answer(
          "after a place named by the markers",
          async () =>
            await calls.memories(
              personId,
              { store: "shared", id: fixture.seen },
              {
                at: new Date(),
                learned: new Date(),
                attribute: markers.join(""),
                confirmed: false,
                learnedAt: new Date(),
                memory: markers.join(""),
              }
            )
        ),
      ];
    },
    contested: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      await memoryScene(probing);
      await contestedSupplier();
      return [
        // Hidden memories contest the reader's: none of it shows.
        await answer(
          "every fact they may read",
          async () => await calls.contested(personId)
        ),
        await answer(
          "the shared store's first page",
          async () => await calls.contested(personId, { store: "shared" })
        ),
        await answer(
          "as someone who isn't a member",
          async () => await calls.contested(stranger())
        ),
        await answer(
          "after a place named by the markers",
          async () =>
            await calls.contested(personId, {
              store: "shared",
              after: {
                at: new Date(),
                learnedAt: new Date(),
                entity: markers.join(""),
                attribute: markers.join(" "),
              },
            })
        ),
      ];
    },
    confirm: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await memoryScene(probing);
      const asked: Answer[] = [];
      for (const [name, memory, about] of pageMemories(fixture, others)) {
        // oxlint-disable-next-line no-await-in-loop -- one write at a time
        const answered = await answer(
          name,
          // A confirmation names the memory by its store and id alone.
          async () =>
            await calls.confirm(personId, {
              store: memory.store,
              memory: memory.memory,
            }),
          about
        );
        asked.push(answered);
      }
      asked.push(
        await answer(
          "as someone who isn't a member",
          async () =>
            await calls.confirm(stranger(), {
              store: "own",
              memory: others.memory,
            })
        ),
        await answer(
          "an id of the markers",
          async () =>
            await calls.confirm(personId, {
              store: "shared",
              memory: markers.join(""),
            })
        )
      );
      return asked;
    },
    correct: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await memoryScene(probing);
      const asked: Answer[] = [];
      for (const [name, memory, about] of pageMemories(fixture, others)) {
        // oxlint-disable-next-line no-await-in-loop -- one write at a time
        const answered = await answer(
          name,
          async () => await calls.correct(personId, plainCorrection(memory)),
          about
        );
        asked.push(answered);
      }
      const hidden = {
        store: "shared",
        entity: fixture.hidden,
        memory: fixture.hiddenMemory,
      };
      asked.push(
        await answer(
          "as someone who isn't a member",
          async () => await calls.correct(stranger(), plainCorrection(hidden))
        ),
        await answer(
          "a change named by the markers",
          async () =>
            await calls.correct(personId, {
              ...plainCorrection(hidden),
              change: markers.join(""),
            })
        ),
        await answer(
          "too long a correction of the markers",
          async () =>
            await calls.correct(personId, {
              ...plainCorrection(hidden),
              right: oversizedText(markers),
            })
        )
      );
      return asked;
    },
    remember: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await memoryScene(probing);
      const asked = [
        await answer(
          "a plain memory about an entity they may see",
          async () =>
            await calls.remember(
              personId,
              plainAdd({ store: "shared", id: fixture.seen })
            )
        ),
      ];
      for (const [name, entity, about] of pageEntities(fixture, others)) {
        asked.push(
          // oxlint-disable-next-line no-await-in-loop -- one at a time
          await answer(
            `about ${name}`,
            async () => await calls.remember(personId, plainAdd(entity)),
            about
          )
        );
      }
      asked.push(
        await answer(
          "as someone who isn't a member",
          async () =>
            await calls.remember(
              stranger(),
              plainAdd({ store: "shared", id: fixture.seen })
            )
        ),
        await answer(
          "what the markers say, about an entity no one added",
          async () =>
            await calls.remember(personId, {
              ...plainAdd({ store: "shared", id: crypto.randomUUID() }),
              statement: markedText(markers),
            })
        ),
        await answer(
          "a malformed attribute containing the markers",
          async () =>
            await calls.remember(personId, {
              ...plainAdd({ store: "shared", id: fixture.seen }),
              attribute: `!${markers.join("_")}`.slice(0, 64),
              value: "Active",
            })
        ),
        await answer(
          "a store named by the markers",
          async () =>
            await calls.remember(
              personId,
              plainAdd({ store: markers.join(""), id: fixture.seen })
            )
        ),
        await answer(
          "more text than a memory holds",
          async () =>
            await calls.remember(personId, {
              ...plainAdd({ store: "shared", id: fixture.seen }),
              statement: oversizedText(markers),
            })
        )
      );
      return asked;
    },
  }) satisfies Record<keyof MemoryPageCalls, Probe>;

/** The page's calls through core's own functions (brain/index.ts). */
export const corePageCalls: MemoryPageCalls = {
  shelf: async (personId, search, from) =>
    await coreBrain.shelfAs(env, personId, {
      ...(search === undefined ? {} : { search }),
      ...(from === undefined ? {} : { from }),
    }),
  memories: async (personId, entity, after) =>
    await coreBrain.memoriesAs(env, personId, {
      entity,
      ...(after === undefined ? {} : { after }),
    }),
  contested: async (personId, from) =>
    await coreBrain.contestedAs(
      env,
      personId,
      from === undefined ? {} : { from }
    ),
  confirm: async (personId, memory) =>
    await coreBrain.confirmAs(env, personId, memory),
  correct: async (personId, correction) =>
    await coreBrain.correctAs(env, personId, correction),
  remember: async (personId, adding) =>
    await coreBrain.addAs(env, personId, adding),
};

/**
 * The page's `probes`, each showing entities (`showingEntities`): the
 * page shows their names, never what those rest on.
 */
export const showingPage = <
  Probes extends Record<"shelf" | "memories" | "contested", Probe>,
>(
  probes: Probes
): Probes => ({
  ...probes,
  shelf: showingEntities(probes.shelf),
  memories: showingEntities(probes.memories),
  contested: showingEntities(probes.contested),
});

/** The page through core's own functions. */
export const corePageProbes = showingPage(memoryPageProbes(corePageCalls));

/** A person's memories through core's own functions (brain/index.ts). */
export const corePersonProbes = personMemoryProbes({
  remember: async (personId, remembered) =>
    await coreBrain.rememberAs(env, personId, unchecked(remembered)),
  forget: async (personId, memory) =>
    await coreBrain.forgetAs(env, personId, memory),
});
