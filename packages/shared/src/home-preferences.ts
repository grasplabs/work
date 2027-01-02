import { z } from "zod";

import { addWorkingDays, daysBetween } from "./admin/org-record.ts";
import { attachmentLimits } from "./connector-attachment-rules.ts";
import { defineErrorFamily } from "./errors.ts";
import { recipientEmailSchema } from "./held-edits.ts";
import {
  homeCardTypeSchema,
  homeDismissLabelSchema,
  homeDraftConfidenceSchema,
  homeFollowUpActionSchema,
  homeSkillLimits,
} from "./home-skills.ts";
import { connectionIdSchema } from "./ids.ts";
import type { ConnectionId } from "./ids.ts";
import { oneLineText } from "./one-line-text.ts";
import { runFileLimits } from "./run-file-limits.ts";
import { syncResponses } from "./sync-limits.ts";
import type { Card, NoteProposal, Public, Reason } from "./teammates.ts";

// What a person chose for their Home: the topics to show them and to leave
// out, and the connections Home may read for them. Their own, kept only in
// their own Workspace object (core's home/store.ts) and never read for
// anyone else. Until their first save every connection they can use is
// on; after it, only what they kept. A connection they chose and can no
// longer reach is left out whenever the choices are read: a choice never
// outlives the person's access to what it names.

/** The plain-text limit for a reply. */
const maxReplyLength = 20_000;

/** The bounds of a person's Home choices. */
export const homePreferencesLimits = {
  /** Most connections a person may choose for Home. */
  maxConnections: 100,
  /** Most topics in each list (what to show, what to leave out). */
  maxRulesPerList: 20,
  /** Longest topic, in characters. */
  maxRuleLength: 200,
} as const;

/** Why a call on a person's Home choices was refused. */
export const homePreferencesErrors = defineErrorFamily({
  "home.invalid_preferences": "Check your topics and save again.",
  "home.connection_not_accessible":
    "An app is no longer yours. Turn it off and save.",
  "home.preferences_changed": "Changed in another window. Open them again.",
  // A first save undone because whether the person was erased couldn't
  // be read after it (core's home/rpc.ts): nothing of it was kept.
  "home.preferences_not_kept": "Your choices weren't kept. Save them again.",
  // Kept choices that can't be read: refused, never read as every
  // connection (as before a first save) nor as any other choice, and
  // carrying the version kept (`details.version`), so the person's next
  // save replaces them.
  "home.preferences_unreadable":
    "Home couldn't read your saved choices. Choose again and save to replace them.",
  "home.brief_running":
    "Your brief is already being made. Wait a moment, then open Home again.",
  "home.brief_failed":
    "Home couldn't make your brief this time. Try again in a minute.",
  "home.rules_limit_reached":
    "You already have 20 topics to leave out. Remove one in Home preferences first.",
  "home.mute_not_supported": "Only mail items can leave out similar ones.",
  "home.prepare_failed":
    "The reply couldn't be prepared this time. Try again, or answer it in your mailbox.",
  "home.placeholder_left":
    "Fill in all the details in [brackets] before sending your reply.",
  "home.attachment_missing":
    "An attachment is no longer available. Remove it and attach it again.",
  "home.attachment_limit": `Attach up to ${attachmentLimits.files} files totalling ${attachmentLimits.totalBytes / 1024 / 1024} MiB or less.`,
  "home.invalid_attachment": "Check the file name and format, then try again.",
  "home.invalid_rewrite":
    "Check your reply and rewrite instructions, then try again.",
  "home.rewrite_failed":
    "Grasp couldn’t rewrite this text safely. Try a different instruction.",
  "home.invalid_reply": "Write your reply first, then send it.",
  "home.invalid_recipients":
    "Check who your reply goes to: at least one in To, each a full address, each once.",
  // Only someone on the message it answers: a person added by hand could
  // be anyone, and a draft may quote the whole conversation.
  "home.recipient_not_allowed":
    "Your reply can only go to people in this conversation. Remove anyone else, or write to them from your mailbox.",
  // Microsoft addresses a reply with files to the original sender anyway.
  "home.sender_required":
    "A reply with files also goes to whoever wrote to you. Add them to To, or remove the files.",
  // It would also go to whoever wrote the message before: the person.
  "home.files_in_mailbox":
    "Grasp can’t add files here, as you wrote the last message yourself. Remove the files, or send it from your mailbox.",
  "home.mail_gone": "This message is no longer available. Check your mailbox.",
  // What the person saw on the card is no longer so: a newer message came,
  // it was answered elsewhere, or a reply would go to other people.
  "home.thread_moved":
    "This conversation changed since the reply was written. Look again before you answer.",
  "home.slot_taken":
    "A time in your reply is no longer free in your calendar. Change it, or send it anyway.",
  "home.calendar_unread":
    "Your calendar couldn't be checked for the times in your reply. Try again, or send it anyway.",
  // They changed when they offer to meet after it was checked.
  "home.times_changed":
    "You changed the times in this reply, so they weren't checked in your calendar. Check them yourself, then send it anyway.",
  // Switched off in Home preferences, or disconnected, since it was shown.
  "home.app_off":
    "Home doesn't use this app any more. Turn it on in Home preferences, or do it in the app itself.",
  "home.sending_off": "Your company hasn't turned on sending mail from Grasp.",
  "home.send_failed": "Your reply wasn't sent. Try again in a minute.",
  // Never sent again by itself: it may have gone out.
  "home.send_unknown":
    "Your reply may have been sent. Check your sent mail, and answer from your mailbox if it isn't there.",
  // Its key is spent: a second press would give the same answer.
  "home.follow_up_failed":
    "That may not have worked. Check in the app itself, and do it there if it's missing.",
});

