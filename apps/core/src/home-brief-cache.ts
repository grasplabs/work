import {
  homeBriefLimits,
  replyBriefEntrySchema,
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
 * fingerprint `(latestAt, messages, latestCiteKey, latestVersion, rulesHash)`.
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

/** Result of attempting to atomically claim a debounced background Home brief refresh. */
export type AutoBriefClaim =
  | { status: "claimed" }
  | { status: "ineligible" }
  | { status: "busy"; retryAt: number }
  | { status: "cooldown"; retryAt: number };
