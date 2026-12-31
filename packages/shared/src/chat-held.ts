import { z } from "zod";

import type { HeldOutcome, HeldCall } from "./held-actions.ts";
import { heldEditsSchema } from "./held-edits.ts";
import { sha256Schema } from "./ids.ts";

/**
 * A write to an App the chat's agent asked for after the chat used
 * something only its person may read, or what someone else may have
 * written (core's chat/private-reads.ts), held until that person confirms or
 * declines it (`ChatWaitingKinds.appWrite`). `request` is the call exactly as
 * it would run; confirming names its `requestHash`.
 */
export interface HeldAppCall {
  id: string;
  appId: string;
  /** The App's name now; null once it was removed. */
  appName: string | null;
  /** The function's path in the App, as the request names it. */
  function: string;
  /** `mutation` or `action`. */
  kind: string;
  request: string;
  requestHash: string;
  heldAt: string;
  /** When it lapses, never run, unless confirmed before. */
  expiresAt: string;
}

/**
 * The code step whose write to an outside system the chat waits on its
 * person's decision on: its call, which connect holds
 * (`ChatWaitingKinds.action`), decided through `ChatsApi.decide`. Once
 * the chat's agent read the decision, the step stays, as connect decided
 * it, until its person's next question starts: its card says what became
 * of it, and why one failed, for as long as it shows.
 */
export interface ChatHeldStep {
  /** The step's tool call. */
  step: string;
  calls: {
    /** The held action's ID, as connect holds it (`ChatWaitingKinds.action`). */
    id: string;
    /**
     * How the call stands, as connect's one record of it says now
     * (`HeldCall.state`): only one that waits can be decided; one being
     * sent (`sending`) can't be cancelled. One connect has no record of is
     * of unknown outcome. Every page draws it from this, a reload too.
     */
    state: HeldOutcome["state"];
    /**
     * What connect's record names the call by (`HeldCall`), which its card
     * says whatever became of it, as decided calls leave connect's list
     * of what waits (`ChatWaitingKinds.action`): none for one connect has
     * no record of.
     */
    named?: HeldCallNamed;
    /** For one that `failed`: why, as an error's code. */
    reason?: string;
  }[];
}

/** What a held call is named by on its card (`ChatHeldStep`), as connect's record has it. */
export type HeldCallNamed = Pick<
  HeldCall,
  "action" | "connectionId" | "connectionName" | "makes" | "title"
>;

/** The person's decision on one held call of a step (`ChatsApi.decide`). */
export const chatHeldDecisionSchema = z.discriminatedUnion("decision", [
  z.strictObject({
    id: z.uuid(),
    decision: z.literal("approve"),
    /** The input they were shown, as connect hashed it. */
    inputHash: sha256Schema,
    /** The fields they changed on its card, which run in its place. */
    edits: heldEditsSchema.optional(),
  }),
  z.strictObject({ id: z.uuid(), decision: z.literal("decline") }),
]);

export type ChatHeldDecision = z.infer<typeof chatHeldDecisionSchema>;

/**
 * How one decision was taken (`ChatsApi.decide`): decided; decided before
 * (`duplicate`); refused before anything was taken, with why, as an
 * error's code; or taken, and then sent with no word of whether it took
 * effect (`unknown`), or failed with why (`failed`).
 */
export type ChatHeldDecided =
  | { id: string; outcome: "decided" | "duplicate" | "unknown" }
  | { id: string; outcome: "refused" | "failed"; reason: string };

/**
 * How `ChatsApi.decide` took each decision, and the change of what waits
 * from which a read shows them all (`ChatWaits.at`): `null` when the chat
 * couldn't be asked after them, so the next change of what waits does.
 */
export interface ChatHeldAnswer {
  decided: ChatHeldDecided[];
  at: number | null;
}