/**
 * A topic, in the person's own words, on one line (`oneLineText`): what
 * a briefing will be told, so nothing in it can pass for a line of its
 * own or turn the text around it.
 */
const ruleSchema = z
  .string()
  .trim()
  .min(1)
  .max(homePreferencesLimits.maxRuleLength)
  .regex(oneLineText);

/** A list of topics, each once (whatever its case). */
const rulesSchema = z
  .array(ruleSchema)
  .max(homePreferencesLimits.maxRulesPerList)
  .refine(
    (rules) =>
      new Set(rules.map((rule) => rule.toLowerCase())).size === rules.length,
    { message: "Each topic once." }
  );

/** What a person chose for their Home. */
export const homePreferencesSchema = z.strictObject({
  /**
   * The connections Home may read for them, by ID, each one they can
   * use. Once saved, only a connection named here is ever read, and empty
   * is none; before their first save, Home reads every connection they
   * can use, and shows them so (core's home/rpc.ts).
   */
  enabledConnectionIds: z
    .array(connectionIdSchema)
    .max(homePreferencesLimits.maxConnections)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "Each connection once.",
    }),
  /** What to show them ("Show me"). */
  focusRules: rulesSchema,
  /** What to leave out ("Don't show me"). */
  muteRules: rulesSchema,
});
export type HomePreferences = z.output<typeof homePreferencesSchema>;

/**
 * A person's choices as kept before they saved any (version 0). Not what
 * Home reads then: that is every connection they can use (core's
 * home/rpc.ts).
 */
export const noHomePreferences: HomePreferences = {
  enabledConnectionIds: [],
  focusRules: [],
  muteRules: [],
};

/** A version of a person's choices: 0 before their first save. */
export const homePreferencesVersionSchema = z.int().min(0);

/** A version kept with saved choices: the first save is 1. */
export const keptHomePreferencesVersionSchema = z.int().min(1);

/** A person's choices as core keeps them, and which save they are. */
export interface HomePreferencesView {
  preferences: HomePreferences;
  /** Counts their saves; a save names the one it replaces. */
  version: number;
}

// A person's Home brief: their day, made of what Grasp synced from the
// connections they chose (today's and tomorrow's meetings, read from their
// calendars as synced, and mail that waits for their answer, which a model
// picks and words), for them alone, kept only in their own Workspace object
// (core's home/brief.ts). Plain text: shown as text, never as Markdown or
// HTML, and whatever it cites is one of the items core listed for it, by
// core's own key.

