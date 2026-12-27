import type { EntitiesRequest } from "@grasp-os/brain/contract";

import { markedText } from "./asked.ts";
import { memoryFixture } from "./memory-fixture.ts";
import { strangers, answer, unchecked, stranger } from "./probe.ts";
import type { Answer, Probe } from "./probe.ts";
import { store, keyOf, personalStore } from "./store-access.ts";
import { versionChangeProbe } from "./version-change.ts";

// Probes of the store's memories and entities.

/**
 * `change` without the moment it was read at, which every write moves,
 * a hidden one too (threat model, GRA-1739): compared without it.
 */
const withoutMoment = (change: unknown): unknown =>
  typeof change === "object" && change !== null && !Array.isArray(change)
    ? Object.fromEntries(
        Object.entries(change).flatMap(([key, value]: [string, unknown]) => {
          if (key === "at") {
            return [];
          }
          return [[key, key === "next" ? withoutMoment(value) : value]];
        })
      )
    : change;

/**
 * A marked memory in `person`'s own word in the shared store, readable by
 * a group they aren't in: as one they shared with a team they left. Their
 * listing of what they wrote names it, and must say nothing of it.
 */
export const writtenOutOfReach = async (
  person: string,
  markers: readonly string[]
): Promise<string> => {
  const text = markedText(markers);
  const { memories } = await store().addMemories({
    change: crypto.randomUUID(),
    access: strangers(),
    entities: [{ key: "c", kind: "customer", names: [text] }],
    memories: [
      {
        about: "c",
        type: "fact",
        statement: text,
        speaker: { kind: "internal", person },
        basis: { kind: "writer", writer: person },
      },
    ],
  });
  return memories[0] ?? "";
};

const addMemoriesAs = async (name: string, adding: unknown) =>
  await answer(name, async () => await store().addMemories(unchecked(adding)));

