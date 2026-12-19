import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  homeBriefFormat,
  homeBriefLimits,
  replyBriefEntrySchema,
} from "@grasp-os/shared/home-preferences";
import type {
  HomePrepared,
  ReplyBriefEntry,
} from "@grasp-os/shared/home-preferences";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { z } from "zod";

/** Internal only. Counts include mail with no visible card. */
export interface HomeSourceRead {
  item: string;
  sources: string[];
  /** A newer message supplied fresh citations for an existing open card. */
  carried?: boolean;
  count: "items" | "meetingsLeft" | null;
}

/** How far back a Home brief reads mail: the last two weeks. */
export const homeBriefMailWindowMs = 14 * 24 * 60 * 60 * 1000;

/** Minimum interval between background auto-refreshes of one person's Home brief. */
export const homeBriefAutoMinIntervalMs = 5 * 60 * 1000;

// A cached card can outlive its brief and come back before its thread
// is listed again. Refuse cards from an older format at the cache read.
export const homeThreadPrefix = `${homeBriefFormat}:`;
const fingerprintSchema = z.string().startsWith(homeThreadPrefix).max(128);

/** The SQL constraint permits only a populated reply or an empty ignore.
 * A tagged payload in the populated slot fails older readers' strict reply
 * validation, so rollback treats it as a miss. Never encode it as ignore. */
const filterReceiptSchema = z.strictObject({
  id: z.uuid(),
  connectionId: connectionIdSchema,
  sourceId: z.string().min(1).max(1024),
  version: z.int().positive(),
  at: z.iso.datetime({ offset: true }),
  reason: z.literal("routine"),
  protected: z.boolean(),
  reviewAt: z.int().positive(),
  revision: z.string().max(128).nullable(),
});

export const homeBriefThreadDecisionSchema = z.discriminatedUnion("verdict", [
  z.strictObject({
    threadKey: z.string().min(1).max(homeBriefLimits.maxKeyLength),
    fingerprint: z.string().startsWith(`filtered:${homeThreadPrefix}`).max(128),
    verdict: z.literal("filtered"),
    entry: z.null(),
    filter: filterReceiptSchema,
  }),
  z.strictObject({
    threadKey: z.string().min(1).max(homeBriefLimits.maxKeyLength),
    fingerprint: fingerprintSchema,
    verdict: z.literal("reply"),
    entry: replyBriefEntrySchema,
  }),
  z.strictObject({
    threadKey: z.string().min(1).max(homeBriefLimits.maxKeyLength),
    fingerprint: z.union([
      fingerprintSchema,
      z.string().startsWith(`protected:${homeThreadPrefix}`).max(128),
    ]),
    verdict: z.literal("ignore"),
    entry: z.null(),
  }),
]);

export type HomeBriefThreadDecision = z.output<
  typeof homeBriefThreadDecisionSchema
>;

export type FilteredDecision = Extract<
  HomeBriefThreadDecision,
  { verdict: "filtered" }
>;

export const restoredPrefix = `${homeThreadPrefix}restored:`;

/** How long a run's claim to prepare cards holds: longer than one takes (home-drafts.ts). */
export const homeCardClaimMs = 3 * 60 * 1000;

/** How long a card a run failed to prepare waits for the next that runs by itself. */
export const homeCardRetryMs = 2 * 60 * 60 * 1000;

/** Version of the prompt and shape of what is prepared: bump to prepare every card again. */
const preparedVersion = 3;

/**
 * Which state of a card something was prepared for: the messages it
 * answers, what it needs and the skills that prepare it. The one answer to
 * "is this draft still the card's?", for core and the page alike
 * (`BriefItem.state`).
 */
export const homeCardStateOf = async ({
  card,
  thread,
  from,
  people,
  subject,
  snippet,
  cites,
  latestAt,
  version,
  bodyLength,
  consultSkills,
  skills,
  needsCalendar,
  declineSuitable,
  related,
}: ReplyBriefEntry): Promise<string> =>
  await sha256Hex(
    JSON.stringify([
      homeBriefFormat,
      preparedVersion,
      card,
      // A sync can revise these facts without changing the source text.
      thread,
      from,
      people,
      subject,
      snippet,
      cites[0]?.key,
      latestAt,
      version,
      bodyLength,
      consultSkills,
      skills,
      needsCalendar,
      declineSuitable,
      related.map((mail) => [
        mail.key,
        mail.cite.key,
        mail.version,
        mail.bodyLength,
        mail.sentAt,
        mail.address,
        mail.from,
        mail.subject,
      ]),
    ])
  );

/** A mail card of a person's brief, with what is prepared for its state now. */
export interface HomeCard {
  restored?: boolean;
  itemId: string;
  entry: ReplyBriefEntry;
  state: string;
  prepared: HomePrepared | null;
  /** Whether a run prepares it now. */
  claimed: boolean;
  /** When a run last failed to prepare it by itself. */
  failedAt: Date | null;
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
