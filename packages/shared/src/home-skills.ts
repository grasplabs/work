import { z } from "zod";

import { oneLineText } from "./members.ts";
import { permissionActionSchema } from "./permissions.ts";

// What Home's skills answer, checked before anything reaches a person
// (core's home-skills.ts): the triage of what changed into cards, and the
// draft of one card. Every bound here is the one the skills themselves
// state (apps/core/skills/home-*/SKILL.md), so an answer the skill allows
// is never refused and one it doesn't is never shown.

/** The bounds of what Home's skills answer, in UTF-16 units as the skills count them. */
export const homeSkillLimits = {
  title: 60,
  summary: 240,
  whyContext: 140,
  dismissLabel: 28,
  optionLabel: 24,
  followUpLabel: 28,
  followUpSummary: 140,
  prepBullet: 180,
  /** Most skills a card consults. */
  consultSkills: 3,
  /** Most opt-in follow-up actions on a draft. */
  followUpActions: 2,
  /** Options a decision offers: at least, at most. */
  optionsMin: 2,
  optionsMax: 3,
  /** Prep bullets a meeting gets: at least, at most. */
  prepBulletsMin: 1,
  prepBulletsMax: 3,
} as const;

/**
 * A bracketed gap a draft leaves for the person to fill, such as
 * "[the date]": two to 80 characters on one line, and never a Markdown
 * link's text, which a "(" follows.
 */
export const placeholderRegex = /\[[^\]\n]{2,80}\](?!\()/u;

/** The gaps `text` leaves to fill (`placeholderRegex`), in order. */
export const unresolvedPlaceholdersOf = (text: string): string[] =>
  [...text.matchAll(new RegExp(placeholderRegex.source, "gu"))].map(
    ([match]) => match
  );

/** Whether `text` leaves any gap to fill. */
export const hasUnresolvedPlaceholders = (text: string): boolean =>
  placeholderRegex.test(text);

/**
 * What a line a person reads on Home never holds, as the skills say: an
 * email address, a link (any scheme with "//", a bare `mailto:`, `tel:`,
 * `javascript:` or `data:`, or one starting "www."), an IPv4 address,
 * or a phone number in international form. A company named for its
 * domain ("Booking.com", "Monday.com") is a name, and stays.
 */
const addressLike =
  /[\w.+-]+@[\w-]+\.[\w.-]+|\b[a-z][\w+.-]*:\/\/|\b(?:mailto|tel|javascript):\S|\bdata:[\w.+-]+\/[\w.+-]+[;,]|\bwww\.|\b(?:\d{1,3}\.){3}\d{1,3}\b|\+\d[\d\s().-]{6,}\d/iu;

/** A line a person reads on Home: one line, `max` at most, with no address in it. */
const displayLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(oneLineText)
    .refine((line) => !addressLike.test(line), {
      message: "A line shown on Home holds no address or link",
    });

/** A dismiss button never carries markup, links, digits or invisible formatting.
 * Check the raw input before any trimming, including line breaks at its ends. */
export const homeDismissLabelSchema = z
  .string()
  .max(homeSkillLimits.dismissLabel)
  .refine((value) => {
    if (
      value.length > homeSkillLimits.dismissLabel ||
      /\p{Default_Ignorable_Code_Point}/u.test(value)
    ) {
      return false;
    }
    const words = value.split(" ");
    return (
      words.length >= 2 &&
      words.length <= 4 &&
      words.every((word) =>
        /^\p{L}[\p{L}\p{M}]*(?:['’-]\p{L}[\p{L}\p{M}]*)*$/u.test(word)
      )
    );
  });

/** Text a draft holds: what would be sent, so several lines. */
const draftText = z.string().trim().min(1).max(10_000);

/** An ID Home gave something it shows the model (a thread, an event, a card). */
const homeRefSchema = z.string().trim().min(1).max(200).regex(oneLineText);

/** The four kinds of card Home shows. */
export const homeCardTypeSchema = z.enum([
  "needs_reply",
  "needs_decision",
  "needs_action",
  "needs_prep",
]);
export type HomeCardType = z.infer<typeof homeCardTypeSchema>;

/** What a card came from: a mail thread or a calendar event. */
export const homeTriageSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("thread"), id: homeRefSchema }),
  z.strictObject({ kind: z.literal("event"), id: homeRefSchema }),
]);
export type HomeTriageSource = z.infer<typeof homeTriageSourceSchema>;

