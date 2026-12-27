import { homePreferencesErrors } from "@grasp-os/shared/home-preferences";
import { errorFields, log } from "@grasp-os/shared/log";
import { teammateErrors } from "@grasp-os/shared/teammates";

import { stateOf, verifyCompanyEvidenceOfEach } from "./company-evidence.ts";
import type { Check, Pin } from "./company-evidence.ts";
import { emailHashOf } from "./erased-people.ts";
import type {
  HomeCard,
  KeptPrepared,
  Looked,
  Noted,
} from "./home-brief-cache.ts";
import { teammateObject, workspace } from "./platform/durable-objects.ts";
import { personalWorkspaceId } from "./platform/personal-workspace.ts";
import { requireTeammate, mayAllRead } from "./teammate-access.ts";

// What a draft of a person's Home rests on of the company's knowledge
// (home-drafts.ts), checked again whenever it is kept, shown or used, as a
// teammate's draft is: a fact withdrawn, erased or changed since takes the
// draft that was written from it along. So does what an app said for it:
// once the person may not read that any more, once the Soul that asked isn't
// theirs or was told to forget the customer, or, asked again right before it
// is sent, once it says something else. And so does what that Soul keeps about
// the customer itself, once that is forgotten or erased.

/** For a model call to ask before each request: throws once something `pins` names no longer stands. */
export const requirePins =
  (env: Env, personId: string, pins: readonly Pin[]) =>
  async (): Promise<void> => {
    const [state] = await verifyCompanyEvidenceOfEach(env, personId, [pins]);
    if (state !== "current") {
      throw new Error("What the company knows changed under a draft");
    }
  };

/** Whether the Soul that had an app say `looked` is still `personId`'s, paused or changed since or not, and wasn't told to forget whom it asked about. */
const isStillTold = async (
  env: Env,
  personId: string,
  { actor, address }: Looked
): Promise<boolean> => {
  const parties = {
    author: null,
    participant: null,
    contact_hash: await emailHashOf(env, address),
  };
  try {
    const { teammateId } = actor;
    await requireTeammate(env, personId, { teammateId }, "owner", "any", {
      parties,
    });
    return true;
  } catch (error) {
    if (teammateErrors.codeOf(error) === undefined) {
      throw error;
    }
    return false;
  }
};

/** Where what an app said for a draft stands, as `verifyCompanyEvidenceOfEach` says it of what the company knows. */
const lookedState = async (
  env: Env,
  personId: string,
  looked: Looked
): Promise<Check> =>
  (await isStillTold(env, personId, looked))
    ? await mayAllRead(env, [personId], looked.lookup.workflow)
    : "changed";

/** Where what a Soul was told of who gets a draft stands: all of it has to be kept still, for `personId` to see. */
const notedState = async (
  env: Env,
  personId: string,
  { teammateId, address, ids }: Noted
): Promise<Check> => {
  try {
    const kept = await teammateObject(env, teammateId).facts(personId, {
      teammateId,
      about: address,
    });
    return ids.every((id) => kept.some((fact) => fact.id === id))
      ? "current"
      : "changed";
  } catch (error) {
    if (teammateErrors.codeOf(error) !== undefined) {
      return "changed";
    }
    log.warn("home.noted_unchecked", errorFields(error));
    return "unavailable";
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
      const { looked, noted } = card.prepared ?? {};
      const state = stateOf([
        states[at] ?? "unavailable",
        ...(looked ? [await lookedState(env, personId, looked)] : []),
        ...(noted ? [await notedState(env, personId, noted)] : []),
      ]);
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
  const now = (await isStillTold(env, personId, looked))
    ? await lookUp(env, { ...asked, reviewers: [personId] })
    : "refused";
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
