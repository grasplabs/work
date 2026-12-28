import type { SkillLookup } from "@grasp-os/brain/skill-needs";
import type { AuditActor } from "@grasp-os/shared/audit";
import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  homeBriefFormat,
  homeBriefLimits,
  homePreparedSchema,
  replyBriefEntrySchema,
} from "@grasp-os/shared/home-preferences";
import type { ReplyBriefEntry } from "@grasp-os/shared/home-preferences";
import type { Key } from "@grasp-os/shared/teammates";
import { z } from "zod";

import type { Pin } from "./company-evidence.ts";

/** The messages a brief read of one thread, by its key. */
export interface HomeSourceRead {
  item: string;
  sources: string[];
  /** A newer message supplied fresh citations for an existing open card. */
  carried?: boolean;
}

/** How far back a Home brief reads mail: the last two weeks. */
export const homeBriefMailWindowMs = 14 * 24 * 60 * 60 * 1000;

/** Minimum interval between background auto-refreshes of one person's Home brief. */
export const homeBriefAutoMinIntervalMs = 5 * 60 * 1000;

// A cached card can outlive its brief and come back before its thread
// is listed again. Refuse cards from an older format at the cache read.
export const homeThreadPrefix = `${homeBriefFormat}:`;
const fingerprintSchema = z.string().startsWith(homeThreadPrefix).max(128);

/**
 * One cached per-thread mail triage decision persisted in `Workspace`'s
 * `home_brief_threads` table (`verdict: "reply"` with its rendered entry, or
 * `"ignore"` with `entry: null`), keyed by thread key and validated by its
 * fingerprint of its facts, citation, version and triage context.
 */
export const homeBriefThreadDecisionSchema = z.discriminatedUnion("verdict", [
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

/**
 * How long a run's claim to prepare cards holds: longer than one takes
 * (drafts.ts).
 */
export const homeCardClaimMs = 3 * 60 * 1000;

/** How long a card a run failed to prepare waits for the next that runs by itself. */
export const homeCardRetryMs = 2 * 60 * 60 * 1000;

/** Version of the prompt and shape of what is prepared: bump to prepare every card again. */
const preparedVersion = 5;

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
  needsBrain,
  declineSuitable,
  earlier,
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
      needsBrain,
      declineSuitable,
      // An older message that comes in late can hold the answer.
      earlier.map(({ key, version: read }) => [key, read]),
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

/** What a skill looked up in an app for a Soul's reply: as which Soul, of whom, and what it said, hashed, to compare it by. */
export interface Looked {
  actor: Extract<AuditActor, { type: "teammate" }>;
  address: string;
  lookup: SkillLookup;
  said: string;
}

/**
 * What a Soul keeps about whom its reply goes to and was told for it
 * (teammates/teammate.ts `facts`), by ID.
 */
export interface Noted {
  teammateId: Key["teammateId"];
  address: string;
  ids: string[];
}

/**
 * What is prepared for a card as core keeps it: with what of the company's
 * knowledge it rests on (company-evidence.ts), what an app said for it, and
 * what its Soul was told of who gets it, which only core reads and which go
 * when the draft does.
 */
export const keptPreparedSchema = homePreparedSchema.extend({
  pins: z.array(z.custom<Pin>()),
  looked: z.custom<Looked>().optional(),
  noted: z.custom<Noted>().optional(),
});
export type KeptPrepared = z.output<typeof keptPreparedSchema>;

/** A mail card of a person's brief, with what is prepared for its state now. */
export interface HomeCard {
  itemId: string;
  entry: ReplyBriefEntry;
  state: string;
  prepared: KeptPrepared | null;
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
