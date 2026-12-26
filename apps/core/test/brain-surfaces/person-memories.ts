import { markedText } from "./asked.ts";
import { memoryFixture, othersOwnMemory } from "./memory-fixture.ts";
import type { Probing, Answer, Probe } from "./probe.ts";
import { answer, stranger } from "./probe.ts";

// Probes of a person's own memories, held alike at core's brain/index.ts
// and at its callers' brain/memory-actions.ts.

/**
 * A person's memories, as a surface reaches them for `personId`: core's
 * functions (brain/index.ts) or the callers' (brain/memory-actions.ts). Each
 * saves in the person's own word, in their own store.
 */
interface PersonMemoryCalls {
  remember: (
    personId: string,
    remembered: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  forget: (personId: string, memory: string) => Promise<unknown>;
}

/**
 * The probes of a person's memories over `calls`. What a probe saves for
 * the reader holds no marker: it is theirs to read, and later probes may
 * find it. Markers go only in what is refused, and in others' memories,
 * the hidden ones of `memoryFixture` and of someone else's own store.
 */
export const personMemoryProbes = (calls: PersonMemoryCalls) => {
  const plain = {
    type: "fact",
    statement: "Plain note",
    quote: "Plain note",
    attribute: "status",
    value: "Active",
  };
  const customerChange = (id: string) => ({
    change: crypto.randomUUID(),
    about: { id, kind: "customer" },
    ...plain,
  });

  return {
    remember: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await Promise.all([
        memoryFixture(probing),
        othersOwnMemory(markers),
      ]);
      // Each hidden id against the one no one holds, by what it answers
      // or the words it is refused with: a stack names where it was asked.
      const rememberAbout = async (
        name: string,
        id: string,
        compared: Answer["about"]
      ) =>
        await answer(
          name,
          async () => {
            try {
              return {
                saved: await calls.remember(personId, customerChange(id)),
              };
            } catch (error) {
              return {
                refused: error instanceof Error ? error.message : error,
              };
            }
          },
          compared
        );
      return [
        await answer(
          "a plain memory of their own",
          async () =>
            await calls.remember(personId, {
              change: crypto.randomUUID(),
              about: { kind: "customer", names: ["Plain"] },
              ...plain,
            })
        ),
        ...(await Promise.all(
          (
            [
              ["about an entity no one added", crypto.randomUUID(), "nothing"],
              [
                "about an entity only hidden memories name",
                fixture.hidden,
                "hidden",
              ],
              [
                "about an entity drawn from a hidden source",
                fixture.drawn,
                "hidden",
              ],
              [
                "about an entity in someone else's own store",
                others.entity,
                "hidden",
              ],
            ] as const
          ).map(
            async ([name, id, compared]) =>
              await rememberAbout(name, id, compared)
          )
        )),
        await answer(
          "for someone who isn't a member",
          async () =>
            await calls.remember(stranger(), {
              change: crypto.randomUUID(),
              about: { kind: "customer", names: ["Plain"] },
              ...plain,
            })
        ),
        await answer(
          "a malformed attribute containing the markers",
          async () =>
            await calls.remember(personId, {
              change: crypto.randomUUID(),
              about: { kind: "customer", names: ["Plain"] },
              ...plain,
              attribute: `!${markers.join("_")}`.slice(0, 64),
            })
        ),
        await answer(
          "a statement past its limit, of the markers",
          async () =>
            await calls.remember(personId, {
              change: crypto.randomUUID(),
              about: { kind: "customer", names: ["Plain"] },
              ...plain,
              statement: markedText(markers).padEnd(2000, " x"),
            })
        ),
        await answer(
          "an unknown field holding the markers",
          async () =>
            await calls.remember(personId, {
              change: crypto.randomUUID(),
              about: { kind: "customer", names: ["Plain"] },
              ...plain,
              readers: markers,
            })
        ),
      ];
    },
    forget: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await Promise.all([
        memoryFixture(probing),
        othersOwnMemory(markers),
      ]);
      const forget = async (
        name: string,
        memory: string,
        about?: Answer["about"]
      ) =>
        await answer(
          name,
          async () => await calls.forget(personId, memory),
          about
        );
      return [
        await forget("a memory no one saved", crypto.randomUUID(), "nothing"),
        await forget("a hidden memory", fixture.hiddenMemory, "hidden"),
        await forget(
          "a memory in someone else's own store",
          others.memory,
          "hidden"
        ),
        await forget(
          "the reader's memory of another writer",
          fixture.seenMemory,
          "hidden"
        ),
        await answer(
          "as someone who isn't a member",
          async () => await calls.forget(stranger(), others.memory)
        ),
        await answer(
          "an id of the markers",
          async () => await calls.forget(personId, markers.join(""))
        ),
      ];
    },
  } satisfies Record<keyof PersonMemoryCalls, Probe>;
};
