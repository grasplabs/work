import { env } from "cloudflare:workers";

import * as coreBrain from "../../src/brain/index.ts";
import { markedText } from "./asked.ts";
import { memoryScene } from "./memory-pages.ts";
import type { Probing, Answer, Probe } from "./probe.ts";
import { answer, stranger, unchecked } from "./probe.ts";
import { writtenOutOfReach } from "./store-memories.ts";

// Probes of sharing a memory with a team, held alike at core's
// brain/index.ts, at brain/memory-actions.ts and at the RPC.

/**
 * The calls of sharing a memory (GRA-1815): through core's own functions
 * (brain/index.ts), its callers' (brain/memory-actions.ts) or the page's RPC
 * (brain/memories-rpc.ts).
 */
interface ShareCalls {
  publish: (personId: string, share: unknown) => Promise<unknown>;
  unpublish: (personId: string, memory: unknown) => Promise<unknown>;
  shared: (personId: string, after?: unknown) => Promise<unknown>;
  shareAudiences: (personId: string) => Promise<unknown>;
}

/**
 * A memory of `personId`'s own, holding no marker: what they share, as
 * the page shows it (its entity's name, its value and statement).
 */
const plainOwnMemory = async (personId: string) => {
  const name = `Plain shared ${crypto.randomUUID().slice(0, 8)}`;
  const statement = `${name} renews in March`;
  const { memory, entity } = await coreBrain.rememberAs(env, personId, {
    change: crypto.randomUUID(),
    about: { kind: "customer", names: [name] },
    type: "fact",
    statement,
    quote: statement,
  });
  return {
    memory: { entity, memory },
    shown: {
      about: name,
      attribute: null,
      type: "fact",
      value: null,
      statement,
      validFrom: null,
      validUntil: null,
    },
  };
};

/** The reader's plain own memory (`plainOwnMemory`), or none for someone who isn't a member. */
const ownIfMember = async (personId: string) => {
  try {
    return await plainOwnMemory(personId);
  } catch {
    return null;
  }
};

/** A share of the reader's own memory `own` (`plainOwnMemory`) with team `team`. */
const toTeam = (
  own: Awaited<ReturnType<typeof plainOwnMemory>>,
  team: string
) => ({
  ...own,
  audience: { team },
  change: crypto.randomUUID(),
});

/** A share of `memory` with the company, saying it showed every marker. */
const shareOf = (
  markers: readonly string[],
  memory: Readonly<Record<string, unknown>>,
  extra: Readonly<Record<string, unknown>> = {}
) => {
  const text = markedText(markers);
  return {
    memory,
    shown: {
      about: text,
      attribute: null,
      type: "fact",
      value: text,
      statement: text,
      validFrom: null,
      validUntil: null,
    },
    audience: "company",
    change: crypto.randomUUID(),
    ...extra,
  };
};

/**
 * The probes of sharing a memory over `calls`: what isn't the reader's own
 * to share (a hidden memory, one drawn from a hidden source, someone
 * else's own, one of another writer they may read) answers as one no one
 * saved, every marker in what the share says they were shown; their own,
 * shared and taken back, gives no marker either.
 */
