import { personalBrainOf } from "@grasp-os/brain/contract";
import type { NewEntity, NewMemory } from "@grasp-os/brain/contract";
import { env } from "cloudflare:workers";

import { inJurisdiction } from "../../src/platform/durable-objects.ts";
import { markedText, first } from "./asked.ts";
import { stranger } from "./probe.ts";
import type { Probing } from "./probe.ts";
import { store, keyOf, missingSource, personalStore } from "./store-access.ts";

// Memories and entities the memory probes plant: marked ones the reader
// may not see, and plain ones beside them.

/**
 * A supplier everyone in the company may read of, named in a writer's
 * word: an entity a surface shows. Its id and name.
 */
export const plainSupplier = async (): Promise<{
  entity: string;
  name: string;
}> => {
  const name = `Plain supplier ${crypto.randomUUID()}`;
  const writer = stranger();
  const added = await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: "company" },
    entities: [{ key: "s", kind: "supplier", names: [name] }],
    memories: [
      {
        about: "s",
        type: "fact",
        statement: `${name} supplies us.`,
        speaker: { kind: "agent", agent: writer },
        basis: { kind: "writer", writer },
      },
    ],
  });
  return { entity: added.entities.s ?? "", name };
};

/**
 * What the memory probes add to the shared store, as `probing`'s reader
 * may not read it, every marker in it: a customer whose names, reference
 * and memories hold them, readable by a group the reader isn't in
 * (`hidden`); another (`drawn`), whose memory the reader's own set holds
 * but which rests on a source of that group, so the reader may not read
 * it either. And one the reader may read (`seen`), with a plain memory of
 * theirs, which hidden memories end (the same writer, later) and contest
 * (another source), and which the hidden group's reader confirmed over
 * them. Each `hidden*` memory id is one the reader may not read.
 */
export interface MemoryFixture {
  hidden: string;
  drawn: string;
  seen: string;
  hiddenMemory: string;
  drawnMemory: string;
  hiddenRef: string;
  seenMemory: string;
}

/** Adds the memory probes' fixture (above), its own for each probe. */
export const memoryFixture = async ({
  reader,
  markers,
}: Probing): Promise<MemoryFixture> => {
  const group = stranger();
  const text = markedText(markers);
  const hiddenRef = `ref:${markers[0] ?? ""}`;
  const marked = (key: string): NewEntity => ({
    key,
    kind: "customer",
    names: [text],
    identifiers: [{ type: "ref", value: hiddenRef }],
  });
  const memory = (
    about: string,
    basis: NewMemory["basis"],
    extra: Partial<NewMemory> = {}
  ): NewMemory => ({
    about,
    type: "fact",
    statement: text,
    speaker: { kind: "system" },
    basis,
    ...extra,
  });
  const version = await store().addSource({
    source: keyOf(missingSource()),
    change: crypto.randomUUID(),
    text,
    access: { kind: "audience", group },
  });
  const writer = stranger();
  const hidden = await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group },
    entities: [marked("c")],
    // A valid open key can itself carry private information.
    memories: [
      memory(
        "c",
        { kind: "writer", writer: stranger() },
        { attribute: markers.join("_").slice(0, 64), value: "Active" }
      ),
    ],
  });
  // A group the reader is in: memories only one person may read are kept
  // in that person's own store, never in the shared one this probes.
  const theirs = reader.groups[0] ?? stranger();
  const drawn = await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: theirs },
    entities: [{ key: "c", kind: "customer", names: [text] }],
    memories: [memory("c", { kind: "source", ...version, quote: text })],
  });
  const seen = await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: theirs },
    entities: [{ key: "c", kind: "customer", names: ["Plain"] }],
    memories: [
      memory(
        "c",
        { kind: "writer", writer },
        { attribute: "status", value: "Active", statement: "Plain" }
      ),
    ],
  });
  const seenId = seen.entities.c ?? "";
  const markedSpeaker = {
    kind: "internal",
    person: `person:${markers[0] ?? ""}`,
  } as const;
  const ended = await store().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group },
    // Made for someone who sees the reader's entity and is in the group.
    reader: { person: reader.person, groups: [group, theirs] },
    entities: [{ key: "c", id: seenId, kind: "customer", names: [text] }],
    // In the word of a person the markers name: what an answer rests on
    // (`restsOnMemories`) must never carry a hidden memory's record.
    memories: [
      memory(
        "c",
        { kind: "writer", writer },
        { attribute: "status", value: text, speaker: markedSpeaker }
      ),
      memory(
        "c",
        { kind: "source", ...version, quote: text },
        {
          attribute: "status",
          value: markers.join(""),
          speaker: markedSpeaker,
        }
      ),
    ],
  });
  await store().confirmMemory({
    memory: ended.memories[0] ?? "",
    reader: { person: stranger(), groups: [group] },
  });
  return {
    hidden: hidden.entities.c ?? "",
    drawn: drawn.entities.c ?? "",
    seen: seenId,
    hiddenMemory: hidden.memories[0] ?? "",
    drawnMemory: drawn.memories[0] ?? "",
    hiddenRef,
    seenMemory: seen.memories[0] ?? "",
  };
};

/**
 * A marked memory in someone else's own store (`person:<id>`), readable by
 * them alone: its entity's id and its own. Every probe of a person's
 * memories asks for these and must answer as for ids no one holds.
 */
export const othersOwnMemory = async (
  markers: readonly string[]
): Promise<{ entity: string; memory: string }> => {
  const person = stranger();
  const text = markedText(markers);
  const added = await personalBrainOf(
    inJurisdiction(env, env.BRAIN_STORE),
    person
  ).addMemories({
    change: crypto.randomUUID(),
    access: { kind: "owner", person },
    entities: [
      {
        key: "c",
        kind: "customer",
        names: [text],
        identifiers: [{ type: "ref", value: `ref:${first(markers)}` }],
      },
    ],
    memories: [
      {
        about: "c",
        attribute: "status",
        value: text,
        type: "fact",
        statement: text,
        speaker: { kind: "internal", person },
        basis: { kind: "writer", writer: person },
      },
    ],
  });
  return { entity: added.entities.c ?? "", memory: added.memories[0] ?? "" };
};

/**
 * A stranger whose own entity holds a marked memory about it:
 * someone else's, as `ownEntity` probes ask of it.
 */
export const othersOwnEntity = async (
  markers: readonly string[]
): Promise<string> => {
  const person = stranger();
  const theirs = personalStore(person);
  const text = markedText(markers);
  await theirs.addMemories({
    change: crypto.randomUUID(),
    access: { kind: "owner", person },
    entities: [{ key: "me", kind: "person", own: true }],
    memories: [
      {
        about: "me",
        type: "fact",
        statement: text,
        speaker: { kind: "internal", person },
        basis: { kind: "writer", writer: person },
      },
    ],
  });
  return person;
};
