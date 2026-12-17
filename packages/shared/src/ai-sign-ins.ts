import { z } from "zod";

import { defineErrorFamily } from "./errors.ts";
import { identifierSchema } from "./ids.ts";

// A person's own ChatGPT account, for their own chats to run on their plan
// instead of the company's key (connect's src/ai-sign-ins.ts). Always one
// person's: nothing here names an organization, and no request can.

/**
 * Who signs in, out, or is asked about: the signed-in person, as core read
 * them just now. Whose sign-in a request is about is never said apart from
 * who makes it.
 */
const personSchema = z.strictObject({
  userId: identifierSchema,
  /** Grasp staff have no AI account of their own here (connect refuses). */
  staff: z.boolean(),
});

export const aiSignInRequestSchema = z.strictObject({ person: personSchema });
export type AiSignInRequest = z.input<typeof aiSignInRequestSchema>;

/** Longest address taken: past any the vendor sends a browser to. */
const addressMaxLength = 8192;

export const finishAiSignInSchema = z.strictObject({
  person: personSchema,
  /** The whole address the person's browser ended on, as they pasted it. */
  address: z.string().min(1).max(addressMaxLength),
});
export type FinishAiSignIn = z.input<typeof finishAiSignInSchema>;

/** Why signing in to, or using, one's own AI account didn't work. */
export const aiSignInErrors = defineErrorFamily({
  "ai_sign_in.invalid": "That isn't a valid sign-in request.",
  /** Not the address the vendor sends the browser back to; nothing is spent. */
  "ai_sign_in.address_invalid":
    "That isn't the address to paste. Copy the whole address from your browser's address bar, starting with http://localhost, and paste it here.",
  /** Unknown, used, older than ten minutes, or another person's. */
  "ai_sign_in.flow_invalid":
    "This sign-in can't be finished any more. Start signing in again.",
  /** The vendor, or the person there, turned it down, or it gave no usable tokens. */
  "ai_sign_in.refused":
    "ChatGPT didn't finish the sign-in, so nothing changed. Start signing in again.",
  "ai_sign_in.signed_out":
    "You aren't signed in to ChatGPT. Sign in again to use your own plan.",
  /** The vendor was down or slowed connect down; the sign-in stays. */
  "ai_sign_in.refresh_failed":
    "ChatGPT didn't renew Grasp's access. Try again in a few minutes.",
  "ai_sign_in.unavailable":
    "Grasp can't keep sign-ins safely right now. If it keeps happening, contact Grasp support.",
});

/**
 * What core reaches in connect for a person's own AI account, over the
 * `CONNECT` service binding. No method returns a token.
 */
export interface AiSignInConnectApi {
  /**
   * Starts signing in: the vendor's address for the person to open. The
   * vendor then sends their browser to an address on their own computer,
   * where nothing answers, which they paste into `finishAiSignIn`.
   */
  startAiSignIn: (request: AiSignInRequest) => Promise<{ url: string }>;
  /**
   * Finishes the sign-in the same person started at most ten minutes ago,
   * once, from the address they paste; it replaces the one they had.
   */
  finishAiSignIn: (request: FinishAiSignIn) => Promise<void>;
  /** Deletes the person's tokens, and spends a sign-in still under way. */
  signOutOfAi: (request: AiSignInRequest) => Promise<{ signedOut: boolean }>;
  /** Whether the person is signed in, and nothing else. */
  aiSignIn: (request: AiSignInRequest) => Promise<{ signedIn: boolean }>;
}
