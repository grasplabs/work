import { z } from "zod";

import {
  interviewSaveSchema,
  interviewSecretSchema,
} from "./interview-links.ts";
import { voicePassSchema } from "./interview-voice.ts";

// `POST /api/interviews/leave` (core's onboarding/leave.ts): what the
// interview's page sends as it goes (`pagehide`), its last save and the
// live conversation it left, kept alive by the browser
// (`fetch(…, { keepalive: true })`), as the page's connection to core is
// not. Authorised as every call on the interview is (`InterviewApi`): the
// session of the account it belongs to.

export const interviewLeavePath = "/api/interviews/leave";

/**
 * The most a farewell may hold, in bytes: what a browser sends kept alive,
 * every such request of the page's together. A larger one goes over the
 * page's connection instead.
 */
export const interviewLeaveMaxBytes = 64 * 1024;

/** A farewell: its last save, and the pass of the live conversation it left. */
export const interviewLeaveSchema = z
  .strictObject({
    link: interviewSecretSchema.optional(),
    save: interviewSaveSchema.optional(),
    pass: voicePassSchema.optional(),
  })
  .refine(
    ({ save, pass }) => save !== undefined || pass !== undefined,
    "A farewell carries a save, a voice pass, or both."
  );
export type InterviewLeave = z.input<typeof interviewLeaveSchema>;
