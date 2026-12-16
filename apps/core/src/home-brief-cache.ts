import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  homeBriefLimits,
  replyBriefEntrySchema,
} from "@grasp-os/shared/home-preferences";
import type {
  HomePrepared,
  ReplyBriefEntry,
} from "@grasp-os/shared/home-preferences";
import { z } from "zod";

/** How far back a Home brief reads mail: the last two weeks. */
export const homeBriefMailWindowMs = 14 * 24 * 60 * 60 * 1000;

/** Minimum interval between background auto-refreshes of one person's Home brief. */
export const homeBriefAutoMinIntervalMs = 5 * 60 * 1000;

/**
 * One cached per-thread mail triage decision persisted in `Workspace`'s
 * `home_brief_threads` table (`verdict: "reply"` with its rendered entry, or
 * `"ignore"` with `entry: null`), keyed by thread key and validated by its
 * fingerprint `(latestAt, latestCiteKey, latestVersion, contextHash)`.
 */
export const homeBriefThreadDecisionSchema = z.discriminatedUnion("verdict", [
  z.strictObject({
    threadKey: z.string().min(1).max(homeBriefLimits.maxKeyLength),
    fingerprint: z.string().min(1).max(128),
    verdict: z.literal("reply"),
    entry: replyBriefEntrySchema,
  }),
  z.strictObject({
    threadKey: z.string().min(1).max(homeBriefLimits.maxKeyLength),
    fingerprint: z.string().min(1).max(128),
    verdict: z.literal("ignore"),
    entry: z.null(),
  }),
]);

export type HomeBriefThreadDecision = z.output<
  typeof homeBriefThreadDecisionSchema
>;

/** How long a run's claim to prepare cards holds: longer than one takes (home-drafts.ts). */
export const homeCardClaimMs = 3 * 60 * 1000;

/** Version of the prompt and shape of what is prepared: bump to prepare every card again. */
const preparedVersion = 2;

/**
 * Which state of a card something was prepared for: the messages it
 * answers, what it needs and the skills that prepare it. The one answer to
 * "is this draft still the card's?", for core and the page alike
 * (`BriefItem.state`).
 */
export const homeCardStateOf = async ({
  card,
  cites,
  latestAt,
  version,
  consultSkills,
  skills,
  needsCalendar,
  declineSuitable,
  related,
}: ReplyBriefEntry): Promise<string> =>
  await sha256Hex(
    JSON.stringify([
      preparedVersion,
      card,
      cites[0]?.key,
      latestAt,
      version,
      consultSkills,
      skills,
      needsCalendar,
      declineSuitable,
      related.map(({ key, cite, version: weighed }) => [
        key,
        cite.key,
        weighed,
      ]),
    ])
  );

/** A mail card of a person's brief, with what is prepared for its state now. */
export interface HomeCard {
  itemId: string;
  entry: ReplyBriefEntry;
  state: string;
  prepared: HomePrepared | null;
  /** Whether a run prepares it now. */
  claimed: boolean;
  attempt: number;
}

/** A follow-up of a card that was carried out. */
export interface HomeFollowUpDone {
  key: string;
  state: string;
  revision: string;
  index: number;
}

/** Result of attempting to atomically claim a debounced background Home brief refresh. */
export type AutoBriefClaim =
  | { status: "claimed" }
  | { status: "ineligible" }
  | { status: "busy"; retryAt: number }
  | { status: "cooldown"; retryAt: number };