/** The bounds of a brief. */
export const homeBriefLimits = {
  /**
   * Most entries: twelve for meetings, the rest for mail (core's
   * home/brief.ts).
   */
  maxEntries: 60,
  /** Longest entry, in characters: one line. */
  maxEntryLength: 160,
  /** Longest mail reply title, in characters: fits one line cleanly. */
  maxReplyTitleLength: 60,
  /** Most items one entry cites. */
  maxCitations: 8,
  /** Longest key of an entry. */
  maxKeyLength: 256,
  /** Most attendees listed on a meeting card. */
  maxAttendees: 20,
  /** Longest attendee display name, in characters. */
  maxAttendeeLength: 80,
  /** Longest meeting organizer display name, in characters. */
  maxOrganizerLength: 80,
  /** Longest meeting location / room text, in characters. */
  maxLocationLength: 160,
  /** Longest cleaned meeting description kept on a brief entry, in characters. */
  maxDescriptionLength: 600,
  /** Longest safe meeting, calendar or mail link kept on a brief entry, in characters. */
  maxUrlLength: 512,
  /** Longest sender display name or address on a mail card, in characters. */
  maxSenderLength: 120,
  /** Longest subject on a mail card, in characters. */
  maxSubjectLength: 160,
  /** Longest plain-text summary of what a mail asks, in characters. */
  maxSummaryLength: 240,
  /** A preview of the latest mail, in the sender's own words. */
  maxSnippetLength: 1200,
  /** Most other threads one card answers too. */
  maxRelated: 8,
  /** Most people of a thread kept with its card. */
  maxPeople: 6,
  /** Most earlier messages of a card's thread its reply is written from. */
  maxEarlier: 6,
  /** Longest title of what a reply was written with, in characters. */
  maxSourceTitle: 160,
  /** Most of the person's own mails a reply learns its style from. */
  maxWritten: 3,
  /** Longest reply, in characters. */
  maxReplyLength,
  maxRewriteInstruction: 500,
  /** Most cards prepared at once. */
  maxPrepared: 3,
} as const;

/**
 * The shape of a brief kept now. One of another shape is none, and the
 * person makes it again.
 */
export const homeBriefFormat = 14;

/** An invitation answer on a meeting card (null on an attendee when unreported). */
export const briefResponseSchema = z.enum(syncResponses);
export type BriefResponse = z.output<typeof briefResponseSchema>;

/** One attendee on a meeting card: cleaned display name and invitation answer (null when unknown). */
export const briefAttendeeSchema = z.strictObject({
  name: z.string().min(1).max(homeBriefLimits.maxAttendeeLength),
  response: briefResponseSchema.nullable(),
  /** Their address, when the invitation gives one: what ties mail to them. */
  address: z.string().min(3).max(254).nullish(),
  /** Only a search hint for company facts, never a claim about employment. */
  externalDomain: z.hostname().max(253).optional(),
});
export type BriefAttendee = z.output<typeof briefAttendeeSchema>;

/** An item an entry cites: one core listed for the brief. */
const citedSchema = z.strictObject({
  /** The Brain's key for it. */
  key: z.string().min(1),
  /** The connection its sync came from. */
  connectionId: connectionIdSchema,
});

/** A mail a card names without showing it, as it was when the brief was made. */
const namedMailSchema = citedSchema.extend({ version: z.int().min(1) });
export type NamedMail = z.output<typeof namedMailSchema>;

/** What a brief read from one connection the person chose. */
const briefSourceSchema = z.strictObject({
  connectionId: connectionIdSchema,
  /**
   * When its newest items couldn't be fetched before the brief was made
   * (ISO 8601), or null when they were, or weren't asked for.
   */
  unreadAt: z.iso.datetime().nullable(),
});

/** Shared fields of one line of a brief. */
const briefEntryBase = {
  /**
   * What it is about, the same in every brief: a meeting's connection and
   * event, a mail's connection and thread. What the person did with an
   * entry is kept by it.
   */
  key: z.string().min(1).max(homeBriefLimits.maxKeyLength),
  /** Who or what, in one plain line. */
  text: z.string().min(1).max(homeBriefLimits.maxEntryLength),
  /**
   * When, ISO 8601 with its offset: a meeting's start, the latest mail of
   * a thread; null if none.
   */
  at: z.iso.datetime({ offset: true }).nullable(),
  cites: z.array(citedSchema).max(homeBriefLimits.maxCitations),
};

/** Validated HTTPS URL bounded to `maxUrlLength`, or null. */
const httpsUrlSchema = z
  .url({ protocol: /^https$/u })
  .max(homeBriefLimits.maxUrlLength)
  .nullable();

/** Another thread a card's one answer settles too. */
const relatedThreadSchema = z.strictObject({
  key: z.string().min(1).max(homeBriefLimits.maxKeyLength),
  /** Which state of that thread was weighed (core's home/brief.ts). */
  fingerprint: z.string().min(1).max(128),
  /** Its latest message, as it was weighed. */
  cite: citedSchema,
  version: z.int().min(1),
  bodyLength: z.int().nonnegative(),
  sentAt: z.iso.datetime({ offset: true }),
  /** Who sent that message, by address. */
  address: z.string().min(3).max(254).nullable(),
  from: z.string().min(1).max(homeBriefLimits.maxSenderLength).nullable(),
  subject: z.string().min(1).max(homeBriefLimits.maxSubjectLength).nullable(),
  mailUrl: httpsUrlSchema,
});
export type RelatedThread = z.output<typeof relatedThreadSchema>;

