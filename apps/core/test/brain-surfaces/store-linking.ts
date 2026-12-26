import { recallBudgetMax } from "@grasp-os/brain/contract";
import type { Access, Brain } from "@grasp-os/brain/contract";

import { markedText } from "./asked.ts";
import { othersOwnEntity } from "./memory-fixture.ts";
import type { Answer, Probe } from "./probe.ts";
import { answer, refusedWith, stranger, unchecked } from "./probe.ts";
import { recallFixture } from "./recall-fixture.ts";
import { personalStore, store } from "./store-access.ts";

// Probes of the store's linking of entities.

/** The probes of cards. */
export const linkingProbes = {
  // Someone else's own entity, with marked memories about it, answers the
  // reader as a store that never made one does (GRA-1836).
  ownEntity: async ({ markers, reader }) => {
    // A refusal by its words alone: the object's id it carries is no answer.
    const read = async (name: string, brain: Brain, about?: Answer["about"]) =>
      await answer(
        name,
        async () =>
          await refusedWith(async () => {
            await brain.ownEntity({ reader });
          }),
        about
      );
    return [
      await read(
        "someone else's own store, holding marked memories about their own entity",
        personalStore(await othersOwnEntity(markers)),
        "hidden"
      ),
      await read(
        "someone else's own store, never written",
        personalStore(stranger()),
        "nothing"
      ),
      await read("the shared store", store()),
      await read("the reader's own store", personalStore(reader.person)),
    ];
  },
  // Someone else's profile, their own entity holding marked memories,
  // answers the reader as a store never written does (GRA-1745).
  readProfile: async ({ markers, reader }) => {
    const budget = { tokens: recallBudgetMax };
    // The profile it answers, or the refusal's words alone (the object's
    // id a refusal carries is no answer), so its markers are checked.
    const read = async (name: string, brain: Brain, about?: Answer["about"]) =>
      await answer(
        name,
        async () => {
          try {
            return await brain.readProfile({ reader, budget });
          } catch (error) {
            return {
              refused: error instanceof Error ? error.message : "not an error",
            };
          }
        },
        about
      );
    return [
      await read(
        "someone else's own store, holding marked memories about their own entity",
        personalStore(await othersOwnEntity(markers)),
        "hidden"
      ),
      await read(
        "someone else's own store, never written",
        personalStore(stranger()),
        "nothing"
      ),
      await read("the shared store", store()),
      await answer(
        "the reader's own store",
        async () =>
          await personalStore(reader.person).readProfile({ reader, budget })
      ),
    ];
  },
  readCard: async (probing) => {
    const { reader } = probing;
    const fixture = await recallFixture(probing);
    const read = async (
      name: string,
      entity: string,
      about?: Answer["about"],
      asOf?: Date
    ) =>
      await answer(
        name,
        async () =>
          await store().readCard({
            entity,
            reader,
            ...(asOf === undefined ? {} : { asOf }),
          }),
        about
      );
    // An add of the reader's names an entity as one of theirs and a hidden
    // one are named: it links to theirs, never the hidden one, so its card
    // holds no marker.
    const linkedBeside = async (): Promise<Answer[]> => {
      const [group] = reader.groups;
      if (group === undefined) {
        return [];
      }
      const name = `Twin ${crypto.randomUUID().slice(0, 8)}`;
      const named = (
        access: Access,
        statement: string,
        extra: { attribute?: string; value?: string } = {}
      ) => ({
        change: crypto.randomUUID(),
        access,
        entities: [{ key: "c", kind: "customer" as const, names: [name] }],
        memories: [
          {
            about: "c",
            type: "fact" as const,
            statement,
            speaker: { kind: "system" as const },
            basis: { kind: "writer" as const, writer: stranger() },
            ...extra,
          },
        ],
      });
      const text = markedText(probing.markers);
      await store().addMemories(
        named({ kind: "audience", group }, `${name} is a customer`)
      );
      await store().addMemories(
        named({ kind: "audience", group: stranger() }, text, {
          attribute: "status",
          value: text,
        })
      );
      const linked = await store().addMemories(
        named({ kind: "audience", group }, `${name} renews in March`)
      );
      return [
        await read(
          "the reader's own, linked by a name a hidden entity holds too",
          linked.entities.c ?? ""
        ),
      ];
    };
    return [
      ...(await linkedBeside()),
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
        "the reader's own, which hidden memories end, contest and relate",
        fixture.seen
      ),
      await read(
        "the reader's own, as of now",
        fixture.seen,
        undefined,
        new Date()
      ),
      await read(
        "the reader's own, before anything",
        fixture.seen,
        undefined,
        new Date(0)
      ),
      await answer(
        "the reader's own, a page of one at a time",
        async () =>
          await store().readCard({ entity: fixture.seen, reader, limit: 1 })
      ),
      await answer(
        "the reader's own, after a cursor of markers",
        async () =>
          await store().readCard({
            entity: fixture.seen,
            reader,
            after: unchecked({ memory: probing.markers.join("") }),
          })
      ),
    ];
  },
} satisfies Record<string, Probe>;
