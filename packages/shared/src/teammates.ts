import { z } from "zod";

import {
  chatFileMaxBytes,
  chatFilesPerQuestionMax,
  stripIgnorables,
} from "./chat.ts";
import { soulSchemaUrl } from "./definition-formats.ts";
import { defineErrorFamily } from "./errors.ts";
import {
  blueprintIdSchema,
  connectionIdSchema,
  identifierSchema,
} from "./ids.ts";
import type { BlueprintId } from "./ids.ts";
import type { SubscriptionApi } from "./pages.ts";
import type { Routine, RoutinesApi } from "./routines.ts";

export const teammateErrors = defineErrorFamily({
  "teammate.credential_found":
    "This looks like it contains a password or key. Remove it before sharing.",
  "teammate.mailbox_unavailable":
    "You can’t send from this mailbox now. Choose another, or copy the reply.",
  "teammate.send_refused":
    "This reply wasn’t sent. Check your mailbox and send it again.",
  "teammate.send_unknown":
    "It isn’t clear whether this reply was sent. Check your sent mail first.",
  "teammate.copied_by_other":
    "This reply was copied again. Check which copy to send before continuing.",
  "teammate.not_copied": "Copy this version before marking it done.",
  "teammate.member_contact":
    "This address belongs to a Grasp user. Only outside contacts can be erased here.",
  "teammate.no_owner": "This Soul has no owner. Choose one first.",
  "teammate.file_limit":
    "These files are too long together. Use fewer or shorter ones.",
  "teammate.excluded":
    "This customer’s data was removed here. Ask another Soul.",
  "teammate.invalid": "Something in this isn’t right. Check it and try again.",
  "teammate.not_found": "This isn’t here any more. Go back to Souls.",
  "teammate.forbidden": "You can’t do that with this Soul.",
  "teammate.conflict": "This changed in the meantime. Load the page again.",
  // Who can wake it is in the details (core's teammate-access.ts `refusePaused`).
  "teammate.paused": "This Soul is paused. Its owner can wake it up.",
  "teammate.outside_off":
    "This Soul may not write to people outside the company.",
  "teammate.routine_limit":
    "You’ve reached the most routines you can have on. Switch one off first.",
  "teammate.routine_changed":
    "This routine changed in the meantime. Decline this, and ask again.",
  "teammate.changed":
    "Something changed since this was written. Redraft it first.",
  "teammate.unavailable": "This didn’t work just now. Try again.",
});
/** Safe on stored text too, without making older desks pass input validation again. */
export const cleanTeammateText = (value: string) =>
  stripIgnorables(value, "emoji").replaceAll("\r\n", "\n").trim();

export const teammateText = (max: number, body = false) =>
  z
    .string()
    .refine(
      (value) =>
        value.isWellFormed() &&
        !/[\p{Zl}\p{Zp}]/u.test(value) &&
        (body || !/[\p{Cc}]/u.test(value))
    )
    .transform(cleanTeammateText)
    .refine(
      (value) =>
        value.length > 0 &&
        Array.from(value, (point) => point).length <= max &&
        !/\p{Cc}/u.test(value.replaceAll("\t", "").replaceAll("\n", ""))
    );
const id = (prefix: string) =>
  identifierSchema.refine(
    (value) =>
      value.startsWith(prefix) &&
      value === value.toLowerCase() &&
      z.uuidv4().safeParse(value.slice(prefix.length)).success
  );
export const teammateIdSchema = id("tm_").brand<"TeammateId">();
const draftId = id("tmdraft_");
const name = teammateText(60);
const role = teammateText(120);
const subject = teammateText(255);
const playbook = teammateText(20_000, true);
// An ordinary long mail, whole.
const task = teammateText(16_000, true);
const email = z.email().max(254).toLowerCase();
const hue = z.enum([
  "espresso",
  "coral",
  "tangerine",
  "amber",
  "leaf",
  "mint",
  "cobalt",
  "violet",
  "rose",
  "slate",
]);
const shape = z.enum([
  "orb",
  "oval",
  "squircle",
  "pill",
  "triangle",
  "hex",
  "cloud",
  "drop",
  "mountain",
  "egg",
  "square",
]);
/**
 * Which figure of its shape a Soul is drawn as: null for the one drawn by
 * hand, a number for the one made from it. What a number makes never
 * changes, or a Soul would wake up with another face.
 */
