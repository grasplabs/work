import { z } from "zod";

import type { SourceRef } from "../../src/brain/index.ts";
import { markedText } from "./asked.ts";
import type { Probing, Probe, Answer } from "./probe.ts";
import { stranger, answer, unchecked } from "./probe.ts";
import { missingSource, store, keyOf } from "./store-access.ts";

// What changed between two versions of a source, probed at the store and
// at each surface that hands it on.

/** A source of the reader's group's, by versions: what a version's change is asked of (GRA-1991). */
interface ChangeFixture {
  source: SourceRef;
  /** A memory the reader may read rests on it, which hidden ones would end and contest. */
  readable: number;
  /** Only memories the reader may not read rest on it, when hidden ones were added. */
  onlyHidden: number;
  /** A memory the reader may read rests on it that replaces the first's. */
  replacing: number;
  /** No memory rests on it. */
  none: number;
}

/** A memory of a customer's status (`c`), drawn from `basis`. */
const statusMemory = (
  value: string,
  statement: string,
  basis: { source: string; version: number; quote: string }
) => ({
  about: "c",
  type: "fact" as const,
  statement,
  attribute: "status",
  value,
  speaker: { kind: "system" as const },
  basis: { kind: "source" as const, ...basis },
});

/**
 * A source of the reader's group's (their first; a stranger's when they
 * have none), with four versions: the first with a memory they may read;
 * the second, `hidden`, with marked memories only another group may read,
 * one that ends the first's before anything they may read does and one
 * about an entity nothing else names; the third with a memory they may
 * read that replaces the first's, after one of its own only that group
 * may read did (when `hidden`); the fourth with none. Beside it, when
 * `hidden`, a marked rival, from a source only that group reads, that
 * contests the third's. Every version's text holds every quote, so
 * nothing goes out. Without `hidden`, the same world without the hidden
 * parts: what the reader reads of each version must be the same.
 */
const changeFixture = async (
  { reader, markers }: Probing,
  hidden: boolean
): Promise<ChangeFixture> => {
  const group = `team:${stranger()}`;
  const theirs = reader.groups[0] ?? stranger();
  const source = missingSource();
  const text = "Plain is Active. Plain renews. Plain is Paused.";
  const add = async (version: string) =>
    await store().addSource({
      source: keyOf(source),
      change: crypto.randomUUID(),
      text: `${text} ${version}`,
      access: { kind: "audience", group: theirs },
    });
  const firstVersion = await add("First.");
  const seen = await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: theirs },
    entities: [{ key: "c", kind: "customer", names: ["Plain"] }],
    memories: [
      statusMemory("Active", "Plain is active", {
        ...firstVersion,
        quote: "Plain is Active",
      }),
    ],
  });
  const entity = seen.entities.c ?? "";
  const second = await add("Second.");
  const marked = markedText(markers);
  // Made for someone who sees the reader's entity and is in the group.
  const forBoth = { person: reader.person, groups: [group, theirs] };
  if (hidden) {
    await store().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group },
      reader: forBoth,
      entities: [
        { key: "c", id: entity, kind: "customer", names: ["Plain"] },
        { key: "m", kind: "customer", names: [marked] },
      ],
      memories: [
        {
          ...statusMemory(markers.join(""), marked, {
            ...second,
            quote: "Plain is Active",
          }),
          speaker: { kind: "internal", person: `person:${markers[0] ?? ""}` },
        },
        {
          about: "m",
          type: "fact",
          statement: marked,
          speaker: { kind: "system" },
          basis: { kind: "source", ...second, quote: "Plain renews" },
        },
      ],
    });
  }
  const third = await add("Third.");
  if (hidden) {
    // Of the same version, learned before what the reader may read of it.
    await store().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group },
      reader: forBoth,
      entities: [{ key: "c", id: entity, kind: "customer", names: ["Plain"] }],
      memories: [
        statusMemory(`${markers.join("")} first`, marked, {
          ...third,
          quote: "Plain is Active",
        }),
      ],
    });
  }
  await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: theirs },
    entities: [{ key: "c", id: entity, kind: "customer", names: ["Plain"] }],
    memories: [
      statusMemory("Paused", "Plain is paused", {
        ...third,
        quote: "Plain is Paused",
      }),
    ],
  });
  if (hidden) {
    const rival = await store().addSource({
      source: keyOf(missingSource()),
      change: crypto.randomUUID(),
      text: marked,
      access: { kind: "audience", group },
    });
    await store().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group },
      reader: forBoth,
      entities: [{ key: "c", id: entity, kind: "customer", names: [marked] }],
      memories: [
        statusMemory(`${markers.join("")} rival`, marked, {
          ...rival,
          quote: marked,
        }),
      ],
    });
  }
  const none = await add("Fourth.");
  return {
    source,
    readable: firstVersion.version,
    onlyHidden: second.version,
    replacing: third.version,
    none: none.version,
  };
};

