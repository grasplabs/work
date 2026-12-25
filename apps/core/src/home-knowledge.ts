import { homePreferencesErrors } from "@grasp-os/shared/home-preferences";

import { verifyCompanyEvidenceOfEach } from "./company-evidence.ts";
import type { Pin } from "./company-evidence.ts";
import { workspace } from "./durable-objects.ts";
import type { HomeCard, KeptPrepared } from "./home-brief-cache.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { mayAllRead } from "./teammate-access.ts";

// What a draft of a person's Home rests on of the company's knowledge
// (home-drafts.ts), checked again whenever it is kept, shown or used, as a
// teammate's draft is: a fact withdrawn, erased or changed since takes the
// draft that was written from it along. So does what an app said for it:
// once the person may not read that any more, or, asked again right before
// it is sent, once it says something else.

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
      const looked = card.prepared?.looked;
      const state =
        states[at] === "current" && looked !== undefined
          ? await mayAllRead(env, [personId], looked.lookup.workflow)
          : states[at];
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

/**
 * Asks the app again what it said for the draft of a card, before that is
 * sent. Refuses it, and drops the draft, with `home.thread_moved` once it
 * says something else, and with `home.send_failed` while it says nothing.
 */
export const requireLooked = async (
  env: Env,
  personId: string,
  {
    entry,
    prepared: { looked, revision },
  }: { entry: HomeCard["entry"]; prepared: KeptPrepared }
): Promise<void> => {
  if (looked === undefined) {
    return;
  }
  const { lookUp, saidIn } = await import("./teammate-lookup.ts");
  const { said, ...asked } = looked;
  const now = await lookUp(env, { ...asked, reviewers: [personId] });
  if (now === "silent") {
    throw homePreferencesErrors.create("home.send_failed");
  }
  if (now === "refused" || (await saidIn(now)) !== said) {
    await workspace(env, personalWorkspaceId(personId)).dropHomeCard(
      personId,
      entry.key,
      revision
    );
    throw homePreferencesErrors.create("home.thread_moved");
  }
};
