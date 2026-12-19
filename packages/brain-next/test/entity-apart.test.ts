// An entity an add makes apart (contract.ts `NewEntity.apart`): new,
// whatever its identifiers would link it to, in a person's own store
// alone. Ways it fails, first: the shared store takes it, so any writer
// forks an entity others' adds link to by its identifier; it links where
// it was asked apart, so a person's note lands on a card of theirs that
// stands for no one; it is asked with an id or as the store's own, so
// either is made twice; another entity of the same add takes its
// identifier from it, so it lands on the card apart too. Every test has a
// person of its own.
import type { NewEntity, NewMemory } from "@grasp-os/brain-next/contract";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import type { Store } from "./entity-helpers.ts";
import { audience, fact, readerOf, shared, unique } from "./entity-helpers.ts";

const own = (person: string): Store =>
  env.BRAIN_STORE.getByName(`person:${person}`);

/** An RPC call's answer as a plain promise, awaited: a refusal is the test's alone. */
const called = async <T>(rpc: Promise<T>): Promise<T> => await rpc;

/** A memory of `person`'s own word about the entity of key `p`. */
const theirWord = (person: string, statement: string): NewMemory => ({
  about: "p",
  type: "fact",
  statement,
  speaker: { kind: "internal", person },
  basis: { kind: "writer", writer: person },
});

/** Adds `statement` about `entity` to `person`'s own store: the entity's id. */
const remember = async (
  person: string,
  entity: Omit<NewEntity, "key">,
  statement: string
): Promise<string> => {
  const added = await own(person).addMemories({
    change: crypto.randomUUID(),
    access: { kind: "owner", person },
    reader: readerOf(person),
    entities: [{ key: "p", ...entity }],
    memories: [theirWord(person, statement)],
  });
  return added.entities.p ?? "";
};

describe("an entity apart", () => {
  it("is new in a person's own store though another holds its identifier, and an add by that identifier alone still links to the first", async () => {
    const person = unique("p");
    const ref = { type: "ref", value: unique("grasp:test") } as const;
    const first = await remember(
      person,
      { kind: "person", identifiers: [ref] },
      "Prefers email"
    );
    const apart = await remember(
      person,
      { kind: "person", identifiers: [ref], apart: true },
      "Prefers calls"
    );
    const linked = await remember(
      person,
      { kind: "person", identifiers: [ref] },
      "Works in sales"
    );
    expect({ apart: apart === first, linked }).toStrictEqual({
      apart: false,
      linked: first,
    });
  });

  it("takes no other entity of its add by the identifier they share, which links to the card holding it", async () => {
    const person = unique("p");
    const ref = { type: "ref", value: unique("grasp:test") } as const;
    const first = await remember(
      person,
      { kind: "person", identifiers: [ref] },
      "Prefers email"
    );
    const added = await own(person).addMemories({
      change: crypto.randomUUID(),
      access: { kind: "owner", person },
      reader: readerOf(person),
      entities: [
        { key: "p", kind: "person", identifiers: [ref], apart: true },
        { key: "q", kind: "person", identifiers: [ref] },
      ],
      memories: [
        theirWord(person, "Prefers calls"),
        { ...theirWord(person, "Works in sales"), about: "q" },
      ],
    });
    expect({
      apart: added.entities.p === first,
      linked: added.entities.q,
    }).toStrictEqual({ apart: false, linked: first });
  });

  it.each([false, true])(
    "links one entity of an add to another by an identifier they share on evidence, which parts it once the memory giving it is retired: %s",
    async (retired) => {
      const person = unique("p");
      const reader = readerOf(person);
      const ref = { type: "ref", value: unique("grasp:test") } as const;
      const jan = await remember(
        person,
        { kind: "person", names: [unique("Jan Bakker")] },
        "Jan's card"
      );
      // Of Jan's card by its id, that it holds the identifier, and Anna,
      // by it alone, on his card through that.
      const added = await own(person).addMemories({
        change: crypto.randomUUID(),
        access: { kind: "owner", person },
        reader,
        entities: [
          { key: "p", kind: "person", id: jan, identifiers: [ref] },
          {
            key: "q",
            kind: "person",
            names: [unique("Anna Smit")],
            identifiers: [ref],
          },
        ],
        memories: [
          theirWord(person, "Jan holds the ref"),
          { ...theirWord(person, "Anna leads sales"), about: "q" },
        ],
      });
      if (retired) {
        await own(person).retireMemory({
          memory: added.memories[0] ?? "",
          reader,
          writer: person,
          change: crypto.randomUUID(),
        });
      }
      const { memories } = await own(person).readMemories({
        entity: jan,
        reader,
        history: true,
      });
      expect({
        linked: added.entities.q === jan,
        onJan: memories.some(
          ({ statement }) => statement === "Anna leads sales"
        ),
      }).toStrictEqual({ linked: true, onJan: !retired });
    }
  );

  it("is refused by the shared store, and with an id or as the store's own anywhere", async () => {
    const person = unique("p");
    const group = unique("team");
    const email = `${unique("x")}@acme.test`;
    const held = await shared().addMemories({
      change: crypto.randomUUID(),
      access: audience(group),
      entities: [
        {
          key: "p",
          kind: "person",
          identifiers: [{ type: "email", value: email }],
        },
      ],
      memories: [fact("p", "Leads sales")],
    });
    await expect(
      called(
        shared().addMemories({
          change: crypto.randomUUID(),
          access: audience(group),
          entities: [
            {
              key: "p",
              kind: "person",
              identifiers: [{ type: "email", value: email }],
              apart: true,
            },
          ],
          memories: [fact("p", "Leads marketing")],
        })
      )
    ).rejects.toThrow(/apart, which only a person's own store makes/u);
    await expect(
      called(
        remember(
          person,
          { kind: "person", id: held.entities.p ?? "", apart: true },
          "Prefers calls"
        )
      )
    ).rejects.toThrow(/An entity apart is a new one/u);
    await expect(
      called(remember(person, { kind: "person", own: true, apart: true }, "Me"))
    ).rejects.toThrow(/An entity apart is a new one/u);
  });
});