/** A skill's name, as the Agent Skills format has it. */
const skillNameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);

const isoDateTime = z.iso.datetime({ offset: true });

/** One card of a triage. */
export const homeTriageCardSchema = z
  .strictObject({
    type: homeCardTypeSchema,
    source: homeTriageSourceSchema,
    /** Other threads the card's one answer resolves too. */
    relatedThreads: z.array(homeRefSchema).max(20).default([]),
    /** An open card this one belongs in, rather than a card of its own. */
    mergeIntoCardId: homeRefSchema.nullable().default(null),
    /** 1, an imminent blocker, to 5, an optional opportunity. */
    priority: z.int().min(1).max(5),
    title: displayLine(homeSkillLimits.title),
    summary: displayLine(homeSkillLimits.summary),
    // A bad button label must never cost the person the card.
    dismissLabel: z
      .unknown()
      .transform(
        (value) => homeDismissLabelSchema.safeParse(value).data ?? null
      )
      .default(null),
    consultSkills: z
      .array(skillNameSchema)
      .max(homeSkillLimits.consultSkills)
      .refine((names) => new Set(names).size === names.length)
      .default([]),
    /** A high-stakes message the person sent that has gone unanswered. */
    nudge: z.boolean().default(false),
    /** Something the person committed to do, now due. */
    commitment: z.boolean().default(false),
    expiresAt: isoDateTime.nullable().default(null),
    nextEvaluationAt: isoDateTime.nullable().default(null),
    needsCalendar: z.boolean().default(false),
    needsBrain: z.boolean().default(false),
    declineSuitable: z.boolean().default(false),
  })
  .superRefine((card, context) => {
    if (card.commitment && card.nextEvaluationAt === null) {
      context.addIssue({
        code: "custom",
        path: ["nextEvaluationAt"],
        message: "A commitment says when to look at it again",
      });
    }
    if (card.relatedThreads.includes(card.source.id)) {
      context.addIssue({
        code: "custom",
        path: ["relatedThreads"],
        message: "A card's own thread isn't one of its related threads",
      });
    }
  });
export type HomeTriageCard = z.infer<typeof homeTriageCardSchema>;

/** A triage: the cards that need the person, and the open cards a change resolved. */
export const homeTriageOutputSchema = z.strictObject({
  cards: z.array(homeTriageCardSchema).max(50),
  resolvesCardIds: z.array(homeRefSchema).max(50).default([]),
});
export type HomeTriageOutput = z.infer<typeof homeTriageOutputSchema>;

/** An opt-in action a draft offers, through a spoke's tool. */
export const homeFollowUpActionSchema = z.strictObject({
  skill: skillNameSchema,
  tool: permissionActionSchema,
  label: displayLine(homeSkillLimits.followUpLabel),
  summary: displayLine(homeSkillLimits.followUpSummary),
  input: z.record(z.string(), z.unknown()),
});
export type HomeFollowUpAction = z.infer<typeof homeFollowUpActionSchema>;

const slotSchema = z
  .strictObject({ start: isoDateTime, end: isoDateTime })
  .refine(({ start, end }) => Date.parse(start) < Date.parse(end), {
    message: "A slot ends after it starts",
  });

/** How sure a draft is. */
export const homeDraftConfidenceSchema = z.enum([
  "high",
  "medium",
  "low",
  "conflict",
]);