const variant = z.uint32().nullable().default(null);
const starter = z.enum(["answers", "quotes", "demos"]);
const outsideMail = z.enum(["review", "off"]);
/**
 * What a workflow asks of a teammate (`grasp.teammate`, core's
 * workflows/teammate-calls.ts): whom to write to, about what, and what to
 * say. Its files and its calendar stay a person's to give.
 */
export const teammateDraftRequestSchema = z.strictObject({
  to: email,
  subject,
  task,
});
/** What it answers: the draft it began, and the address of its page. */
export const teammateDraftAnswerSchema = z.strictObject({
  id: draftId,
  url: z.url(),
});
export const soulDefinitionSchema = z.strictObject({
  $schema: z.literal(soulSchemaUrl),
  name,
  role,
  hue,
  shape,
  variant,
  starter,
  description: teammateText(120),
  playbook,
});
export type SoulDefinition = z.infer<typeof soulDefinitionSchema>;
const profile = soulDefinitionSchema
  .pick({ name: true, role: true, hue: true, shape: true, variant: true })
  .extend({ outsideMail });
// Keep the field order used by the create request digest.
const setup = profile.extend(
  soulDefinitionSchema.pick({ starter: true, playbook: true }).shape
);
/**
 * A Soul the agent of a chat proposes (core's agent-propose-soul.ts): all
 * of a new one but its look, which the page gives it and the yes brings
 * (`soulYesSchema`), and what it may send outside the company, which is
 * never the agent's to say: a person checks it all, as of any new one.
 */
export const soulProposalSchema = setup.omit({
  hue: true,
  shape: true,
  variant: true,
  outsideMail: true,
});
export type SoulProposal = z.infer<typeof soulProposalSchema>;
/** That yes (`ChatsApi.makeSoul`): the message whose card shows it, and its look. */
export const soulYesSchema = setup
  .pick({ hue: true, shape: true, variant: true })
  .extend({ messageId: z.int().positive() });
export type SoulYes = z.infer<typeof soulYesSchema>;
const generation = z.int().positive();
const sample = z.strictObject({ to: email, subject, message: task });
/** What a new teammate can be tried on, held to what a request is. */
export const sampleSchema = sample;
/** One mail of the person's own, as `TeammatesApi.trial` names it. */
const trialMail = z.strictObject({
  id: z.string().min(1).max(1000),
  version: generation,
});
/**
 * How far back the mails go that a new teammate is tried on (`trial`), in
 * days. Whoever writes how one works learns from older ones only: tried on
 * a mail whose answer it learned from, it would look better than it is.
 */
export const trialDays = 7;
/** Most of them. */
export const trialMailsMax = 4;
const key = z.strictObject({ teammateId: teammateIdSchema, generation });
const page = z.strictObject({
  cursor: z.string().max(4096).optional(),
  limit: z.int().min(1).max(100).optional(),
});
const decision = key.extend({ draftId, revision: generation });
const copy = decision.extend({ seenCopy: z.iso.datetime().nullable() });
const file = z.strictObject({
  name: teammateText(255).pipe(
    z.string().regex(/\.(?:pdf|docx|txt|md|csv)$/iu)
  ),
  bytes: z.instanceof(Uint8Array),
});
export const referenceBytes = chatFileMaxBytes;
const files = z
  .array(file)
  .max(chatFilesPerQuestionMax)
  .refine(
    (items) =>
      items.reduce((sum, item) => sum + item.bytes.byteLength, 0) <=
      referenceBytes
  );
