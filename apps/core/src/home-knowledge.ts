import { homePreferencesErrors } from "@grasp-os/shared/home-preferences";

import { verifyCompanyEvidenceOfEach } from "./company-evidence.ts";
import type { Pin } from "./company-evidence.ts";
import { workspace } from "./durable-objects.ts";
import type { HomeCard, KeptPrepared } from "./home-brief-cache.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";

// What a draft of a person's Home rests on of the company's knowledge
// (home-drafts.ts), checked again whenever it is kept, shown or used, as a
// teammate's draft is: a fact withdrawn, erased or changed since takes the
// draft that was written from it along.

/** For a model call to ask before each request: throws once something `pins` names no longer stands. */
export const requirePins =
  (env: Env, personId: string, pins: readonly Pin[]) =>
  async (): Promise<void> => {
    const [state] = await verifyCompanyEvidenceOfEach(env, personId, [pins]);
    if (state !== "current") {
      throw new Error("What the company knows changed under a draft");
    }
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
  const states = await verifyCompanyEvidenceOfEach(
    env,
    personId,
    cards.map(({ prepared }) => prepared?.pins ?? [])
  );
  return await Promise.all(
    cards.map(async (card, at) => {
      const state = states[at];
      if (card.prepared === null || state === "current") {
        return card;
      }
      if (state !== "unavailable") {
        await workspace(env, personalWorkspaceId(personId)).dropHomeCard(
          personId,
          card.entry.key,
          card.prepared.revision
        );
      }
      return { ...card, prepared: null };
    })
  );
};

/** Refuses with `home.thread_moved` once anything the draft of `card` rests on no longer stands. */
export const requireStanding = async (
  env: Env,
  personId: string,
  card: HomeCard
): Promise<void> => {
  const [standing] = await withStandingDrafts(env, personId, [card]);
  if (standing?.prepared !== card.prepared) {
    throw homePreferencesErrors.create("home.thread_moved");
  }
};
