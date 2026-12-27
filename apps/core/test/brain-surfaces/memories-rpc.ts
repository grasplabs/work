import { env } from "cloudflare:workers";

import { BrainMemoriesRpc } from "../../src/brain/memories-rpc.ts";
import {
  memoryFixture,
  othersOwnMemory,
  othersOwnEntity,
} from "./memory-fixture.ts";
import { showingPage, memoryPageProbes } from "./memory-pages.ts";
import { memorySharingProbes } from "./memory-sharing.ts";
import { sessionOf, answer, stranger, unchecked } from "./probe.ts";
import type { Answer, Probe } from "./probe.ts";

// Probes of the memories page's RPC (`session.brainMemories`).

/** The memories' RPC for `personId`, signed in as a member. */
export const memoriesAs = (personId: string): BrainMemoriesRpc =>
  new BrainMemoriesRpc(
    env,
    async () => await Promise.resolve(sessionOf(personId))
  );

/** `value` as the page sends it over RPC: every date as ISO 8601, at any depth. */
const onTheWire = (value: unknown): unknown => {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, each]: [string, unknown]) => [
        key,
        onTheWire(each),
      ])
    );
  }
  return value;
};

/**
 * The chat's undo of a saved memory and the Brain's Memories page
 * (brain/memories-rpc.ts, as `session.brainMemories`), as the signed-in
 * person, with what a page could send instead.
 */
export const memoriesRpcProbes = {
  repeatedRequest: async ({ personId }) => [
    await answer(
      "the reader's own request",
      async () => await memoriesAs(personId).repeatedRequest()
    ),
    await answer(
      "as someone who isn't a member",
      async () => await memoriesAs(stranger()).repeatedRequest()
    ),
  ],
  exploreRequest: async ({ personId, markers }) => [
    await answer(
      "someone else's key",
      async () => await memoriesAs(personId).exploreRequest(markers.join("")),
      "hidden"
    ),
    await answer(
      "an unknown key",
      async () =>
        await memoriesAs(personId).exploreRequest(crypto.randomUUID()),
      "nothing"
    ),
  ],
  dismissRequest: async ({ personId, markers }) => [
    await answer(
      "someone else's key",
      async () => {
        await memoriesAs(personId).dismissRequest(markers.join(""));
      },
      "hidden"
    ),
    await answer(
      "an unknown key",
      async () => {
        await memoriesAs(personId).dismissRequest(crypto.randomUUID());
      },
      "nothing"
    ),
  ],
  forget: async (probing) => {
    const { personId, markers } = probing;
    const [fixture, others] = await Promise.all([
      memoryFixture(probing),
      othersOwnMemory(markers),
    ]);
    const forget = async (
      name: string,
      memory: unknown,
      about?: Answer["about"],
      as = personId
    ) =>
      await answer(
        name,
        async () => await memoriesAs(as).forget(unchecked(memory)),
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
      await forget(
        "as someone who isn't a member",
        others.memory,
        undefined,
        stranger()
      ),
      await forget("an id of the markers", markers.join("")),
      await forget("not an id", { memory: markers }),
    ];
  },
  // Which entity is the person themselves: theirs alone, whatever someone
  // else's own entity holds; refused for someone who isn't a member.
  // The reader's own, asked before and after someone else's own entity
  // holds marked memories: the same answer both times (theirs, or the same
  // refusal), so any id handed to the wrong person is a finding.
  ownEntity: async ({ personId, markers }) => {
    const before = await answer(
      "the reader's own, before anyone else's holds marked memories",
      async () => await memoriesAs(personId).ownEntity(),
      "nothing"
    );
    await othersOwnEntity(markers);
    return [
      before,
      await answer(
        "the reader's own, once someone else's holds marked memories",
        async () => await memoriesAs(personId).ownEntity(),
        "hidden"
      ),
      await answer(
        "as someone who isn't a member",
        async () => await memoriesAs(stranger()).ownEntity()
      ),
    ];
  },
  ...showingPage(
    memoryPageProbes({
      shelf: async (personId, search, from) =>
        await memoriesAs(personId).shelf(
          unchecked(search),
          unchecked(from === undefined ? undefined : onTheWire(from))
        ),
      memories: async (personId, entity, after) =>
        await memoriesAs(personId).memories(
          unchecked(entity),
          unchecked(after === undefined ? undefined : onTheWire(after))
        ),
      contested: async (personId, from) =>
        await memoriesAs(personId).contested(
          unchecked(from === undefined ? undefined : onTheWire(from))
        ),
      confirm: async (personId, memory) =>
        await memoriesAs(personId).confirm(unchecked(memory)),
      correct: async (personId, correction) =>
        await memoriesAs(personId).correct(unchecked(correction)),
      remember: async (personId, adding) =>
        await memoriesAs(personId).remember(unchecked(adding)),
    })
  ),
  ...memorySharingProbes({
    publish: async (personId, share) =>
      await memoriesAs(personId).publish(unchecked(share)),
    unpublish: async (personId, memory) =>
      await memoriesAs(personId).unpublish(unchecked(memory)),
    shared: async (personId, after) =>
      await memoriesAs(personId).shared(unchecked(after)),
    shareAudiences: async (personId) =>
      await memoriesAs(personId).shareAudiences(),
  }),
} satisfies Record<
  | "forget"
  | "repeatedRequest"
  | "exploreRequest"
  | "dismissRequest"
  | "ownEntity"
  | "shelf"
  | "memories"
  | "contested"
  | "confirm"
  | "correct"
  | "remember"
  | "publish"
  | "unpublish"
  | "shared"
  | "shareAudiences",
  Probe
>;
