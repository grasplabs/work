import { z } from "zod";

import type { HeldBinding } from "./capability.ts";
import { chatPlatformSchema } from "./chat-platforms.ts";
import { connectCallSchema } from "./connect.ts";
import type { ConnectResult } from "./connect.ts";
import { connectionPersonSchema } from "./connection-person.ts";
import { attachmentBytesSchema } from "./connector-attachments.ts";
import type { AttachmentEntry } from "./connector-attachments.ts";
import { inputPathSchema, heldEditsSchema } from "./held-edits.ts";
import {
  sha256Schema,
  workspaceIdSchema,
  chatIdSchema,
  identifierSchema,
} from "./ids.ts";
import type { CodeSubject, HeldContext } from "./permissions.ts";

// Side effects held for their person (threat model R7). Connect holds a
// side effect from chat, from a person using an App, or from a turn nobody
// was there for, until the person it acts for confirms
// it on a view of the exact input it will run with; confirming runs that
// input, once; declining drops it. Core names the person from their
// session, as for connecting accounts, and signs the confirmed call's
// capability after checking the permission and the context again.

/**
 * A held action as its tool describes it (a native connector's `describe`),
 * for the person to read before they decide: what it does, and the parts
 * of its input that matter. Nothing here is summarised or reworded: each
 * value is the input's own.
 */
export interface ActionDescription {
  /** What the action does, such as "Send an email". */
  title: string;
  /**
   * The input's properties the tool shows, those the input holds, each
   * (`input`, once) under its label: a string as it is, a list of strings
   * as it is, any other value as its JSON text.
   */
  fields: { input: string; label: string; value: string | string[] }[];
  /**
   * Whether `fields` show every property the input holds. When not, say
   * so: the exact input (`PendingAction.input`) holds more.
   */
  complete: boolean;
  /**
   * What the call makes, as its tool declares (`ActionShows`): its card
   * shows it as that. A card reads it with `actionShowsSchema`: connect of
   * another release may say it otherwise.
   */
  shows?: ActionShows;
}

/**
 * Where a value sits in a tool's input, as its tool declares it: the
 * property names from the input's top, `Top` being its own, each list on
 * the way read item by item. `["subject"]` is the input's `subject`;
 * `["message", "toRecipients", "emailAddress", "address"]` the address of
 * each of its message's recipients.
 */
export type InputPath<Top extends string = string> = readonly [
  Top,
  ...string[],
];

/**
 * What a held call makes, when its tool says a person knows it by its
 * look, and where its input holds each of its values (`InputPath`): an
 * email it sends, an event it puts in a calendar, a task it adds. Its card
 * shows it as that thing, read from those values alone, whatever the
 * vendor names them. What each value means (which is the subject, who is
 * copied) is trusted to the declaration; the card guarantees only that
 * every text of a property it shows is on it. Only the values a kind
 * has several of (`to`, `cc`, `bcc`, `attendees`) are read through lists.
 */
export type ActionShows<Path extends readonly string[] = readonly string[]> =
  | {
      kind: "email";
      /** Its addresses, each a text: a list of them, or one in each item of lists. */
      to: Path;
      cc?: Path;
      bcc?: Path;
      subject: Path;
      body: Path;
    }
  | {
      kind: "event";
      title: Path;
      /**
       * When it starts and ends: a wall-clock time (`2026-12-04T14:30`,
       * seconds and their fraction allowed) in the zone its `…TimeZone`
       * names, a time with its offset (RFC 3339), or, all day, a day
       * (`2026-12-04`). Both ends are times or both days, in one zone
       * with one offset. An end day is the input's own, which some
       * vendors count as the first day after the event.
       */
      start: Path;
      end: Path;
      /**
       * Where a vendor that keeps an all-day event's day apart from a time
       * holds it, a day only: each end of a call holds its time or its
       * day, never both.
       */
      startDay?: Path;
      endDay?: Path;
      /** The time zone the input names for `start` (an IANA name), shown apart from any offset its time carries. */
      startTimeZone?: Path;
      endTimeZone?: Path;
      /** The addresses it invites, as an email's `to`. */
      attendees?: Path;
      location?: Path;
      notes?: Path;
    }
  | {
      kind: "task";
      title: Path;
      /** The day it is due (`2026-12-07`), or a time on that day as `start` takes one. */
      due?: Path;
      notes?: Path;
    };

