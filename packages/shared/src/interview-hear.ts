import { z } from "zod";

import { defineErrorFamily } from "./errors.ts";
import { interviewSecretSchema } from "./interview-links.ts";
import { interviewLocaleSchema } from "./onboarding.ts";

// `POST /api/interviews/hear` (core's onboarding/hear.ts): a stretch of
// what someone said in their interview, written down from its recording.
// The page's way when the live line (`GET /api/transcription`) can't be
// used, or its words don't come in time. Authorised as the rest of their
// interview is: the session of the account it belongs to. The recording is
// written down and dropped: never kept, nor logged.

export const interviewHearPath = "/api/interviews/hear";

/** The longest stretch the page records, in seconds, and so the most one recording may be. */
export const hearSecondsMax = 30;

/**
 * The most bytes a request may hold: half a minute of the page's
 * recording (Opus in WebM or MP4, some 4 KB a second) many times over,
 * and the fields beside it.
 */
export const hearMaxBytes = 1024 * 1024;

/** The fields beside the recording (`audio`), as the form sends them. */
export const hearFieldsSchema = z.strictObject({
  /** A link's secret, only where it alone opens an interview (`interviewSecretSchema`). */
  link: interviewSecretSchema.optional(),
  locale: interviewLocaleSchema,
  /** How long there was a voice in the stretch, as the page measured it. */
  seconds: z.coerce.number().min(0).max(hearSecondsMax),
});
export type HearFields = z.input<typeof hearFieldsSchema>;

/** What was said in the recording; empty when nothing was. */
export const hearAnswerSchema = z.object({ heard: z.string() });
export type HearAnswer = z.output<typeof hearAnswerSchema>;

/** Why a recording wasn't written down. */
export const hearErrors = defineErrorFamily({
  "hear.invalid": "That isn't a recording that can be written down.",
  "hear.limited":
    "Voice input is used up for today. Type your answer; voice is back tomorrow.",
  "hear.busy":
    "Listening is busy right now. Type your answer, or try again in a moment.",
  "hear.unavailable":
    "Voice input isn't set up for your company yet. Type your answer.",
  "hear.failed": "That couldn't be written down. Say it once more, or type it.",
});