/** One mail entry on a brief: a thread that needs the person. */
export const replyBriefEntrySchema = z.strictObject({
  ...briefEntryBase,
  kind: z.literal("reply"),
  expiresAt: z.iso.datetime({ offset: true }).nullish(),
  /**
   * Only on a card about a mail the person sent themself, which nobody
   * wrote after: when it matters from. `people` and `from` are whom that
   * mail went to.
   */
  followUpOn: z.iso.datetime({ offset: true }).optional(),
  /** Null uses Home's localized Dismiss button. */
  dismissLabel: homeDismissLabelSchema.nullable(),
  /** What it needs of them. */
  card: homeCardTypeSchema,
  /** 1, an imminent blocker, to 5, an optional opportunity. */
  priority: z.int().min(1).max(5),
  /** The skills that help prepare it, by name. */
  consultSkills: z.array(z.string().max(64)).max(homeSkillLimits.consultSkills),
  /** Names the skills it is prepared by, as they were when the brief was made. */
  skills: z.string().max(128),
  /** Whether preparing it needs their free time. */
  needsCalendar: z.boolean(),
  /** Whether preparing it needs what the company knows. */
  needsBrain: z.boolean(),
  /** Whether a polite no is a real option. */
  declineSuitable: z.boolean(),
  /** The thread's ID at the provider, which a reply goes in. */
  thread: z.string().max(1024),
  /** When its own latest message came: `at` may be a related thread's. */
  latestAt: z.iso.datetime({ offset: true }),
  /** The version of the latest message (`cites[0]`) that was weighed. */
  version: z.int().min(1),
  /** The body boundary can change independently of the text version. */
  bodyLength: z.int().nonnegative(),
  /** The addresses on the latest message that aren't the person's own. */
  people: z.array(z.string().min(3).max(254)).max(homeBriefLimits.maxPeople),
  /** The messages of its thread before that one, the latest first. */
  earlier: z.array(namedMailSchema).max(homeBriefLimits.maxEarlier),
  /** Mails the person sent to whoever wrote it, or to others like them. */
  written: z.array(namedMailSchema).max(homeBriefLimits.maxWritten),
  related: z.array(relatedThreadSchema).max(homeBriefLimits.maxRelated),
  /** Short one-line title naming what to do or reply to. */
  text: z.string().min(1).max(homeBriefLimits.maxReplyTitleLength),
  /** Cleaned display name of who sent the latest message (on a follow-up, of whom it went to), or their email address, or null. */
  from: z.string().min(1).max(homeBriefLimits.maxSenderLength).nullable(),
  /** Who sent that message, by address; none where it can't be read, or is the person's own. */
  address: z.string().min(3).max(254).nullish(),
  /** Cleaned thread subject, or null. */
  subject: z.string().min(1).max(homeBriefLimits.maxSubjectLength).nullable(),
  /** One or two plain sentences summarizing what the latest message asks, or null. */
  summary: z.string().min(1).max(homeBriefLimits.maxSummaryLength).nullable(),
  /** The latest sender's own words, when there is message text to show. */
  snippet: z.string().min(1).max(homeBriefLimits.maxSnippetLength).nullable(),
  /** Validated HTTPS link to open the email in Gmail or Outlook, or null. */
  mailUrl: httpsUrlSchema,
  /** How many messages of the thread were read. */
  messages: z.int().min(1),
});
export type ReplyBriefEntry = z.output<typeof replyBriefEntrySchema>;

/**
 * The working days after which a mail nobody answered has waited too long: as
 * many as core gives those the person wrote to (home/follow-ups.ts).
 */
const replyAnsweredWithin = 3;

/**
 * For how many days a mail waits for the person's answer, once that is
 * `replyAnsweredWithin` working days or more; none for what they may leave
 * (priority 5), nor for a mail of their own that waits for someone else's.
 * `came` and `today` are ISO days (`YYYY-MM-DD`).
 */