/** An `ActionShows`, as a manifest holds it and a card reads it. */
export const actionShowsSchema: z.ZodType<ActionShows> = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({
      kind: z.literal("email"),
      to: inputPathSchema,
      cc: inputPathSchema.optional(),
      bcc: inputPathSchema.optional(),
      subject: inputPathSchema,
      body: inputPathSchema,
    }),
    z.strictObject({
      kind: z.literal("event"),
      title: inputPathSchema,
      start: inputPathSchema,
      end: inputPathSchema,
      startDay: inputPathSchema.optional(),
      endDay: inputPathSchema.optional(),
      startTimeZone: inputPathSchema.optional(),
      endTimeZone: inputPathSchema.optional(),
      attendees: inputPathSchema.optional(),
      location: inputPathSchema.optional(),
      notes: inputPathSchema.optional(),
    }),
    z.strictObject({
      kind: z.literal("task"),
      title: inputPathSchema,
      due: inputPathSchema.optional(),
      notes: inputPathSchema.optional(),
    }),
  ]
);

/**
 * Where a held action was held: in Grasp (a chat in Grasp, an App, a
 * run), or in a chat app's conversation, which Grasp never shows as a
 * chat and whose held actions are decided on their card there.
 */
export const heldInSchema = z.enum(["grasp", "chat_app"]);

export type HeldIn = z.infer<typeof heldInSchema>;

/**
 * Why an unknown outcome's input isn't shown (`UnknownOutcome.withheld`):
 * `revoked` once the run that made the call
 * may no longer read what it read; `unchecked` while that can't be checked
 * (Grasp can't reach what it needs right now), until a later read shows
 * it.
 */
export type InputWithheld = "revoked" | "unchecked";

/** A text that starts with a URL scheme. */
const schemed = /^[A-Za-z][A-Za-z0-9+.-]*:/u;

/**
 * The host a web address names, as a URL parser reads the whole of it; one
 * without a scheme as if it had `https://`. Empty when none reads.
 */
export const hostOf = (address: string): string =>
  URL.parse(schemed.test(address) ? address : `https://${address}`)?.host ?? "";

/**
 * The hosts a held visit's addresses (`PendingAction.visits`) name, each
 * once: an address no host reads from as it is.
 */
export const visitedHosts = (visits: readonly string[]): string[] => [
  ...new Set(
    visits.map((address) => {
      const host = hostOf(address);
      return host === "" ? address : host;
    })
  ),
];

/** A held action, as the person it waits for sees it. */
export interface PendingAction {
  id: string;
  /** The App or agent that asked for it. */
  subject: CodeSubject;
  /** For an App's code: the version that asked. */
  appVersion: number | null;
  /** Asked for with the person there, or by a workflow run. */
  mode: "interactive" | "workflow";
  /** The chat or App it came from (`heldContextSchema`). */
  context: HeldContext;
  /**
   * Only as core lists it, what to warn the person of before they confirm
   * it: `privateRead`, it comes from a chat that read what only its person
   * may read by now (core's chat/private-reads.ts), so what it sends out may
   * carry that; `unknown`, where it comes from couldn't be checked (a
   * context that can't be read, an App's action naming no version).
   */
  warning?: "privateRead" | "unknown";
  /**
   * The permission that allowed it; null for a read that needs no grant
   * (core's permissions/ungranted-reads.ts), held because it would visit a web
   * address or is paid.
   */
  permissionId: string | null;
  /**
   * The web addresses a read held for its person would visit, none of them
   * typed by the person (`ConnectCall.typedAddresses`): it is shown as a visit
   * to their hosts. Absent for any other held call.
   */
  visits?: string[];
  /**
   * Running it spends the company's money at the vendor, as its connector
   * declares (`ConnectionToolChoice.paid`): its card says so.
   */
  paid?: true;
  connectionId: string;
  /**
   * The connection as people know it, by what it reaches and its account,
   * such as "Microsoft 365 (anna@acme.test)".
   * `null` when connect no longer has the connection.
   */
  connectionName: string | null;
  resource: string | null;
  action: string;
  /**
   * The call as its tool describes it. Absent for a tool that describes
   * none (every connector's tool): show the action's name and `input`.
   */
  description?: ActionDescription;
  /** The key its answer is kept under: a repeat of the call gets it. */
  idempotencyKey: string;
  /**
   * The exact input it runs with once confirmed, as JSON text: there for
   * the person to see, whatever `description` shows.
   */
  input: string;
  /**
   * SHA-256 of its resource and input: confirming names it, so only what
   * the person was shown runs.
   */
  inputHash: string;
  /**
   * The files it attaches, each by name, type, size and digest (GRA-887):
   * only a native action that takes files has any. Confirming it needs
   * their bytes again, read from the run by these digests.
   */
  attachments?: AttachmentEntry[];
  /** ISO 8601. */
  requestedAt: string;
  /**
   * When it ends unconfirmed (ISO 8601): one asked for in a chat on a chat
   * platform, such as Teams, ends at midnight of the company's day it was
   * asked on, and is declined as expired after. Absent for one that waits
   * until it is decided.
   */
  endsAt?: string;
  /**
   * The App's approved resource binding it came through, as it served then
   * (`HeldBinding`); null for any other call; `unreadable` when what connect
   * stored no longer reads as one, which core never confirms.
   */
  binding: HeldBinding | "unreadable" | null;
}

