import { verifyCompanyEvidence } from "./company-evidence.ts";
import type { Check, Pin } from "./company-evidence.ts";
import { workspace } from "./durable-objects.ts";
import type { KeptPrepared } from "./home-brief-cache.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";

// What a draft of a person's Home rests on of the company's knowledge
// (home-drafts.ts), checked again whenever it is kept, shown or used, as a
// teammate's draft is: a fact withdrawn, erased or changed since takes the
// draft that was written from it along.

/** Whether each of `drafts`, by the pins it rests on, still stands for `personId`, in their order. */
export const checkPins = async (
  env: Env,
  personId: string,
  drafts: readonly (readonly Pin[])[]
): Promise<Check[]> => {
  const all = drafts.flat();
  const together =
    all.length === 0
      ? "current"
      : await verifyCompanyEvidence(env, personId, all);
  // One state for them all: which draft it is of only shows one by one.
  return await Promise.all(
    drafts.map(async (pins) =>
      together === "current" || pins.length === 0
        ? "current"
        : await verifyCompanyEvidence(env, personId, pins)
    )
  );
};

/**
 * `cards` of `personId`'s brief, each prepared only while all its draft
 * rests on still stands. One that doesn't is dropped, so it is prepared
 * again; one that couldn't be checked now is only held back.
 */
export const withStandingDrafts = async <
  Card extends { entry: { key: string }; prepared: KeptPrepared | null },
>(
  env: Env,
  personId: string,
  cards: readonly Card[]
): Promise<Card[]> => {
  const states = await checkPins(
    env,
    personId,
    cards.map(({ prepared }) => prepared?.pins ?? [])
  );
  return await Promise.all(
    cards.map(async (card, at) => {
      const state = states[at];
      if (state === "current") {
        return card;
      }
      if (state !== "unavailable") {
        await workspace(env, personalWorkspaceId(personId)).dropHomeCard(
          personId,
          card.entry.key
        );
      }
      return { ...card, prepared: null };
    })
  );
};