/** A draft's fields, before its rules are checked. */
const homeDraftFieldsSchema = z.strictObject({
  cardType: homeCardTypeSchema,
  confidence: homeDraftConfidenceSchema,
  title: displayLine(homeSkillLimits.title),
  summary: displayLine(homeSkillLimits.summary),
  /** Why it matters, for the person's eyes only. */
  whyContext: displayLine(homeSkillLimits.whyContext).nullable().default(null),
  primaryDraft: z
    .strictObject({
      mode: z.enum(["reply", "reply_all"]),
      body: draftText,
      moveIntroducerToBcc: z.boolean().default(false),
    })
    .nullable()
    .default(null),
  declineDraft: draftText.nullable().default(null),
  recommendation: displayLine(homeSkillLimits.summary).nullable().default(null),
  options: z
    .array(
      z.strictObject({
        label: displayLine(homeSkillLimits.optionLabel),
        body: draftText,
      })
    )
    .max(homeSkillLimits.optionsMax)
    .default([]),
  missingDetail: displayLine(homeSkillLimits.summary).nullable().default(null),
  clarifyPrompt: displayLine(homeSkillLimits.summary).nullable().default(null),
  proposedSlots: z.array(slotSchema).max(3).default([]),
  followUpActions: z
    .array(homeFollowUpActionSchema)
    .max(homeSkillLimits.followUpActions)
    .default([]),
  prepBullets: z
    .array(displayLine(homeSkillLimits.prepBullet))
    .max(homeSkillLimits.prepBulletsMax)
    .default([]),
  rsvpRecommendation: z
    .enum(["accept", "decline", "tentative"])
    .nullable()
    .default(null),
});
type HomeDraftFields = z.output<typeof homeDraftFieldsSchema>;

/** What the rules of a draft weigh, beside its fields. */
interface DraftFacts {
  /** How many different gaps its drafts leave, all of them together. */
  gaps: number;
  /** Whether it drafts anything to send. */
  drafted: boolean;
  /** Whether it is sure enough to answer (`high` or `medium`). */
  answering: boolean;
}

/** A rule a draft breaks: the field, and why. */
type DraftIssue = readonly [path: string, message: string];

/** A rule of a draft: the issues it finds. */
type DraftRule = (draft: HomeDraftFields, facts: DraftFacts) => DraftIssue[];

/** `issue` when `broken`, else none. */
const when = (broken: boolean, issue: DraftIssue): DraftIssue[] =>
  broken ? [issue] : [];

