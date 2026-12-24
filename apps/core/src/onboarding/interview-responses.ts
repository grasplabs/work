import { requestErrors } from "@grasp-os/shared/errors";
import type { CodedError } from "@grasp-os/shared/errors";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import type { InterviewErrorCode } from "@grasp-os/shared/interview-links";

import { errorResponse } from "../errors.ts";
import type { NoCaller } from "./interview-caller.ts";

// What the interview's plain routes answer: a recording written down
// (hear.ts), a line said (speech.ts), its live transcription
// (transcription.ts) and the page's farewell (leave.ts). Everything else of an interview goes over core's
// connection (interview-rpc.ts).

/** The HTTP status of each refusal. */
const statusFor: Record<InterviewErrorCode, number> = {
  "interview.not_found": 404,
  "interview.sign_in": 401,
  "interview.not_yet": 403,
  "interview.paused": 423,
  "interview.closed": 410,
  "interview.deleted": 410,
  "interview.limited": 429,
  "interview.invalid": 400,
  "interview.not_participating": 403,
  "interview.notice_changed": 409,
  "interview.withdrawn": 410,
  "interview.finished": 409,
  "interview.ended": 410,
  "interview.no_address": 409,
  "interview.no_mail": 409,
  "interview.voice_elsewhere": 409,
  "interview.voice_busy": 503,
  "interview.voice_closing": 409,
  "interview.voice_spent": 429,
  "interview.voice_not_started": 502,
};

/** Every answer of an interview's: never a referrer, never kept by a cache. */
export const interviewHeaders = {
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
} as const;

/** `response`, with `interviewHeaders`. */
const withInterviewHeaders = (response: Response): Response => {
  for (const [name, value] of Object.entries(interviewHeaders)) {
    response.headers.set(name, value);
  }
  return response;
};

/** `error`, as an endpoint of an interview's answers it. */
export const refused = (
  status: number,
  error: CodedError,
  requestId: string
): Response => withInterviewHeaders(errorResponse(status, error, requestId));

/** Why someone's interview refused a request, as its answer. */
export const interviewRefusal = (
  code: InterviewErrorCode,
  requestId: string
): Response =>
  refused(statusFor[code], interviewErrors.create(code), requestId);

/**
 * The answer to a request that names nobody who may open an interview
 * (interview-caller.ts): one another site sent is forbidden; one with no
 * session of the company's sign-in is asked to sign in.
 */
export const noCallerRefusal = (why: NoCaller, requestId: string): Response =>
  why === "sign_in"
    ? interviewRefusal("interview.sign_in", requestId)
    : refused(403, requestErrors.create("request.forbidden"), requestId);