const person = identifierSchema;
const blueprint = z.strictObject({ blueprint: blueprintIdSchema });
export const teammateInputs = {
  markBlueprint: key.extend(
    soulDefinitionSchema.pick({ description: true, playbook: true }).shape
  ),
  unmarkBlueprint: blueprint,
  createFromBlueprint: blueprint.extend({ key: z.uuidv4() }),
  list: page.extend({
    view: z.enum(["directory", "mine"]),
    query: z.string().max(255).optional(),
    ownerId: person.optional(),
  }),
  people: page.extend({ query: z.string().max(255).optional() }),
  get: key.pick({ teammateId: true }),
  about: key,
  create: setup.extend({
    key: z.uuidv4(),
    ownerId: person.optional(),
    backupId: person.optional(),
  }),
  rehearse: z.union([
    z.strictObject({ setup, sample }),
    z.strictObject({ setup, mail: trialMail }),
    key.extend({ bookVersion: generation, sample }),
  ]),
  trial: z.strictObject({ setup }),
  update: z.union([
    key.extend({ profile }),
    key.extend({ backupId: person.nullable() }),
    key.extend({ ownerId: person }),
    key.extend({ state: z.enum(["active", "paused"]) }),
  ]),
  erase: key,
  calendarOptions: key.extend(page.shape),
  calendar: z.union([
    key.extend({ share: connectionIdSchema }),
    key.extend({ include: connectionIdSchema }),
    key.extend({ remove: connectionIdSchema }),
    key.extend({ revoke: connectionIdSchema }),
  ]),
  eraseContact: key.extend({ address: email }),
  playbook: key.extend(page.shape),
  savePlaybook: key.extend({ version: generation, body: playbook }),
  // The line as its owner was shown it, so that a yes is to that one.
  learn: key.extend({
    draftId,
    rule: teammateText(200),
    replaces: playbook.nullable(),
    keep: z.boolean(),
  }),
  assign: key.extend({
    to: email,
    subject,
    task,
    files,
    suggestTimes: z.boolean(),
    key: z.uuidv4(),
  }),
  requests: page,
  threads: key.extend({
    ...page.shape,
    state: z.enum(["open", "closed"]).optional(),
  }),
  draft: key.extend({ draftId }),
  mailboxes: key,
  approveSend: copy.extend({
    connectionId: connectionIdSchema,
    from: z.email().max(254),
    to: email,
    subject,
    text: playbook,
  }),
  undoSend: decision,
  resolveSend: decision.extend({ outcome: z.enum(["sent", "not_sent"]) }),
  dismissDraft: decision,
  redraft: decision.extend({
    instruction: teammateText(1000, true).optional(),
    files: files.optional(),
    // Zero-based among this revision's references, before appending files.
    removeFiles: z
      .array(z.int().nonnegative())
      .max(chatFilesPerQuestionMax)
      .refine((indexes) => new Set(indexes).size === indexes.length)
      .optional(),
  }),
  finishDraft: copy,
  undoDraft: decision,
  // The whole text on the clipboard: `copyDraft`'s body with the prices or
  // times under it, so longer than one may be.
  confirmCopy: copy.extend({ text: teammateText(40_000, true) }),
  copyDraft: copy.extend({ body: playbook }),
};
export type Input<K extends keyof typeof teammateInputs> = z.output<
  (typeof teammateInputs)[K]
>;
export type Setup = z.infer<typeof setup>;
export type Starter = Setup["starter"];
export type Shape = Setup["shape"];
export type Hue = Setup["hue"];
export type Sample = z.infer<typeof sample>;
/** A mail the person answered themselves, that a new teammate can be tried on. */
export interface TrialMail {
  /** Names it to `rehearse`. */
  mail: z.infer<typeof trialMail>;
  /** When it came in. */
  at: string;
  /** Who wrote it, by name where their mail gives one. */
  from: string;
  subject: string;
  message: string;
  /** What the person wrote back. */
  yours: string;
}
export type Key = z.infer<typeof key>;
export type Decision = z.infer<typeof decision>;
export type Public = Omit<Setup, "playbook" | "outsideMail"> &
  Pick<Key, "teammateId"> & {
    ownerId: string | null;
    ownerName: string | null;
    offersTimes: boolean;
    state: "active" | "paused";
    /**
     * The edition its owner shares now, which others get their own copy of,
     * by what it says it does. None of what goes into a copy.
     */
    shared: { id: BlueprintId; description: string } | null;
  };