/** Runs a held action its person confirmed, with core's capability for it. */
export const confirmActionSchema = z.strictObject({
  capability: z.unknown(),
  person: connectionPersonSchema,
  id: z.uuid(),
  inputHash: sha256Schema,
  /**
   * The fields the person changed on its card in their own chat, put in the
   * input `inputHash` names as it is taken: what runs is what they saw.
   */
  edits: heldEditsSchema.optional(),
  /**
   * The chat platform the person decided on (a press on a Teams card), as
   * core verified it: its events name it. None in Grasp's own app.
   */
  via: chatPlatformSchema.optional(),
  /**
   * The bytes of the files the held input attaches, read again from the
   * run by their digests (GRA-887); connect accepts only bytes that match
   * the digests the person was shown.
   */
  attachments: attachmentBytesSchema.optional(),
});

export type ConfirmAction = z.input<typeof confirmActionSchema>;

/** Drops a held action its person declined. */
export const declineActionSchema = z.strictObject({
  person: connectionPersonSchema,
  id: z.uuid(),
  /** As `ConfirmAction.via`. */
  via: chatPlatformSchema.optional(),
});

export type DeclineAction = z.input<typeof declineActionSchema>;

/** Every held action of one chat, for the person it waits for. */
export const declineChatActionsSchema = z.strictObject({
  person: connectionPersonSchema,
  /** The Workspace object that holds the chat, as its context names it. */
  workspaceId: workspaceIdSchema,
  chatId: chatIdSchema,
});

export type DeclineChatActions = z.input<typeof declineChatActionsSchema>;

/** One held action, for the person it waits for. */
export const heldRequestSchema = z.strictObject({
  person: connectionPersonSchema,
  id: z.uuid(),
});

export type HeldRequest = z.input<typeof heldRequestSchema>;

/** Why core refused something, for the audit log: an error code, never free text. */
const refusalReasonSchema = z
  .string()
  .regex(/^[a-z][a-z_]*(?:\.[a-z][a-z_]*)+$/u)
  .max(64);

/**
 * One held action core declines for the person it waits for, as nothing
 * of core's waits on it any more: by their ID alone, as one who left is
 * no member to name. `refused`: why core won't carry it out, and in which
 * chat app, when that is why.
 */
export const unwaitedRequestSchema = z.strictObject({
  userId: identifierSchema,
  id: z.uuid(),
  refused: z
    .strictObject({ reason: refusalReasonSchema, via: chatPlatformSchema })
    .optional(),
});

export type UnwaitedRequest = z.input<typeof unwaitedRequestSchema>;

/**
 * Which call a held action of a chat was, for the chat's agent, which has
 * only the ID the call was answered with: core names the agent, its person
 * and the chat from the chat's own scope.
 */
export const heldCallRequestSchema = z.strictObject({
  agentId: identifierSchema,
  onBehalfOf: identifierSchema,
  /** The Workspace object that holds the chat, as its context names it. */
  workspaceId: workspaceIdSchema,
  chatId: chatIdSchema,
  id: z.uuid(),
});

export type HeldCallRequest = z.input<typeof heldCallRequestSchema>;

/**
 * The call a held action was, as far as authorising it again takes: the
 * connection, the one resource its capability named (`null` for the whole
 * connection), the action, and the key connect made for it; and how it
 * stands (`HeldOutcome`'s state), which needs no capability, as it says
 * nothing the call read. Never its input. Its card is drawn from it once
 * it no longer waits, so it says what was decided however it is read
 * again: the connection's name (`PendingAction.connectionName`), its
 * tool's own title (`ActionDescription.title`, the same for every call
 * of it) and what its calls make, and, for one that ended so, why it failed (an error's code).
 */
