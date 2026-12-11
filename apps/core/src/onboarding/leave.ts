import { requestErrors } from "@grasp-os/shared/errors";
import {
  interviewLeaveMaxBytes,
  interviewLeaveSchema,
} from "@grasp-os/shared/interview-leave";
import { interviewErrors } from "@grasp-os/shared/interview-links";

import { signInConfig } from "../auth/config.ts";
import { errorResponse } from "../errors.ts";
import { boundedText, jsonOf } from "../request-body.ts";
import { fromOwnSite } from "./interview-caller.ts";
import {
  interviewHeaders,
  interviewRefusal,
  noCallerRefusal,
} from "./interview-responses.ts";
import { InterviewRpc } from "./interview-rpc.ts";

// `POST /api/interviews/leave` (`@grasp-os/shared/interview-leave`): the
// page's farewell as it goes, sent kept alive by the browser, as its
// connection to core is not. Done as the same calls over the connection
// (interview-rpc.ts): the live conversation it left closed, and its last
// save, each for the account the session's cookie is for. Only from the
// deployment's own pages (`fromOwnSite`), its body read no further than a
// farewell may be (`interviewLeaveMaxBytes`); the router limits the
// endpoint per address (`INTERVIEW_RATE_LIMIT`).

/** `POST /api/interviews/leave`: what the interview's page left with. */
export const leaveResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (request.method !== "POST") {
    return errorResponse(
      405,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  if (!fromOwnSite(request.headers, signInConfig(env)?.origin)) {
    return noCallerRefusal("cross_site", requestId);
  }
  const text = await boundedText(request.body, interviewLeaveMaxBytes);
  const farewell = interviewLeaveSchema.safeParse(
    text === undefined ? undefined : jsonOf(text)
  );
  if (!farewell.success) {
    return interviewRefusal("interview.invalid", requestId);
  }
  const { link, pass, save } = farewell.data;
  const interview = new InterviewRpc(
    env,
    request.headers,
    { since: 0, made: 0 },
    link
  );
  // Each on its own: a conversation that wouldn't close keeps no save back.
  const done = await Promise.allSettled([
    pass === undefined ? undefined : interview.closeVoice(pass),
    save === undefined ? undefined : interview.save(save),
  ]);
  let refusal: ReturnType<typeof interviewErrors.codeOf>;
  for (const result of done) {
    if (result.status === "rejected") {
      const code = interviewErrors.codeOf(result.reason);
      if (code === undefined) {
        throw result.reason;
      }
      refusal ??= code;
    }
  }
  if (refusal !== undefined) {
    return interviewRefusal(refusal, requestId);
  }
  return new Response(null, { status: 204, headers: interviewHeaders });
};
