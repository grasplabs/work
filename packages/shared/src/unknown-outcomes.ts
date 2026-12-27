import { z } from "zod";

import type { HeldBinding } from "./capability.ts";
import { connectionPersonSchema } from "./connection-person.ts";
import type { ActionDescription, InputWithheld } from "./held-actions.ts";
import { connectionIdSchema, identifierSchema } from "./ids.ts";
import { codeSubjectSchema, permissionActionSchema } from "./permissions.ts";
import type { WorkContext, CodeSubject } from "./permissions.ts";

// Calls of unknown outcome (spec 14.3). A side effect sent whose answer
// was lost, and that connect couldn't recover, is an open obligation of
// the person it acted for: connect lists it for them, with what was sent,
// and they say what became of it, once they have looked. "It happened"
// keeps its key spent for good, answering every repeat with
// `connect.resolved_done`; "it didn't happen" frees its key for exactly one
// more send of the same input. Core signs the resolution's capability only
// while the call's permission still holds, as for confirming a held
// action; connect records it, and never says anything was undone.

/** What the person a call acted for says became of its unknown outcome. */
export const resolutionChoiceSchema = z.enum(["happened", "not_happened"]);

export type ResolutionChoice = z.infer<typeof resolutionChoiceSchema>;

/** The call of unknown outcome: whose, where, and the key it was sent under. */
export const unknownOutcomeKeySchema = z.strictObject({
  subject: codeSubjectSchema,
  connectionId: connectionIdSchema,
  action: permissionActionSchema,
  idempotencyKey: identifierSchema,
});

export type UnknownOutcomeKey = z.infer<typeof unknownOutcomeKeySchema>;

/** One call of unknown outcome, for the person it acted for. */
export const unknownOutcomeRequestSchema = z.strictObject({
  person: connectionPersonSchema,
  key: unknownOutcomeKeySchema,
});

export type UnknownOutcomeRequest = z.input<typeof unknownOutcomeRequestSchema>;

/** Resolves a call of unknown outcome, with core's capability for it. */
export const resolveOutcomeSchema = z.strictObject({
  capability: z.unknown(),
  person: connectionPersonSchema,
  key: unknownOutcomeKeySchema,
  choice: resolutionChoiceSchema,
});

export type ResolveOutcome = z.input<typeof resolveOutcomeSchema>;

/** A resolution core refused, with why, for the audit log. */
export const refuseResolutionSchema = z.strictObject({
  person: connectionPersonSchema,
  key: unknownOutcomeKeySchema,
  choice: resolutionChoiceSchema,
  /** An error code, such as `permission.denied`: never free text. */
  reason: z
    .string()
    .regex(/^[a-z][a-z_]*(?:\.[a-z][a-z_]*)+$/u)
    .max(64),
});

export type RefuseResolution = z.input<typeof refuseResolutionSchema>;

/**
 * Where a call of unknown outcome came from, as its capability said: what
 * core checks again before it signs a resolution of it.
 */
export interface UnknownOutcomeOrigin {
  mode: "interactive" | "workflow";
  appVersion: number | null;
  /** As `PendingAction.permissionId`. */
  permissionId: string | null;
  context: WorkContext;
  /** The App's resource binding it came through, as `PendingAction.binding`. */
  binding?: HeldBinding;
}

/** A call of unknown outcome, as the person it acted for sees it. */
export interface UnknownOutcome {
  key: UnknownOutcomeKey;
  /** As `PendingAction.connectionName`. */
  connectionName: string | null;
  resource: string | null;
  /** As `PendingAction.description`, of the input it was sent with. */
  description?: ActionDescription;
  /**
   * The exact input it was sent with, as JSON text, while connect has it;
   * null while `withheld` too.
   */
  input: string | null;
  /**
   * Present when what was sent isn't shown (no `description` or `input`
   * with it): only "it happened", which sends
   * nothing, is taken.
   */
  withheld?: InputWithheld;
  /** When it was first sent, ISO 8601. */
  sentAt: string;
  /**
   * Which claim of its key this is, in milliseconds: a resolution names it,
   * so it applies to this send only, never to one sent again since.
   */
  claim: number;
  /** Null for a call whose origin connect doesn't have: it can't be resolved. */
  origin: UnknownOutcomeOrigin | null;
  /** Where the list goes on after it: the next page is `before` it. */
  cursor: UnknownOutcomeCursor;
}

/** Most calls of unknown outcome one list answers: the newest. */
export const unknownOutcomeListLimit = 200;

/**
 * Where a list of calls of unknown outcome goes on: when the call was
 * first sent, in milliseconds, and its random list ID; never its key,
 * which App code chooses, nor anything counting other calls. A list
 * `before` one answers the calls listed after it, newest first.
 */
export const unknownOutcomeCursorSchema = z
  .string()
  .regex(/^\d{1,15}\.[0-9a-f-]{0,36}$/u);

export type UnknownOutcomeCursor = z.infer<typeof unknownOutcomeCursorSchema>;

/**
 * A call of unknown outcome as an organization's admin reads it in an
 * export of the audit log (`auditExportPath`): whose it is, what and
 * where, and when.
 * Never what was sent, nor its key (App code chooses keys), its claim or
 * its origin: only that person resolves it, and only they see its input.
 */
export interface UnknownOutcomeListing {
  /**
   * Its receipt, as the audit log's events of the call and of its
   * resolution name it: a SHA-256 of its effect key, never the key.
   */
  effectKeyHash: string;
  /** The person it acted for: theirs to resolve. */
  onBehalfOf: string;
  subject: CodeSubject;
  connectionId: string;
  /** As `PendingAction.connectionName`. */
  connectionName: string | null;
  action: string;
  /** What the action does, as its tool names it, such as "Send an email". */
  title?: string;
  resource: string | null;
  /** When it was first sent, ISO 8601. */
  sentAt: string;
  /** As `UnknownOutcome.cursor`. */
  cursor: UnknownOutcomeCursor;
}

/**
 * The calls of unknown outcome of a signed-in person, over `/rpc`: only
 * their own.
 */
export interface UnknownOutcomesApi {
  /**
   * The person's own, newest first, at most {@link unknownOutcomeListLimit}
   * a page: a full page goes on `before` its last one's `cursor`.
   */
  list: (before?: UnknownOutcomeCursor) => Promise<UnknownOutcome[]>;
  /**
   * Says what became of the call `key` names: `happened` keeps it from
   * ever being sent again; `not_happened` lets it be sent once more, with
   * the same input, under the same key. Refused once the call's permission
   * is gone. `claim` is the call's `UnknownOutcome.claim`, as shown: one
   * sent again since, and lost again, is another call to decide on.
   */
  resolve: (
    key: UnknownOutcomeKey,
    choice: ResolutionChoice,
    claim: number
  ) => Promise<void>;
}