export const replyWaitedDays = (
  entry: Pick<ReplyBriefEntry, "priority" | "followUpOn">,
  came: string,
  today: string
): number | undefined => {
  if (entry.followUpOn !== undefined || entry.priority === 5) {
    return undefined;
  }
  return today >= addWorkingDays(came, replyAnsweredWithin)
    ? daysBetween(came, today)
    : undefined;
};

/** How pressing a mail is, 1 the most, and at least 2 once it has waited too long. */
export const replyPressing = (
  priority: ReplyBriefEntry["priority"],
  waited: number | undefined
): number => (waited === undefined ? priority : Math.min(priority, 2));

/** One line of a brief: a meeting today or tomorrow, or a mail thread that waits for a reply. */
const briefEntrySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...briefEntryBase,
    kind: z.literal("meeting"),
    /** When the meeting ends (ISO 8601 with offset), or null when unknown. */
    end: z.iso.datetime({ offset: true }).nullable(),
    /** Cleaned display name of the organizer, plain text, or null. */
    organizer: z
      .string()
      .min(1)
      .max(homeBriefLimits.maxOrganizerLength)
      .nullable(),
    /** Their address: Outlook doesn't list them among the attendees. */
    organizerAddress: z.string().min(3).max(254).nullish(),
    /** Cleaned attendee display names and their invitation answers. */
    attendees: z.array(briefAttendeeSchema).max(homeBriefLimits.maxAttendees),
    /** The person's own standing on this meeting, or null when unreported. */
    myResponse: briefResponseSchema.nullable(),
    /** Whether the person has yet to answer the meeting's invitation. */
    pending: z.boolean(),
    /** Physical room or place (plain text, not a raw URL), or null. */
    location: z
      .string()
      .min(1)
      .max(homeBriefLimits.maxLocationLength)
      .nullable(),
    /** Validated HTTPS video call link on a known conferencing host, or null. */
    joinUrl: httpsUrlSchema,
    /** Validated HTTPS link to open the event in Google Calendar or Outlook, or null. */
    eventUrl: httpsUrlSchema,
    /** Cleaned plain-text description (HTML and conferencing clutter stripped), or null. */
    description: z
      .string()
      .min(1)
      .max(homeBriefLimits.maxDescriptionLength)
      .nullable(),
  }),
  replyBriefEntrySchema,
]);
export type HomeBriefEntry = z.output<typeof briefEntrySchema>;

/** A person's Home brief. */
export const homeBriefSchema = z.strictObject({
  format: z.literal(homeBriefFormat),
  /** Most important first. */
  entries: z.array(briefEntrySchema).max(homeBriefLimits.maxEntries),
  /** Each chosen connection it read, in the order they were chosen. */
  sources: z.array(briefSourceSchema),
});
export type HomeBrief = z.output<typeof homeBriefSchema>;

/** A connection a person may choose for Home to read. */
export interface ChoosableConnection {
  id: ConnectionId;
  /** What it reaches, as people know it (Gmail, Outlook). */
  name: string;
  /** The account at the provider, such as an email address. */
  account: string | null;
}

/** Who a reply goes to, each by address. */
export const homeRecipientsSchema = z.strictObject({
  to: z.array(z.string()).min(1).max(100),
  cc: z.array(z.string()).max(100),
  bcc: z.array(z.string()).max(100),
});
export type HomeRecipients = z.output<typeof homeRecipientsSchema>;

/** Most people a reply goes to in one field, as the mail tools take. */
export const maxReplyRecipients = 100;

const replyAddresses = z.array(recipientEmailSchema).max(maxReplyRecipients);

/**
 * Who a reply goes to as the person left it: each a full address, once
 * over all three fields, whatever its case. Whether each may be written to
 * is core's to say (home/send.ts).
 */
export const replyRecipientsSchema = z
  .strictObject({
    to: replyAddresses.min(1),
    cc: replyAddresses,
    bcc: replyAddresses,
  })
  .refine(
    ({ to, cc, bcc }) => {
      const all = [...to, ...cc, ...bcc].map((each) => each.toLowerCase());
      return new Set(all).size === all.length;
    },
    { message: "Each address once." }
  );

/** A follow-up a card offers: exactly what it would do, for the person to press or not. */
const homeOfferedActionSchema = homeFollowUpActionSchema.extend({
  /** What the tool is given, as JSON. */
  input: z.string().max(homeBriefLimits.maxReplyLength),
  connectionId: connectionIdSchema,
  /** What the app it goes to is called: the connection's own name, never a model's word. */
  app: z.string().min(1),
  done: z.boolean(),
});
export type HomeOfferedAction = z.output<typeof homeOfferedActionSchema>;