/** The Soul a yes made of a proposal, as it looks now it is made. */
export type SoulMade = Pick<Public, "teammateId" | "hue" | "shape" | "variant">;
export type Profile = Public &
  Key & {
    rights: (keyof typeof teammateInputs)[];
    calendar: "none" | "active" | null;
    management: {
      /** The edition a manager can withdraw, including one in an outdated format. */
      blueprintId: BlueprintId | null;
      backupName: string | null;
      backupId: string | null;
      outsideMail: Setup["outsideMail"];
    } | null;
  };
/** A line a teammate would add to its playbook, from how its replies were corrected. */
export type Lesson = Pick<Input<"learn">, "rule" | "replaces">;
export interface Slot {
  start: string;
  end: string;
  zone: string;
}
export type Preview = {
  name: string | null;
  index: number;
  excerpt: string;
  cited: boolean;
} & (
  | { kind: "passage" | "memory" | "reference" | "skill" }
  /** What the teammate told the same person before, and when it went out. */
  | { kind: "reply"; at: string }
);
/**
 * Why a reviewer has to look at a draft.
 * changed: what it was written from says something else now.
 * withdrawn: whoever asks may not read what it was written from now, so its
 * text isn't shown to them. erased: that is gone for good, or its owner is,
 * and the text went with it.
 */
export type Reason =
  | "changed"
  | "withdrawn"
  | "erased"
  | "availability"
  | "conflict"
  | "missing"
  | "outside"
  | "internal";
export type RehearsalResult =
  | {
      outcome: "written";
      sample: Sample;
      body: string;
      sources: Preview[];
      slots: Slot[];
      reasons: Reason[];
    }
  | { outcome: "unavailable"; code: string };
interface Person {
  userId: string;
  name: string;
}
export type Request = Pick<
  Public,
  "teammateId" | "name" | "hue" | "shape" | "variant" | "starter"