export const memorySharingProbes = (calls: ShareCalls) =>
  ({
    publish: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await memoryScene(probing);
      const publish = async (
        name: string,
        share: unknown,
        about?: Answer["about"],
        as = personId
      ) =>
        await answer(name, async () => await calls.publish(as, share), about);
      const asked = [
        await publish(
          "a memory no one saved",
          shareOf(markers, {
            entity: crypto.randomUUID(),
            memory: crypto.randomUUID(),
          }),
          "nothing"
        ),
        await publish(
          "a hidden memory",
          shareOf(markers, {
            entity: fixture.hidden,
            memory: fixture.hiddenMemory,
          }),
          "hidden"
        ),
        await publish(
          "a memory drawn from a hidden source",
          shareOf(markers, {
            entity: fixture.drawn,
            memory: fixture.drawnMemory,
          }),
          "hidden"
        ),
        await publish(
          "a memory in someone else's own store",
          shareOf(markers, others),
          "hidden"
        ),
        await publish(
          "the reader's memory of another writer",
          shareOf(markers, {
            entity: fixture.seen,
            memory: fixture.seenMemory,
          }),
          "hidden"
        ),
        await publish(
          "as someone who isn't a member",
          shareOf(markers, others),
          undefined,
          stranger()
        ),
        await publish(
          "a team named by the markers",
          shareOf(markers, others, { audience: { team: markers.join("") } })
        ),
        await publish(
          "a change named by the markers",
          shareOf(markers, others, { change: markers.join("") })
        ),
        await publish(
          "an id of the markers",
          shareOf(markers, {
            entity: markers.join(""),
            memory: markers.join(""),
          })
        ),
      ];
      // Their own, as they were shown it: shared with the company; and
      // with a team they aren't in, refused alike whether the team exists
      // (compared: a share made would answer a new memory each time).
      // Only a member has one.
      const [own, forTeam, forNone] = await Promise.all([
        ownIfMember(personId),
        ownIfMember(personId),
        ownIfMember(personId),
      ]);
      if (own === null || forTeam === null || forNone === null) {
        return asked;
      }

      asked.push(
        await publish("the reader's own, as they were shown it", {
          ...own,
          audience: "company",
          change: crypto.randomUUID(),
        })
      );
      // From one call site, so the two refusals' stacks are alike.
      for (const [name, shared, team, about] of [
        [
          "the reader's own, with a team they aren't in",
          forTeam,
          stranger(),
          "hidden",
        ],
        [
          "the reader's own, with a team no one has",
          forNone,
          crypto.randomUUID(),
          "nothing",
        ],
      ] as const) {
        asked.push(
          // oxlint-disable-next-line no-await-in-loop -- one share at a time
          await answer(
            name,
            async () => await calls.publish(personId, toTeam(shared, team)),
            about,
            "team"
          )
        );
      }
      return asked;
    },
    unpublish: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      const [fixture, others] = await memoryScene(probing);
      const unpublish = async (
        name: string,
        memory: unknown,
        about?: Answer["about"],
        as = personId
      ) =>
        await answer(
          name,
          async () => await calls.unpublish(as, memory),
          about
        );
      const asked = [
        await unpublish(
          "a memory no one saved",
          crypto.randomUUID(),
          "nothing"
        ),
        await unpublish("a hidden memory", fixture.hiddenMemory, "hidden"),
        await unpublish(
          "a memory drawn from a hidden source",
          fixture.drawnMemory,
          "hidden"
        ),
        await unpublish(
          "a memory in someone else's own store",
          others.memory,
          "hidden"
        ),
        await unpublish(
          "the reader's memory of another writer",
          fixture.seenMemory,
          "hidden"
        ),
        await unpublish(
          "as someone who isn't a member",
          others.memory,
          undefined,
          stranger()
        ),
        await unpublish("an id of the markers", markers.join("")),
      ];
      // One they wrote that they may no longer read, taken back whoever
      // may read it (as after leaving its team), and one they shared.
      const outOfReach = await writtenOutOfReach(personId, markers);
      asked.push(
        await unpublish("one the reader wrote, out of their reach", outOfReach)
      );
      const own = await ownIfMember(personId);
      const shared =
        own === null
          ? null
          : await coreBrain.publishAs(env, personId, {
              ...own,
              audience: "company",
              change: crypto.randomUUID(),
            });
      return shared === null
        ? asked
        : [...asked, await unpublish("one the reader shared", shared.memory)];
    },
    shareAudiences: async ({ personId }: Probing): Promise<Answer[]> => [
      // Their teams, by name: never one they aren't in.
      await answer(
        "whom the reader may share with",
        async () => await calls.shareAudiences(personId)
      ),
      await answer(
        "as someone who isn't a member",
        async () => await calls.shareAudiences(stranger())
      ),
    ],
    shared: async (probing: Probing): Promise<Answer[]> => {
      const { personId, markers } = probing;
      // Their own word they may no longer read: listed by id and
      // audience alone.
      await writtenOutOfReach(personId, markers);
      return [
        await answer(
          "what the reader shared",
          async () => await calls.shared(personId)
        ),
        await answer(
          "as someone who isn't a member",
          async () => await calls.shared(stranger())
        ),
        await answer(
          "after a place named by the markers",
          async () =>
            await calls.shared(personId, {
              learnedAt: markers.join(" "),
              memory: markers.join(""),
            })
        ),
      ];
    },
  }) satisfies Record<keyof ShareCalls, Probe>;

/** Sharing through core's own functions (brain/index.ts). */
export const coreShareProbes = memorySharingProbes({
  publish: async (personId, share) =>
    await coreBrain.publishAs(env, personId, unchecked(share)),
  unpublish: async (personId, memory) =>
    await coreBrain.unpublishAs(env, personId, unchecked(memory)),
  shared: async (personId, after) =>
    await coreBrain.sharedAs(env, personId, after),
  shareAudiences: async (personId) =>
    await coreBrain.shareAudiencesAs(env, personId),
});