export interface HeldCall {
  connectionId: string;
  /** The connection's name for people; null once connect no longer has it. */
  connectionName: string | null;
  resource: string | null;
  action: string;
  /** Its tool's own title, where its tool describes itself. */
  title?: string;
  /** What its tool's calls make, where the tool says so (`ActionShows`). */
  makes?: ActionShows["kind"];
  idempotencyKey: string;
  state: HeldOutcome["state"];
  /** For one that `failed`: why, as an error's code. */
  reason?: string;
  /**
   * For one that waits, when its day ends, in ms since the epoch: a chat
   * app's (`CapabilityClaims.heldUntil`), which can't be confirmed after.
   * None for one that waits until it is decided.
   */
  endsAt?: number;
}

/**
 * Reads how a held call ended: the call as `HeldCall` names it, with the
 * capability core made for exactly that call, as for carrying it out.
 */
export const heldOutcomeRequestSchema = connectCallSchema
  .omit({ input: true, stamp: true, attachments: true })
  .required({ idempotencyKey: true });

export type HeldOutcomeRequest = z.input<typeof heldOutcomeRequestSchema>;

/**
 * What became of a held action, from connect's one record of it, which a
 * confirmation moves from waiting to being sent in one write: it still
 * waits for its person (`waiting`); they confirmed it, and it is being
 * sent now (`sending`); they declined it (`declined`); its day ended first
 * (`expired`); it ran and answered (`done`); it was sent and nobody can
 * tell whether it took effect (`unknown`: it may have been carried out,
 * and is never sent again blindly under its key); its person said what
 * became of such a call (`resolved`: `connect.resolved_done`, it took
 * effect and is never sent again; `connect.resolved_not_done`, it didn't,
 * and may be sent once more); or it didn't end well (`failed`: `reason` is
 * the error's code, or why it was dropped unsent, and `output` what the
 * tool said, for a tool's own error). One connect has no record of at all
 * is answered `connect.pending_not_found`.
 */
export type HeldOutcome =
  | { state: "waiting" }
  | { state: "sending" }
  | { state: "declined" }
  | { state: "expired" }
  | { state: "done"; result: ConnectResult }
  | { state: "unknown"; reason: "connect.outcome_unknown" }
  | {
      state: "resolved";
      reason: "connect.resolved_done" | "connect.resolved_not_done";
    }
  | { state: "failed"; reason: string; output: string | null };

/** Workflow runs that have ended, each with its workflow: at most 50. */
export const endedRunsSchema = z.strictObject({
  runs: z
    .array(
      z.strictObject({
        workflowId: identifierSchema,
        runId: identifierSchema,
      })
    )
    .max(50),
});

export type EndedRuns = z.input<typeof endedRunsSchema>;

/** A confirmation core refused, with why, for the audit log. */
export const refuseConfirmationSchema = z.strictObject({
  person: connectionPersonSchema,
  id: z.uuid(),
  reason: refusalReasonSchema,
  /** The chat platform it was confirmed on, if not in Grasp. */
  via: chatPlatformSchema.optional(),
});

export type RefuseConfirmation = z.input<typeof refuseConfirmationSchema>;

/**
 * The held actions waiting for a signed-in person, over `/rpc`: only
 * their own.
 */
export interface PendingActionsApi {
  /**
   * Runs the held action `id`, with the input whose hash is `inputHash`,
   * once: its answer, as the call would have had it. A chat's agent is
   * told, on its next turn, that its action ran, or failed once confirmed.
   */
  confirm: (id: string, inputHash: string) => Promise<ConnectResult>;
  /**
   * Drops the held action `id`: it never runs. A chat's agent is told so
   * on its next turn.
   */
  decline: (id: string) => Promise<void>;
}

/**
 * Which held actions to drop: an App's through one resource binding, or
 * any subject's made under one connection permission.
 */
export const bindingDropRequestSchema = z.union([
  z.strictObject({ appId: identifierSchema, bindingId: identifierSchema }),
  z.strictObject({ permissionId: identifierSchema }),
]);

export type BindingDropRequest = z.input<typeof bindingDropRequestSchema>;

/** Which removed App's held actions to drop, as expired (apps/removal.ts). */
export const appDropRequestSchema = z.strictObject({
  appId: identifierSchema,
});
