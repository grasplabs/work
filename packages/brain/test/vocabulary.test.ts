import type { NewEntity, NewMemory } from "@grasp-os/brain/contract";
import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { exportSettled, restoredAfterLoss } from "./export-reads.ts";
import type { Store } from "./export-reads.ts";
import { copyOf } from "./store-copy.ts";

const fleet = (): Store => env.FLEET_STORE.getByName("brain");
const open = (): Store => env.OPEN_STORE.getByName("brain");
const access = { kind: "audience", group: "fleet" } as const;
const reader = { person: "sam", groups: ["fleet"] };
const vessel: NewEntity = {
  key: "ship",
  kind: "vessel",
  names: ["Aurora"],
  identifiers: [{ type: "ref", value: "fleet:V-42" }],
};
const fact = (
  attribute: string,
  value: string,
  writer = "registry"
): NewMemory => ({
  about: "ship",
  attribute,
  value,
  statement: `Aurora reports ${value}.`,
  type: "fact",
  speaker: { kind: "agent", agent: writer },
  basis: { kind: "writer", writer },
});
const write = async (store: Store, ...memories: NewMemory[]) =>
  await store.addMemories({
    change: crypto.randomUUID(),
    access,
    entities: [vessel],
    memories,
  });

describe("host vocabularies", () => {
  beforeEach(async () => {
    await reset();
  });

  it("keeps open fields, extracts a second domain and restores both without a vocabulary", async () => {
    const empty = await copyOf(open());
    const first = await write(
      open(),
      fact("operating_area", "North Sea"),
      fact("inspection_due", "May")
    );
    const entity = first.entities.ship ?? "";
    await write(
      open(),
      fact("operating_area", "Baltic"),
      fact("operating_area", "NORTH SEA")
    );
    const statement = "Spectrometer accepts plasma.";
    await open().addSource({
      source: "lab:sample",
      change: "lab",
      text: statement,
      access,
      extract: {
        saidAt: null,
        timeZone: "UTC",
        priority: "conversation",
        speaker: { kind: "outside" },
      },
    });
    await open().work({
      at: new Date(),
      contextTokens: null,
      ask: async ({ purpose }) => {
        await Promise.resolve();
        const proposal = {
          entities: [
            {
              key: "device",
              kind: "instrument",
              names: ["Spectrometer"],
              emails: [],
            },
          ],
          memories: [
            {
              about: "device",
              attribute: "compatible_sample",
              value: "plasma",
              statement,
              quote: statement,
              type: "fact",
            },
          ],
        };
        return {
          kind: "answer",
          model: "test/model",
          text: JSON.stringify(
            purpose === "brain.extract" ? proposal : { supported: [0] }
          ),
        };
      },
      embedders: {
        model: null,
        embed: async () =>
          await Promise.resolve({ kind: "unavailable" as const }),
      },
      handOvers: {
        handOver: async (sources) =>
          await Promise.resolve(
            sources.map(() => ({ kind: "nothing" as const }))
          ),
      },
    });
    const verify = async () => {
      const card = await open().readCard({ reader, entity });
      expect(card?.attributes.map((field) => field.attribute)).toStrictEqual([
        "inspection_due",
        "operating_area",
      ]);
      const areas = await open().readMemories({
        reader,
        entity,
        attribute: "operating_area",
      });
      expect(
        areas.memories.map((memory) => memory.value ?? "").toSorted()
      ).toStrictEqual(["Baltic", "NORTH SEA"]);
      const { memories } = await open().recall({
        reader,
        question: "What is vessel Aurora’s operating area?",
        budget: { tokens: 1000 },
      });
      expect(memories.map((memory) => memory.statement)).toContain(
        "Aurora reports Baltic."
      );
      const instruments = await open().findEntities({
        reader,
        kind: "instrument",
      });
      const instrument = instruments.entities[0]?.id ?? "";
      const device = await open().readCard({ reader, entity: instrument });
      expect(device?.attributes).toMatchObject([
        { attribute: "compatible_sample", memories: [{ value: "plasma" }] },
      ]);
    };
    await verify();
    const { id } = await open().startExport("test");
    await expect(exportSettled(open, id)).resolves.toBe("done");
    expect(
      JSON.parse(
        (await open().exportFile({ id, file: "manifest.json" })) ?? "{}"
      )
    ).toMatchObject({ format: 8 });
    await expect(restoredAfterLoss(open, id, empty)).resolves.toBe("done");
    await verify();
  });

  it("ranks an open field ahead of newer unrelated evidence by the words of the key", async () => {
    const store = open();
    await store.addMemories({
      change: crypto.randomUUID(),
      access,
      entities: [{ key: "ship", kind: "vessel", names: ["Celeste"] }],
      memories: [
        { ...fact("inspection_due", "May"), statement: "May 12." },
        ...Array.from({ length: 15 }, (_, index) => ({
          ...fact("other", String(index)),
          statement: `Detail ${index}`,
        })),
      ],
    });
    const pack = await store.recall({
      reader,
      question: "When are Celeste’s inspections due?",
      budget: { tokens: 1000 },
    });
    expect(pack.memories[0]?.statement).toBe("May 12.");
  });

  it("restores stored cardinality and relations after a host retires its vocabulary", async () => {
    const empty = await copyOf(open());
    const { entities } = await fleet().addMemories({
      change: crypto.randomUUID(),
      access,
      entities: [
        vessel,
        { key: "device", kind: "instrument", names: ["Sonar"] },
      ],
      memories: [
        fact("inspection_due", "May"),
        { ...fact("carries", "Sonar"), value: undefined, object: "device" },
      ],
    });
    const { id } = await fleet().startExport("test");
    await expect(exportSettled(fleet, id)).resolves.toBe("done");
    await expect(restoredAfterLoss(open, id, empty)).resolves.toBe("done");
    const entity = entities.ship ?? "";
    const card = await open().readCard({ reader, entity });
    expect(card?.relations).toMatchObject([
      { attribute: "carries", other: { id: entities.device } },
    ]);
    const snapshot = await copyOf(open());
    const rows = snapshot.tables.find(({ name }) => name === "memories")?.rows;
    expect(
      rows?.find(({ attribute }) => attribute === "inspection_due")
    ).toMatchObject({ one_value: 1, value: "May", object: null });
    expect(
      rows?.find(({ attribute }) => attribute === "carries")
    ).toMatchObject({ one_value: 0, value: null });
  });

  it("replaces a single value within one lineage and disputes conflicting evidence", async () => {
    const store = env.FLEET_STORE.getByName("brain");
    const first = await write(
      store,
      fact("inspection_due", "May"),
      fact("area", "Baltic")
    );
    const entity = first.entities.ship ?? "";
    await write(store, fact("inspection_due", "June"));
    await write(store, fact("inspection_due", "July", "inspector"));
    const card = await store.readCard({ reader, entity });
    expect(card?.attributes).toMatchObject([
      { attribute: "inspection_due", contested: true },
      { attribute: "area", contested: false },
    ]);
    expect(
      card?.attributes[0]?.memories
        .map((memory) => memory.value ?? "")
        .toSorted()
    ).toStrictEqual(["July", "June"]);
  });

  // A custom field must never grant the right to speak as a person or
  // turn an unverified target into a relation.
  it("requires a person’s own word and a declared relation", async () => {
    const store = env.FLEET_STORE.getByName("brain");
    const { entities } = await write(store, fact("area", "Pacific"));
    const entity = entities.ship ?? "";
    await expect(write(store, fact("captain_note", "Private"))).rejects.toThrow(
      "own word"
    );
    await expect(
      write(store, {
        ...fact("captain_note", "Private"),
        speaker: { kind: "internal", person: "sam" },
        basis: { kind: "writer", writer: "sam" },
      })
    ).rejects.toThrow("own word");
    await expect(
      write(open(), { ...fact("area", "Baltic"), type: "preference" })
    ).rejects.toThrow("own word");
    const link = async (attribute: string) =>
      await store.addMemories({
        access,
        change: crypto.randomUUID(),
        entities: [
          { key: "ship", kind: "vessel", id: entity },
          { key: "device", kind: "instrument", names: ["Sonar"] },
        ],
        memories: [
          { ...fact(attribute, ""), value: undefined, object: "device" },
        ],
      });
    await expect(link("cargo")).rejects.toThrow("needs a value");
    await link("carries");
    const linked = await store.readCard({ reader, entity });
    expect(linked?.relations).toMatchObject([
      { attribute: "carries", other: { kind: "instrument" } },
    ]);
  });
});