/** A Soul that writes replies on Home, with its face. */
export type HomeSoul = Pick<Public, "teammateId" | "name" | "hue" | "shape">;

/** The Soul that wrote a reply, and what its desk warns of beside one: words to look at first, and why. */
export type HomeWriter = HomeSoul &
  Pick<Card, "notes"> & { reasons: Extract<Reason, "conflict" | "lookup">[] };

/**
 * What was prepared for a card (core's home/drafts.ts): what the person may
 * send with one press, and to whom. A model's words, so nothing of it is
 * sent or done before they press.
 */
export const homePreparedSchema = z.strictObject({
  /**
   * Names this very draft and its recipients: a press says which it saw,
   * and one for another is refused.
   */
  revision: z.string().min(1).max(128),
  confidence: homeDraftConfidenceSchema,
  /** Why it matters, for the person's eyes only. */
  whyContext: z.string().max(homeSkillLimits.whyContext).nullable(),
  recommendation: z.string().max(homeSkillLimits.summary).nullable(),
  reply: z.string().max(homeBriefLimits.maxReplyLength).nullable(),
  decline: z.string().max(homeBriefLimits.maxReplyLength).nullable(),
  options: z
    .array(
      z.strictObject({
        label: z.string().min(1).max(homeSkillLimits.optionLabel),
        body: z.string().min(1).max(homeBriefLimits.maxReplyLength),
      })
    )
    .max(homeSkillLimits.optionsMax),
  /** The one detail missing, or the question to answer first. */
  ask: z.string().max(homeSkillLimits.summary).nullable(),
  /** The times a draft offers, checked again before it is sent. */
  slots: z.array(z.strictObject({ start: z.string(), end: z.string() })).max(3),
  followUps: z
    .array(homeOfferedActionSchema)
    .max(homeSkillLimits.followUpActions),
  /** Null when the thread couldn't be read: then it can't be sent here. */
  recipients: homeRecipientsSchema.nullable(),
  /**
   * The address the mail it answers came from, as the mailbox has it, or
   * on a follow-up went to: the one address the card's name
   * (`ReplyBriefEntry.from`) stands for.
   * A reply may go to another (Reply-To, or an introduction).
   */
  sender: z.string().min(3).max(254).nullable(),
  /** What the company knows that it was written with, by title, or a fact's own words. */
  sources: z.array(z.string().min(1).max(homeBriefLimits.maxSourceTitle)),
  /** The person's own Soul that wrote it; none for Home's own. */
  writer: z.custom<HomeWriter>().optional(),
});
export type HomePrepared = z.output<typeof homePreparedSchema>;

/** Only a reply or a decision offers mail to send. */
export const hasDraft = (prepared: HomePrepared): boolean =>
  prepared.reply !== null || prepared.options.length > 0;

/** A clarification calls for an answer in chat. An action can stand on its own. */
export const needsAnswer = (prepared: HomePrepared): boolean =>
  (prepared.confidence === "low" || prepared.confidence === "conflict") &&
  !hasDraft(prepared);

/**
 * Format of a brief item's keyed ID: `brief:` followed by 64 lowercase hex
 * digits, derived inside the person's own Workspace object via HMAC-SHA256
 * keyed by a per-person secret (`home/store.ts`), so D1 `home_item_state`
 * stores only the keyed digest.
 */
export const briefItemIdPattern = /^brief:[0-9a-f]{64}$/u;
const briefItemId = z.string().regex(briefItemIdPattern);

/**
 * Prepares cards of the person's own brief, each in a model call of its own.
 * `ahead`: not asked for by the person, only so a card is ready when they
 * come to it; it stops once Home spent its share of the day.
 */
export const prepareCardsSchema = z.strictObject({
  itemIds: z.array(briefItemId).min(1).max(homeBriefLimits.maxPrepared),
  ahead: z.boolean(),
});

/** Where preparing one card stands. */
export type PreparedCard =
  | { status: "ready"; prepared: HomePrepared }
  /** Another run prepares it now: asking again tells when it is ready. */
  | { status: "preparing" }
  /** This run made nothing for it: the person can still ask for it. */
  | { status: "retryable" }
  /** Its mailbox can't be read now, so no other mail of it can either. */
  | { status: "unavailable" }
  /** None is prepared ahead any more today: the person can still ask for it. */
  | { status: "paused" };