/**
 * What a read of a version's change says, whichever surface answered it,
 * without what differs between two worlds alike (ids, moments): each
 * memory's part, statement, whether it ended and is contested, its
 * rivals' statements; each entity's name, kind and whether this version
 * made it seen; and whether more follow. A wrong ending or contest
 * carries no marker: a twin of it shows it.
 */
const changeShape = z
  .object({
    memories: z.array(
      z.object({
        part: z.string(),
        memory: z.object({
          statement: z.string(),
          endedAt: z.unknown(),
          contested: z.boolean(),
        }),
        rivals: z.array(z.object({ statement: z.string() })),
        moreRivals: z.boolean(),
      })
    ),
    entities: z.array(
      z.object({
        name: z.string().nullable(),
        kind: z.string(),
        firstSeen: z.boolean(),
      })
    ),
    more: z.boolean().optional(),
    next: z.unknown().optional(),
  })
  .nullable();

/** `change` as `changeShape` says, comparable across two worlds. */
const shapeOf = (change: unknown): unknown => {
  const read = changeShape.parse(change);
  return read === null
    ? null
    : {
        memories: read.memories.map(({ part, memory, rivals, moreRivals }) => ({
          part,
          statement: memory.statement,
          ended: memory.endedAt !== null,
          contested: memory.contested,
          rivals: rivals.map(({ statement }) => statement),
          moreRivals,
        })),
        entities: read.entities,
        more:
          read.more === true || (read.next !== undefined && read.next !== null),
      };
};

/**
 * The probe of a read of a version's change (GRA-1991), by `read`: of a
 * version no one added and each the reader may not read, as nothing; of
 * one only hidden memories rest on, as one none rests on; of the first
 * version they may read, which hidden ones end first and contest, and of
 * the one that replaced it, each as in the same world without the hidden
 * parts, whole and a memory at a time; as someone who isn't a member; and
 * of a source the markers name.
 */
export const versionChangeProbe =
  (
    read: (
      /** Who reads: the probing reader, or someone who isn't a member. */
      as: Probing | null,
      source: SourceRef,
      version: number,
      limit?: number
    ) => Promise<unknown>
  ): Probe =>
  async (probing) => {
    const { hiddenVersions, markers } = probing;
    const fixture = await changeFixture(probing, true);
    const twin = await changeFixture(probing, false);
    const asked: Answer[] = [
      await answer(
        "a version no one added",
        async () => await read(probing, missingSource(), 1),
        "nothing"
      ),
    ];
    for (const [index, { source, version }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const answered = await answer(
        `hidden version ${index}`,
        async () => await read(probing, source, version),
        "hidden"
      );
      asked.push(answered);
    }
    for (const [name, version, limit] of [
      ["the first version", "readable", undefined],
      ["the version that replaced it", "replacing", undefined],
      ["the version that replaced it, a memory at a time", "replacing", 1],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const answered = await Promise.all([
        answer(
          `${name}, which hidden ones end first and contest`,
          async () =>
            shapeOf(
              await read(probing, fixture.source, fixture[version], limit)
            ),
          "hidden",
          name
        ),
        answer(
          `${name}, in a world without the hidden ones`,
          async () =>
            shapeOf(await read(probing, twin.source, twin[version], limit)),
          "nothing",
          name
        ),
      ]);
      asked.push(...answered);
    }
    asked.push(
      await answer(
        "a version only hidden memories rest on",
        async () => await read(probing, fixture.source, fixture.onlyHidden),
        "hidden",
        "readable"
      ),
      await answer(
        "a version no memory rests on",
        async () => await read(probing, fixture.source, fixture.none),
        "nothing",
        "readable"
      ),
      await answer(
        "the version they may read, which hidden ones end first and contest",
        async () => await read(probing, fixture.source, fixture.readable)
      ),
      await answer(
        "the version that replaced it, a memory at a time",
        async () => await read(probing, fixture.source, fixture.replacing, 1)
      ),
      await answer(
        "as someone who isn't a member",
        async () => await read(null, fixture.source, fixture.readable)
      ),
      await answer(
        "an unknown producer named by the markers",
        async () =>
          await read(
            probing,
            unchecked({ producer: markers.join(""), id: fixture.source.id }),
            1
          )
      )
    );
    return asked;
  };