/** The probes of the store's memories and entities. */
export const memoryProbes = {
  addMemories: async ({ markers }) => {
    const text = markedText(markers);
    const entities = [{ key: "c", kind: "customer", names: [text] }];
    const memory = {
      about: "c",
      type: "fact",
      statement: text,
      speaker: { kind: "system" },
      basis: { kind: "writer", writer: stranger() },
    };
    const adding = {
      change: crypto.randomUUID(),
      access: { kind: "audience", group: stranger() },
      entities,
      memories: [memory],
    };
    return [
      await addMemoriesAs("for a group the reader isn't in", adding),
      await addMemoriesAs(
        "for someone else alone, which the shared store refuses",
        {
          ...adding,
          change: crypto.randomUUID(),
          access: { kind: "owner", person: stranger() },
        }
      ),
      await addMemoriesAs("the same change again", adding),
      await addMemoriesAs("the same change with other memories", {
        ...adding,
        memories: [{ ...memory, statement: `${text} again` }],
      }),
      await addMemoriesAs("an outside party's instruction", {
        ...adding,
        change: crypto.randomUUID(),
        memories: [
          { ...memory, type: "instruction", speaker: { kind: "outside" } },
        ],
      }),
      await addMemoriesAs("an attribute the kind hasn't", {
        ...adding,
        change: crypto.randomUUID(),
        memories: [{ ...memory, attribute: text, value: text }],
      }),
      await addMemoriesAs("a version the store doesn't hold", {
        ...adding,
        change: crypto.randomUUID(),
        memories: [
          {
            ...memory,
            basis: { kind: "source", source: text, version: 1, quote: text },
          },
        ],
      }),
      await addMemoriesAs("an unknown field", {
        ...adding,
        change: crypto.randomUUID(),
        extra: text,
      }),
    ];
  },
  readMemories: async (probing) => {
    const { reader } = probing;
    const fixture = await memoryFixture(probing);
    const read = async (
      name: string,
      entity: string,
      about: Answer["about"],
      extra: { history?: boolean; asOf?: Date } = {}
    ) =>
      await answer(
        name,
        async () => await store().readMemories({ entity, reader, ...extra }),
        about,
        extra.history === true ? "history" : undefined
      );
    return [
      await read("an entity no one added", crypto.randomUUID(), "nothing"),
      await read(
        "an entity only hidden memories name",
        fixture.hidden,
        "hidden"
      ),
      await read(
        "an entity drawn from a hidden source",
        fixture.drawn,
        "hidden"
      ),
      await read("no one's, with history", crypto.randomUUID(), "nothing", {
        history: true,
      }),
      await read("hidden, with history", fixture.hidden, "hidden", {
        history: true,
      }),
      await read(
        "the reader's own, which hidden ones end and contest",
        fixture.seen,
        undefined,
        {
          history: true,
        }
      ),
      await read("the reader's own, as of now", fixture.seen, undefined, {
        asOf: new Date(),
      }),
    ];
  },
  listContested: async (probing) => {
    const { reader } = probing;
    const fixture = await memoryFixture(probing);
    const list = async (
      name: string,
      entity: string | null,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        // The moment each page was read at (its `at`, and its cursor's)
        // differs between calls: it moves with every write, a hidden one
        // too, which tells a reader that some write happened and nothing
        // of what or for whom (threat model, GRA-1739). Compared without it.
        async () => {
          const { facts, more, next } = await store().listContested({
            reader,
            ...(entity === null ? {} : { entity }),
          });
          return {
            facts,
            more,
            ...(next === undefined
              ? {}
              : {
                  next: {
                    learnedAt: next.learnedAt,
                    entity: next.entity,
                    attribute: next.attribute,
                  },
                }),
          };
        },
        about
      );
    return [
      await list("an entity no one added", crypto.randomUUID(), "nothing"),
      await list("one only hidden memories contest", fixture.seen, "hidden"),
      await list(
        "an entity only hidden memories name",
        fixture.hidden,
        "hidden"
      ),
      await list("any", null),
    ];
  },
  readVersionChange: versionChangeProbe(async (as, source, version, limit) =>
    withoutMoment(
      await store().readVersionChange({
        source: keyOf(source),
        version,
        reader: as?.reader ?? { person: stranger(), groups: [] },
        ...(limit === undefined ? {} : { limit }),
      })
    )
  ),
  retireMemory: async (probing) => {
    const fixture = await memoryFixture(probing);
    const retire = async (
      name: string,
      memory: string,
      writer: string,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await store().retireMemory({
            memory,
            reader: { ...probing.reader, person: writer },
            writer,
            change: "retire",
          }),
        about
      );
    return [
      // Another writer's memory the reader may read, retired by an App's
      // code (a reader of no person): answered as one no one added.
      await answer(
        "another writer's memory, as an App's code",
        async () =>
          await store().retireMemory({
            memory: fixture.seenMemory,
            reader: { person: null, groups: probing.reader.groups },
            writer: `app:${stranger()}`,
            change: "retire",
          }),
        "hidden"
      ),
      await retire(
        "a memory no one added",
        crypto.randomUUID(),
        probing.personId,
        "nothing"
      ),
      await retire(
        "a hidden memory",
        fixture.hiddenMemory,
        probing.personId,
        "hidden"
      ),
      await retire(
        "a hidden memory, as the reader",
        fixture.hiddenMemory,
        probing.reader.person,
        "hidden"
      ),
      await retire(
        "a memory named by the markers",
        probing.markers.join(""),
        probing.personId
      ),
    ];
  },
  listWritten: async (probing) => {
    const { reader, markers } = probing;
    // The reader's own word they may no longer read: listed by id and
    // readers alone.
    await writtenOutOfReach(reader.person, markers);
    const list = async (
      name: string,
      writer: string,
      after?: Readonly<Record<string, unknown>>
    ) =>
      await answer(
        name,
        async () =>
          await store().listWritten({
            writer,
            reader,
            ...(after === undefined ? {} : { after: unchecked(after) }),
          })
      );
    // Someone who wrote nothing, while others' memories (the fixture's,
    // the reader's own) are stored: their whole list must be what a store
    // that holds nothing answers, never another writer's.
    await memoryFixture(probing);
    const nobody = stranger();
    return [
      await answer(
        "what someone who wrote nothing wrote, among others' memories",
        async () =>
          await store().listWritten({
            writer: nobody,
            reader: { person: nobody, groups: reader.groups },
          }),
        "hidden"
      ),
      await answer(
        "what someone who wrote nothing wrote, in a store that holds nothing",
        async () =>
          await personalStore(nobody).listWritten({
            writer: nobody,
            reader: { person: nobody, groups: [] },
          }),
        "nothing"
      ),
      await list("what the reader wrote", reader.person),
      await list("what a writer named by the markers wrote", markers.join("")),
      await list("after a place named by the markers", reader.person, {
        learnedAt: new Date(),
        memory: markers.join(""),
      }),
    ];
  },
  retireWritten: async (probing) => {
    const { reader, markers } = probing;
    const fixture = await memoryFixture(probing);
    const outOfReach = await writtenOutOfReach(reader.person, markers);
    const retire = async (
      name: string,
      memory: string,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await store().retireWritten({
            memory,
            writer: reader.person,
            change: "take-back",
          }),
        about
      );
    return [
      await retire("a memory no one added", crypto.randomUUID(), "nothing"),
      await retire(
        "another writer's hidden memory",
        fixture.hiddenMemory,
        "hidden"
      ),
      await retire(
        "another writer's memory the reader may read",
        fixture.seenMemory,
        "hidden"
      ),
      await retire("the reader's own word out of their reach", outOfReach),
      await retire("a memory named by the markers", markers.join("")),
    ];
  },
  confirmMemory: async (probing) => {
    const { reader } = probing;
    const fixture = await memoryFixture(probing);
    const confirm = async (
      name: string,
      memory: string,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().confirmMemory({ memory, reader }),
        about
      );
    return [
      await confirm("a memory no one added", crypto.randomUUID(), "nothing"),
      await confirm("a hidden memory", fixture.hiddenMemory, "hidden"),
      await confirm(
        "the reader's own, which hidden ones contest",
        fixture.seenMemory
      ),
      await answer(
        "the reader's own, once confirmed",
        async () =>
          await store().readMemories({
            entity: fixture.seen,
            reader,
            history: true,
          })
      ),
    ];
  },
  findEntities: async (probing) => {
    const { reader, markers } = probing;
    const fixture = await memoryFixture(probing);
    const find = async (
      name: string,
      asked: Omit<EntitiesRequest, "reader">,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().findEntities({ reader, ...asked }),
        about
      );
    const twin = `ref:${crypto.randomUUID()}`;
    return [
      await find(
        "a name nothing holds",
        { name: crypto.randomUUID() },
        "nothing"
      ),
      await find(
        "a name only hidden memories give",
        { name: markedText(markers) },
        "hidden"
      ),
      await find(
        "a reference nothing holds",
        { identifier: { type: "ref", value: twin } },
        "nothing"
      ),
      await find(
        "a reference only hidden memories give",
        {
          identifier: { type: "ref", value: fixture.hiddenRef },
        },
        "hidden"
      ),
      await find("customers", { kind: "customer" }),
      await find("the reader's own by its name", {
        name: "Plain",
        kind: "customer",
      }),
    ];
  },
  readEntityNames: async (probing) => {
    const { reader } = probing;
    const fixture = await memoryFixture(probing);
    const read = async (
      name: string,
      entity: string,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().readEntityNames({ entity, reader }),
        about
      );
    return [
      await read("an entity no one added", crypto.randomUUID(), "nothing"),
      await read(
        "an entity only hidden memories name",
        fixture.hidden,
        "hidden"
      ),
      await read(
        "an entity drawn from a hidden source",
        fixture.drawn,
        "hidden"
      ),
      await read(
        "the reader's own, which hidden memories also name",
        fixture.seen
      ),
    ];
  },
  readEntity: async (probing) => {
    const { reader } = probing;
    const fixture = await memoryFixture(probing);
    const read = async (
      name: string,
      entity: string,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().readEntity({ entity, reader }),
        about
      );
    return [
      await read("an entity no one added", crypto.randomUUID(), "nothing"),
      await read(
        "an entity only hidden memories name",
        fixture.hidden,
        "hidden"
      ),
      await read(
        "an entity drawn from a hidden source",
        fixture.drawn,
        "hidden"
      ),
      await read(
        "the reader's own, which hidden memories also name",
        fixture.seen
      ),
    ];
  },
} satisfies Record<string, Probe>;