/** Where each card asked for stands, by its item ID. */
export interface PreparedCards {
  cards: Record<string, PreparedCard>;
}

const replyDraft = {
  itemId: briefItemId,
  revision: z.string().min(1).max(128),
};

export const rewriteDraftSchema = z
  .strictObject({
    ...replyDraft,
    body: z.string().min(1).max(maxReplyLength),
    selection: z
      .strictObject({ start: z.int().nonnegative(), end: z.int().positive() })
      .nullable(),
    instruction: z.discriminatedUnion("tone", [
      z.strictObject({
        tone: z.enum(["shorter", "warmer", "direct", "formal"]),
      }),
      z.strictObject({
        tone: z.literal("other"),
        /** Also preview this instruction as a lasting rule for the Soul that wrote the card. */
        suggestRule: z.literal(true).optional(),
        text: z
          .string()
          .trim()
          .min(1)
          .max(homeBriefLimits.maxRewriteInstruction),
      }),
    ]),
  })
  .refine(({ body, selection }) => {
    const { start, end } = selection ?? { start: 0, end: body.length };
    return (
      start < end &&
      end <= body.length &&
      body.slice(start, end).trim() !== "" &&
      body.slice(start, end).isWellFormed()
    );
  });

export const rewriteResultSchema = z.strictObject({
  replacement: z
    .string()
    .max(maxReplyLength)
    .refine(
      (text) =>
        text.isWellFormed() && !/(?![\n\t])[\p{Cc}\p{Bidi_Control}]/u.test(text)
    )
    .trim()
    .min(1),
});

export const uploadAttachmentSchema = z.strictObject({
  ...replyDraft,
  name: z.string().min(1).max(runFileLimits.nameLength),
  type: z.string().max(255),
  bytes: z.instanceof(Uint8Array),
});

export const removeAttachmentSchema = z.strictObject({
  ...replyDraft,
  attachmentId: z.uuid(),
});

/** Sends the person's reply to a card's thread, from their own mailbox. */
export const sendReplySchema = z.strictObject({
  ...replyDraft,
  attachmentIds: z
    .array(z.uuid())
    .max(attachmentLimits.files)
    .refine((ids) => new Set(ids).size === ids.length)
    .optional(),
  body: z.string().trim().min(1).max(homeBriefLimits.maxReplyLength),
  /** Who it goes to instead of those the draft was prepared for. */
  recipients: replyRecipientsSchema.optional(),
  /** Omit to include the primary mailbox signature when available. */
  includeSignature: z.boolean().optional(),
  /** Whether the body turns the ask down, so no time in the draft counts. */
  declines: z.boolean(),
  /** They saw a time is taken, or that the calendar couldn't be read. */
  anyway: z.boolean(),
});

/** Reads the mail a card answers, in the state the person sees it. */
export const originalEmailSchema = z.strictObject({
  itemId: briefItemId,
  state: z.string().min(1).max(128),
});

/** The mail a card answers: its sender's own words, as plain text. */
export interface OriginalEmail {
  text: string;
  /** Whether it goes on past what Home reads of one mail. */
  truncated: boolean;
}

/** Reads the signature the mailbox of a card adds to a reply. */
export const homeSignatureSchema = z.strictObject({ itemId: briefItemId });

/** Carries out one follow-up of a card, which the person pressed. */
export const followUpSchema = z.strictObject({
  itemId: briefItemId,
  revision: z.string().min(1).max(128),
  index: z
    .int()
    .min(0)
    .max(homeSkillLimits.followUpActions - 1),
});

/** Adds a visible "Don't show me" rule built on core from a verified brief card and dismisses that card. */
export const muteSimilarSchema = z.strictObject({
  /** The brief item's opaque ID (`brief:<64 hex>`), verified against the person's own brief. */
  itemId: briefItemId,
});

/** Takes one rule off the "Don't show me" list again, as `muteSimilar` said it. */
export const removeMuteRuleSchema = z.strictObject({
  rule: homePreferencesSchema.shape.muteRules.element,
});

/** What `muteSimilar` returns: the server-built rule, whether newly added, and dismissed state. */
export interface HomeMutedSimilar {
  /** The visible rule built on core from the verified brief entry and added to `muteRules`. */
  rule: string;
  /** False when a matching rule (case-insensitive) was already in `muteRules`. */
  added: boolean;
  /** The dismissed state recorded for the card. */
  updatedAt: string;
}