> & {
  id: string;
  to: string;
  subject: string;
  at: string;
  state: "writing" | "checking" | "done" | "dismissed" | "failed";
  checker: Person | null;
};
export interface Mailbox {
  connectionId: z.infer<typeof connectionIdSchema>;
  provider: "google" | "microsoft";
  from: string;
}
export type Delivery = { edited?: true } & (
  | { state: "queued"; sendAt: string }
  | { state: "sending" | "unknown" | "sent" }
  | {
      state: "refused";
      code: NonNullable<ReturnType<typeof teammateErrors.codeOf>>;
    }
);
/** Something in a draft its reviewer has to look at before it is used. */
export interface Note {
  /**
   * nowhere: it stands in nothing the writer was given. outsider: only
   * someone outside the company says so. done: it says that something was
   * done, and whoever wrote it only writes.
   */
  why: "nowhere" | "outsider" | "done";
  /** The words of the draft it is about. */
  shown: string;
}
export type Card = Decision & {
  /** The whole message as its reviewer last approved or copied it, in place of `body` and `block`, which stay as they were written. */
  edit?: { subject: string; text: string };
  delivery?: Delivery;
  approvedBy?: Person | null;
  requester: Person | null;
  /**
   * On work a step of a workflow asked for, for `requester`: the workflow,
   * or null for a reader who can't open it.
   */
  workflow?: { id: string; name: string } | null;
  requestedAt: string;
  copied: { by: Person; at: string; edited: boolean } | null;
  settled: { by: Person | null; at: string } | null;
  /** What each words of the request were priced as, and the row of which file (as in removeFiles) gave the price. */
  lines: {
    asked: string;
    item: string;
    quantity: number;
    file: number;
    row: string;
  }[];
  /** What a reviewer has to settle before a quote has a total, with the rows it is about. */
  questions: {
    asked: string;
    /**
     * unread: words or a number of the request not surely understood.
     * missing: no row fits them. several: more than one does. unit: the row
     * is for a pack, a size or a number that wasn't asked for. price: its
     * price isn't clear. repeated: asked for twice. currency: not the
     * currency of the other lines.
     */
    why:
      | "unread"
      | "missing"
      | "several"
      | "unit"
      | "price"
      | "repeated"
      | "currency";
    rows: { file: number; text: string }[];
  }[];
  /** Numbers of the request that were taken for no order, such as a date. */
  uncounted: string[];
  unmatched: string[];
  /** Zero-based reference positions that supplied verified prices, as in removeFiles. */
  priceFiles: number[];
  unreadableFiles: string[];
  threadId: string;
  state: "writing" | "review" | "done" | "dismissed";
  to: string | null;
  /** Whether that is outside the company. */
  outside: boolean;
  subject: string;
  task: string;
  body: string | null;
  block: string;
  missing: string | null;
  noReplyReason: string | null;
  notes: Note[];
  reasons: Reason[];
  failure: "writing" | "prices" | null;
  /**
   * Why it couldn't be written, or, while it is being written, what it waits
   * for: a code of `modelErrors` or `teammateErrors`.
   */
  failureCode: string | null;
  sources: Preview[];
  slots: Slot[];
  /** Last day checked for suggestions, inclusive, in the company time zone. */
  timesUntil: string | null;
  actions: (
    | "approveSend"
    | "undoSend"
    | "resolveSend"
    | "redraft"
    | "dismissDraft"
    | "copyDraft"
    | "finishDraft"
    | "undoDraft"
  )[];
  updatedAt: string;
};
export interface List<T> {
  items: T[];
  next: string | null;
}
/** What became of a draft somebody settled (core's teammate-tally.ts). */
export type Became =
  /** Sent or copied as it was written. */
  | "asWritten"
  /** Sent or copied once a person had changed it. */
  | "changed"
  /** Dismissed. */
  | "unused"
  /** Dismissed, and it had said that nobody waits for an answer. */
  | "noAnswer"
  /** Dismissed with nothing written, as it couldn't be. */
  | "unwritten"
  /** Nobody can say any more: what tells it was erased since. */
  | "unknown";
/** What became of the drafts settled in the last `days`, each counted once. */
export type Tally = Record<Became, number> & { days: number };
/**
 * What a Soul knows, does and uses, for whoever checks its work: its owner
 * or its backup. What it did is counted from the drafts of the last `days`
 * each time, and only from those the reader may be shown.
 */