/** The rules of a draft, as `home-draft` states them. */
const draftRules: readonly DraftRule[] = [
  // 1. How sure it is decides what it may hold.
  (draft, { gaps, drafted }) => {
    const asks = draft.missingDetail !== null || draft.clarifyPrompt !== null;
    const byConfidence: Record<HomeDraftFields["confidence"], DraftIssue[]> = {
      high: when(gaps > 0 || asks, [
        "confidence",
        "A sure draft leaves no gap and asks nothing",
      ]),
      // One detail is missing: named, and, in whatever it drafts, left as
      // one gap (two options may each leave the same one).
      medium: when((drafted && gaps !== 1) || draft.missingDetail === null, [
        "missingDetail",
        "A fairly sure draft leaves one gap and names it",
      ]),
      low: when(draft.clarifyPrompt === null || drafted, [
        "clarifyPrompt",
        "An unsure draft asks, and drafts nothing",
      ]),
      conflict: when(drafted, ["primaryDraft", "A conflict drafts nothing"]),
    };
    return byConfidence[draft.confidence];
  },
  // 2. A reply: one best reply, and a decline only beside it.
  (draft, { answering }) =>
    draft.cardType === "needs_reply"
      ? when(answering && draft.primaryDraft === null, [
          "primaryDraft",
          "A reply card has its reply",
        ])
      : when(draft.declineDraft !== null, [
          "declineDraft",
          "Only a reply card drafts a decline",
        ]),
  // 3. A decision: a recommendation and two or three distinct options.
  (draft, { answering }) => {
    if (draft.cardType !== "needs_decision") {
      return when(draft.options.length > 0, [
        "options",
        "Only a decision card offers options",
      ]);
    }
    const labels = draft.options.map(({ label }) => label.toLowerCase());
    return when(
      answering &&
        (draft.recommendation === null ||
          draft.options.length < homeSkillLimits.optionsMin ||
          new Set(labels).size !== labels.length),
      ["options", "A decision recommends one of two or three distinct options"]
    );
  },
  // 4. An action: something to send or to do.
  (draft, { answering }) =>
    when(
      draft.cardType === "needs_action" &&
        answering &&
        draft.primaryDraft === null &&
        draft.followUpActions.length === 0,
      ["followUpActions", "An action card drafts or offers an action"]
    ),
  // 5. Meeting prep: bullets and an answer to the invite, nothing to send.
  (draft, { answering }) => {
    if (draft.cardType !== "needs_prep") {
      return when(
        draft.prepBullets.length > 0 || draft.rsvpRecommendation !== null,
        ["prepBullets", "Only meeting prep has bullets and an answer"]
      );
    }
    return [
      ...when(
        answering &&
          (draft.prepBullets.length < homeSkillLimits.prepBulletsMin ||
            draft.rsvpRecommendation === null),
        ["prepBullets", "Meeting prep has bullets and an answer"]
      ),
      ...when(draft.primaryDraft !== null, [
        "primaryDraft",
        "Meeting prep drafts no message",
      ]),
    ];
  },
  // 6. Slots are proposed only beside a draft that offers them.
  (draft, { drafted }) =>
    when(draft.proposedSlots.length > 0 && !drafted, [
      "proposedSlots",
      "Slots are proposed in a draft",
    ]),
];

/** A draft of one card, as `home-draft` prepares it, held to its rules. */
export const homeDraftOutputSchema = homeDraftFieldsSchema.superRefine(
  (draft, context) => {
    const texts = [
      draft.primaryDraft?.body,
      draft.declineDraft,
      ...draft.options.map(({ body }) => body),
    ].filter((text) => text !== null && text !== undefined);
    const facts: DraftFacts = {
      gaps: new Set(texts.flatMap((text) => unresolvedPlaceholdersOf(text)))
        .size,
      drafted:
        draft.primaryDraft !== null ||
        draft.options.length > 0 ||
        draft.declineDraft !== null,
      answering: draft.confidence === "high" || draft.confidence === "medium",
    };
    for (const [path, message] of draftRules.flatMap((rule) =>
      rule(draft, facts)
    )) {
      context.addIssue({ code: "custom", path: [path], message });
    }
  }
);
export type HomeDraftOutput = z.infer<typeof homeDraftOutputSchema>;

const clockTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);

/**
 * How a person wants Home's drafts written, over a skill's own defaults:
 * their own, so read only for them.
 */
export const homeSkillOverlaySchema = z.strictObject({
  tone: z.enum(["warm", "neutral", "direct", "formal"]).optional(),
  length: z.enum(["brief", "standard", "detailed"]).optional(),
  /** Their own sign-off, such as "Best, Sam"; none to sign off with none. */
  signOff: z.string().trim().max(80).regex(oneLineText).nullable().optional(),
  /** Whether their mail client adds their signature, so a draft adds none. */
  appendClientSignature: z.boolean().optional(),
  workingHours: z
    .strictObject({
      start: clockTime,
      end: clockTime,
      /** 0 is Sunday. */
      days: z.array(z.int().min(0).max(6)).min(1).max(7),
    })
    .refine(({ start, end }) => start < end, {
      message: "Working hours end after they start",
    })
    .optional(),
  customNote: z.string().trim().max(500).optional(),
});
export type HomeSkillOverlay = z.infer<typeof homeSkillOverlaySchema>;
