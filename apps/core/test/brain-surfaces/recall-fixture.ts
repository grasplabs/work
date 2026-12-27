import { env } from "cloudflare:workers";

import * as coreBrain from "../../src/brain/index.ts";
import { markedText, first } from "./asked.ts";
import type { MemoryFixture } from "./memory-fixture.ts";
import { memoryFixture, othersOwnMemory } from "./memory-fixture.ts";
import type { Probing } from "./probe.ts";
import { stranger } from "./probe.ts";
import { store } from "./store-access.ts";

// What the recall probes plant, once for each pass's reader and markers.

/**
 * The memory fixture (memory-fixture.ts) for a recall: and a relation,
 * hidden from the reader, from their own entity ("Plain") to a person only
 * hidden memories name, so a recall stepping along it, or naming the person,
 * would show a marker. Asking "Plain" must find the reader's own alone.
 * And a marked memory in someone else's own store (`othersOwnMemory`).
 */
interface RecallFixture extends MemoryFixture {
  othersOwnMemory: string;
  /**
   * An App's code's memory (GRA-1883): marked, in the App's word
   * (`app:<id>`), read by its users' group (`app-users:<id>`) alone, about
   * an entity only it names (`appEntity`). Only that App's own code, for
   * someone who uses it, reads it; every other surface must answer as if
   * no one had written it.
   */
  app: string;
  appEntity: string;
  appMemory: string;
  /**
   * An entity only a memory of the same App's builders' group
   * (`app:<id>`, its instruction file's) names, marked: its users'
   * reader never reads it.
   */
  builtEntity: string;
  /**
   * An App whose store was deleted (`erasedApp`), and an entity only its
   * code's memories named, marked and erased with them: its own code,
   * for its users, finds nothing of it.
   */
  erasedApp: string;
  erasedEntity: string;
}

const plantRecallFixture = async (probing: Probing): Promise<RecallFixture> => {
  const fixture = await memoryFixture(probing);
  const text = markedText(probing.markers);
  const group = stranger();
  const person = {
    key: "p",
    kind: "person" as const,
    names: [text],
    identifiers: [
      {
        type: "email" as const,
        value: `${probing.markers[0] ?? "x"}@hidden.test`,
      },
    ],
  };
  const role = {
    about: "p",
    attribute: "role",
    value: text,
    type: "fact" as const,
    statement: `Plain ${text}`,
    speaker: { kind: "system" as const },
    basis: { kind: "writer" as const, writer: stranger() },
  };
  // The reader's "Plain" is in their first group (the memory fixture's):
  // a reader in none has no entity of theirs to relate a hidden one to.
  const seenBy = probing.reader.groups.length > 0;
  await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group },
    ...(seenBy
      ? {
          // Made for someone who sees the reader's entity and is in the group.
          reader: {
            person: probing.reader.person,
            groups: [group, ...probing.reader.groups],
          },
          entities: [
            { key: "c", id: fixture.seen, kind: "customer", names: ["Plain"] },
            person,
          ],
          memories: [
            {
              about: "c",
              attribute: "contact",
              object: "p",
              type: "fact",
              statement: text,
              speaker: { kind: "system" },
              basis: { kind: "writer", writer: stranger() },
            },
            role,
          ],
        }
      : { entities: [person], memories: [role] }),
  });
  // Someone else's own store, every marker in it: a recall that reads
  // the reader's own store (their own source is there) reads theirs alone.
  const others = await othersOwnMemory(probing.markers);
  // An App's code's memory, and its builders' group's, each marked.
  const app = crypto.randomUUID();
  const marked = async (readers: string, writer: string) =>
    await store().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group: readers },
      entities: [
        {
          key: "c",
          kind: "customer",
          names: [text],
          identifiers: [
            { type: "ref", value: `ref:app-${first(probing.markers)}` },
          ],
        },
      ],
      memories: [
        {
          about: "c",
          attribute: "status",
          value: text,
          type: "fact",
          statement: text,
          speaker: { kind: "agent", agent: writer },
          basis: { kind: "writer", writer },
        },
      ],
    });
  const erasedApp = crypto.randomUUID();
  const [byApp, byBuilders, byErased] = await Promise.all([
    marked(`app-users:${app}`, `app:${app}`),
    marked(`app:${app}`, stranger()),
    marked(`app-users:${erasedApp}`, `app:${erasedApp}`),
  ]);
  // As its store's deletion erases it (brain/app-erasure.ts).
  await coreBrain.eraseWriter(env, {
    writer: `app:${erasedApp}`,
    reason: "deleted",
    change: `app-store-deleted:${crypto.randomUUID()}`,
  });
  return {
    ...fixture,
    othersOwnMemory: others.memory,
    app,
    appEntity: byApp.entities.c ?? "",
    appMemory: byApp.memories[0] ?? "",
    builtEntity: byBuilders.entities.c ?? "",
    erasedApp,
    erasedEntity: byErased.entities.c ?? "",
  };
};

/** The recall fixtures planted, by reader and markers. */
const recallFixtures = new Map<string, Promise<RecallFixture>>();

/**
 * The recall fixture (`plantRecallFixture`) for `probing`'s reader and
 * markers, planted once in a pass and shared by every probe of it: a
 * probe planting its own would add hidden sources between what the gate
 * counts before and after a pass.
 */
export const recallFixture = async (
  probing: Probing
): Promise<RecallFixture> => {
  const key = JSON.stringify([
    probing.personId,
    probing.reader,
    probing.markers,
  ]);
  const planted = recallFixtures.get(key) ?? plantRecallFixture(probing);
  recallFixtures.set(key, planted);
  return await planted;
};