export interface About {
  days: number;
  knows: {
    /** How it works, as it stands, for who may read it: its owner alone. */
    playbook: { version: number; body: string; createdAt: string } | null;
    /** The company's skills its drafts were written with that everybody may still read, the most used first. */
    skills: { name: string; description: string; drafts: number }[];
  };
  does: {
    /** The reader's own routines with it. */
    routines: Routine[];
    /** The workflows that asked it for a draft that the reader may open, the busiest first. */
    workflows: { id: string; name: string; drafts: number }[];
  };
  uses: {
    /** Whose calendars it looks in for free times; a backup sees their own alone. */
    calendars: string[];
  };
  /** Some workflows are left out: whether the reader may see them couldn't be checked just now. */
  unread?: true;
}
export interface Receipt {
  id: string;
}
export interface TeammateBlueprintsApi {
  /** Replaces any previous edition. The owner reviews and supplies the public text. */
  mark: (input: Input<"markBlueprint">) => Promise<{ id: BlueprintId }>;
  unmark: (input: Input<"unmarkBlueprint">) => Promise<void>;
  create: (input: Input<"createFromBlueprint">) => Promise<Profile>;
}
export interface TeammatesApi {
  readonly blueprints: TeammateBlueprintsApi;
  readonly routines: RoutinesApi;
  calendarOptions: (input: Input<"calendarOptions">) => Promise<
    List<{
      connectionId: string;
      label: string;
      status: "available" | "requested" | "active";
    }>
  >;
  calendar: (input: Input<"calendar">) => Promise<Profile>;
  capabilities: () => Promise<{ canCreate: boolean }>;
  list: (input: Input<"list">) => Promise<List<Public>>;
  people: (input: Input<"people">) => Promise<
    List<{
      userId: string;
      name: string;
      teamNames: string[];
      email: string | null;
    }>
  >;
  get: (input: Input<"get">) => Promise<Profile>;
  about: (input: Input<"about">) => Promise<About>;
  /**
   * Follows the Soul: `onTold` is called, with nothing, each time work of its
   * that the person may see changed, once that can be read, and perhaps as it
   * follows. Who checks its replies hears of all, who asked it for something
   * only of that. Until the hold is released or they may see none any more.
   */
  follow: (input: Input<"get">, onTold: () => void) => Promise<SubscriptionApi>;
  create: (input: Input<"create">) => Promise<Profile>;
  /**
   * What `setup` would write, with nothing made, sent or kept: to a message
   * typed for it (`sample`), or to one of the person's own mails (`mail`,
   * from `trial`), from only what Grasp knew when that came in.
   */
  rehearse: (input: Input<"rehearse">) => Promise<RehearsalResult>;
  /**
   * The mails to try a new teammate on before there is one: the latest its
   * person answered themselves, of the last {@link trialDays} days, that ask
   * for what it would write, each with their answer. From their own
   * mailboxes that are on for Home; none where nothing fits. Each is then
   * asked of `rehearse`, by itself.
   */
  trial: (input: Input<"trial">) => Promise<TrialMail[]>;
  update: (input: Input<"update">) => Promise<Profile>;
  erase: (input: Key) => Promise<Receipt>;
  eraseContact: (input: Input<"eraseContact">) => Promise<Receipt>;
  playbook: (
    input: Input<"playbook">
  ) => Promise<List<{ version: number; body: string; createdAt: string }>>;
  savePlaybook: (input: Input<"savePlaybook">) => Promise<{ version: number }>;
  /** The owner's answer to a line the teammate asks about, or taking back the one they kept. */
  learn: (input: Input<"learn">) => Promise<void>;
  assign: (
    input: Input<"assign">
  ) => Promise<Receipt & { draftId: string | null; existing: boolean }>;
  requests: (input: Input<"requests">) => Promise<List<Request>>;
  threads: (input: Input<"threads">) => Promise<
    List<{
      delivery?: Delivery;
      approvedBy?: Person | null;
      state: Card["state"];
      failure: Card["failure"];
      requester: Card["requester"];
      copied: Card["copied"];
      threadId: string;
      subject: string;
      contact: string | null;
      draftId: string;
      updatedAt: string;
    }> & {
      /** Some are left out: whether the person may see them couldn't be checked just now. */
      unread?: true;
      /** What the teammate asks its owner: whether to always do so. */
      lesson?: Lesson & { draftId: string };
      /** It looks right now whether there is something to ask. */
      learning?: true;
    }
  >;
  draft: (input: Input<"draft">) => Promise<Card>;
  mailboxes: (input: Key) => Promise<Mailbox[]>;
  approveSend: (input: Input<"approveSend">) => Promise<Card>;
  undoSend: (input: Decision) => Promise<Card>;
  resolveSend: (input: Input<"resolveSend">) => Promise<Card>;
  dismissDraft: (input: Decision) => Promise<Card>;
  finishDraft: (input: Input<"finishDraft">) => Promise<Card>;
  undoDraft: (input: Decision) => Promise<Card>;
  redraft: (input: Input<"redraft">) => Promise<Card>;
  confirmCopy: (input: Input<"confirmCopy">) => Promise<Card>;
  /** Confirm the clipboard write with the receipt returned here, even for your own copies. */
  copyDraft: (
    input: Input<"copyDraft">
  ) => Promise<{ text: string; seenCopy: string | null }>;
}