/** The signed-in person's Home. */
export interface HomeApi {
  rewriteDraft: (input: z.input<typeof rewriteDraftSchema>) => Promise<
    z.output<typeof rewriteResultSchema> & {
      /** Only the owner's own words. Nothing is kept until the owner confirms via teammates.tell. */
      proposal?: NoteProposal;
    }
  >;
  uploadAttachment: (
    input: z.input<typeof uploadAttachmentSchema>
  ) => Promise<{ attachmentId: string; name: string }>;
  removeAttachment: (
    input: z.input<typeof removeAttachmentSchema>
  ) => Promise<void>;
  /**
   * Their choices, without a connection they can no longer use: before
   * their first save (version 0), every connection they can use. Refused
   * (`home.preferences_unreadable`, with the version kept) when kept
   * choices can't be read: never read as other than what was saved.
   */
  preferences: () => Promise<HomePreferencesView>;
  /** The connections they may choose for Home to read now. */
  choosable: () => Promise<ChoosableConnection[]>;
  /**
   * Replaces their choices, if `version` is still the one kept
   * (`home.preferences_changed` if not: another window saved since).
   * Refused for a connection they can't use
   * (`home.connection_not_accessible`).
   */
  setPreferences: (
    preferences: z.input<typeof homePreferencesSchema>,
    version: number
  ) => Promise<HomePreferencesView>;
  /** Whether a brief is being made now. */
  brief: () => Promise<{ making: boolean }>;
  /**
   * Makes a new brief from what Grasp synced from the connections Home
   * reads for them (`preferences`) and they can still use, and keeps it
   * in place of the last. Refused while one is being made
   * (`home.brief_running`); one that fails keeps the last
   * (`home.brief_failed`, or the model's own refusal), and one made for
   * choices saved again meanwhile is not kept
   * (`home.preferences_changed`).
   */
  makeBrief: () => Promise<void>;
  /**
   * Builds a sanitized visible rule on core from the verified mail brief entry
   * `itemId`, adds it to the person's "Don't show me" list (`muteRules`), and
   * marks that card done. Refused if `itemId` is not in the person's own brief
   * (`waiting.invalid_item`), if the entry is not a mail reply
   * (`home.mute_not_supported`), if `muteRules` already holds 20 rules
   * (`home.rules_limit_reached`), or if saved preferences can't be read
   * (`home.preferences_unreadable`).
   */
  muteSimilar: (
    input: z.input<typeof muteSimilarSchema>
  ) => Promise<HomeMutedSimilar>;
  /**
   * Takes one rule off the "Don't show me" list, whatever else was saved
   * since it was added. A rule that is no longer there is no failure.
   */
  removeMuteRule: (
    input: z.input<typeof removeMuteRuleSchema>
  ) => Promise<void>;
  /**
   * Prepares mail cards of their brief: the reply, the options of a
   * decision, why it matters and who it would go to. One already prepared
   * is given as it is, with no model asked.
   */
  prepareCards: (
    input: z.input<typeof prepareCardsSchema>
  ) => Promise<PreparedCards>;
  /**
   * The mail a card answers, read when the person opens it: refused once
   * the card is of another state (`home.thread_moved`), Home no longer uses
   * its mailbox (`home.app_off`) or the mail can't be read as the card
   * weighed it (`home.mail_gone`).
   */
  originalEmail: (
    input: z.input<typeof originalEmailSchema>
  ) => Promise<OriginalEmail>;
  /** The signature a card's mailbox adds to a reply, or null for none: read to copy it. */
  signature: (
    input: z.input<typeof homeSignatureSchema>
  ) => Promise<string | null>;
  /**
   * Sends their reply in the card's own thread, from their own mailbox, to
   * the people the card showed, or those of the conversation they chose
   * instead (`recipients`; `home.invalid_recipients`,
   * `home.recipient_not_allowed`), and marks the card done. Refused with
   * nothing sent while a gap in brackets is left (`home.placeholder_left`),
   * once the thread or its people changed (`home.thread_moved`), once Home
   * no longer uses its mailbox (`home.app_off`), and, unless `anyway`, for a
   * time no longer free (`home.slot_taken`), one that can't be checked
   * (`home.calendar_unread`) or one the person wrote over the draft's
   * (`home.times_changed`).
   */
  sendReply: (
    input: z.input<typeof sendReplySchema>
  ) => Promise<{ updatedAt: string }>;
  /** Carries out a follow-up they pressed, once. */
  followUp: (input: z.input<typeof followUpSchema>) => Promise<void>;
}
