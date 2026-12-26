import { env } from "cloudflare:workers";

import * as coreBrain from "../../src/brain/index.ts";
import {
  plainSupplier,
  memoryFixture,
  othersOwnMemory,
  othersOwnEntity,
} from "./memory-fixture.ts";
import { corePersonProbes, corePageProbes } from "./memory-pages.ts";
import { coreShareProbes } from "./memory-sharing.ts";
import { showingEntities, answer, stranger } from "./probe.ts";
import type { Answer, Probe } from "./probe.ts";

// Probes of core's brain/index.ts for a person's memories.

/** The exports of core's brain/index.ts for a person's memories, probed after the store's memories (`corePersonMemories`). */
export type CorePersonMember =
  | "rememberAs"
  | "forgetAs"
  | "memoryChoices"
  | "ownEntityAs"
  | "ownEntityIdAs"
  | "ownWordAs"
  | "profileAs"
  | "shelfAs"
  | "memoriesAs"
  | "contestedAs"
  | "confirmAs"
  | "correctAs"
  | "addAs"
  | "publishAs"
  | "unpublishAs"
  | "sharedAs"
  | "shareAudiencesAs";

/** One probe per export of core's brain/index.ts for a person's memories. */
export const corePersonMemories = {
  rememberAs: corePersonProbes.remember,
  forgetAs: corePersonProbes.forget,
  // A supplier besides: one more entity the page shows.
  shelfAs: showingEntities(async (probing) => [
    ...(await corePageProbes.shelf(probing)),
    await answer("a supplier it may see", async () => {
      const { name } = await plainSupplier();
      return await coreBrain.shelfAs(env, probing.personId, {
        search: name,
        from: { store: "shared" },
      });
    }),
  ]),
  memoriesAs: corePageProbes.memories,
  contestedAs: corePageProbes.contested,
  confirmAs: corePageProbes.confirm,
  correctAs: corePageProbes.correct,
  addAs: corePageProbes.remember,
  publishAs: coreShareProbes.publish,
  unpublishAs: coreShareProbes.unpublish,
  sharedAs: coreShareProbes.shared,
  shareAudiencesAs: coreShareProbes.shareAudiences,
  // An entity of the reader's own store: one in the shared store, one in
  // someone else's own store and one no one added answer alike.
  ownEntityAs: async (probing) => {
    const { personId, markers } = probing;
    const [fixture, others] = await Promise.all([
      memoryFixture(probing),
      othersOwnMemory(markers),
    ]);
    const read = async (
      name: string,
      entity: string,
      about?: Answer["about"],
      as = personId
    ) =>
      await answer(
        name,
        async () => await coreBrain.ownEntityAs(env, as, entity),
        about
      );
    return [
      await read("an entity no one added", crypto.randomUUID(), "nothing"),
      await read("one only hidden memories name", fixture.hidden, "hidden"),
      await read("one drawn from a hidden source", fixture.drawn, "hidden"),
      await read("one in someone else's own store", others.entity, "hidden"),
      await read(
        "as someone who isn't a member",
        others.entity,
        undefined,
        stranger()
      ),
      await read("an id of the markers", markers.join("")),
    ];
  },
  // What the reader's own memories say, to check a save that replaces
  // them (GRA-2184): one in the shared store, one in someone else's own
  // store and one no one added answer alike, null.
  ownWordAs: async (probing) => {
    const { personId, markers } = probing;
    const [fixture, others] = await Promise.all([
      memoryFixture(probing),
      othersOwnMemory(markers),
    ]);
    const read = async (
      name: string,
      entity: string,
      memory: string,
      about?: Answer["about"],
      as = personId
    ) =>
      await answer(
        name,
        async () => await coreBrain.ownWordAs(env, as, entity, [memory]),
        about
      );
    return [
      await read(
        "a memory no one added",
        crypto.randomUUID(),
        crypto.randomUUID(),
        "nothing"
      ),
      await read(
        "a hidden memory of the shared store",
        fixture.hidden,
        fixture.hiddenMemory,
        "hidden"
      ),
      await read(
        "one drawn from a hidden source",
        fixture.drawn,
        fixture.drawnMemory,
        "hidden"
      ),
      await read(
        "one in someone else's own store",
        others.entity,
        others.memory,
        "hidden"
      ),
      await read(
        "as someone who isn't a member",
        others.entity,
        others.memory,
        undefined,
        stranger()
      ),
      await read("an id of the markers", markers.join(""), markers.join("")),
    ];
  },
  // The reader's profile (GRA-1745): theirs alone, whatever someone
  // else's holds; refused for someone who isn't a member.
  profileAs: async ({ personId, markers }) => {
    await othersOwnEntity(markers);
    return [
      await answer(
        "the reader's own",
        async () => await coreBrain.profileAs(env, personId)
      ),
      await answer(
        "as someone who isn't a member",
        async () => await coreBrain.profileAs(env, stranger())
      ),
    ];
  },
  // The reader's own entity (GRA-1836): theirs alone, whatever someone
  // else's holds; refused for someone who isn't a member.
  ownEntityIdAs: async ({ personId, markers }) => {
    // As the RPC's probe: the reader's own, before and after someone
    // else's own entity holds marked memories, the same both times.
    const before = await answer(
      "the reader's own, before anyone else's holds marked memories",
      async () => await coreBrain.ownEntityIdAs(env, personId),
      "nothing"
    );
    await othersOwnEntity(markers);
    return [
      before,
      await answer(
        "the reader's own, once someone else's holds marked memories",
        async () => await coreBrain.ownEntityIdAs(env, personId),
        "hidden"
      ),
      await answer(
        "as someone who isn't a member",
        async () => await coreBrain.ownEntityIdAs(env, stranger())
      ),
      await answer(
        "as a person named by the markers",
        async () => await coreBrain.ownEntityIdAs(env, markers.join(""))
      ),
    ];
  },
  // The Brain's own lists and bounds, the same for every reader: no reader
  // asks, and no marker can be in them.
  memoryChoices: async () => [
    await answer(
      "the lists",
      async () => await Promise.resolve(coreBrain.memoryChoices)
    ),
  ],
} satisfies Record<CorePersonMember, Probe>;
