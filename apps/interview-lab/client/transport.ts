import { interviewLeaveMaxBytes } from "@grasp-os/shared/interview-leave";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import type { InterviewApi } from "@grasp-os/shared/interview-links";

import type { ResearchInvite } from "../../web/src/interview/research.tsx";

export const labTransport = (id: string) => {
  // Run before the interview's pagehide handlers, even when the browser has
  // yet to mark the document hidden. A restored page makes ordinary saves again.
  let leaving = false;
  window.addEventListener(
    "pagehide",
    () => {
      leaving = true;
    },
    { capture: true }
  );
  window.addEventListener(
    "pageshow",
    () => {
      leaving = false;
    },
    { capture: true }
  );

  let inFlight = 0;
  const post = async <T>(
    path: string,
    data: unknown,
    action?: keyof InterviewApi
  ): Promise<T> => {
    const body = JSON.stringify(data);
    // A phone can hide the page before closing it. The two saves share
    // the browser's limit, and the final closeVoice still needs room.
    const background =
      (action === "save" || action === "closeVoice") &&
      (leaving || document.visibilityState === "hidden");
    const size = background ? new Blob([body]).size : 0;
    const limit = interviewLeaveMaxBytes - (action === "save" ? 256 : 0);
    const keepalive = background && inFlight + size <= limit;
    if (keepalive) {
      inFlight += size;
    }
    let response: Response;
    try {
      response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json", "x-interview-id": id },
        body,
        keepalive,
        signal: AbortSignal.timeout(30_000),
      });
    } finally {
      if (keepalive) {
        inFlight -= size;
      }
    }
    const result: unknown = await response.json();
    if (!response.ok) {
      const code = interviewErrors.codeOf(result);
      if (code) {
        throw interviewErrors.create(code);
      }
      throw new Error("Interview unavailable");
    }
    // SAFETY: the same-origin lab Worker implements the shared InterviewApi.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return result as T;
  };

  return {
    claim: async (token: string) =>
      await post<ResearchInvite>(
        "/api/session",
        /^[\w-]{43}$/u.test(token) ? { token } : {}
      ),
    call: async <T>(action: keyof InterviewApi, input?: unknown) =>
      await post<T>("/api/interview", { action, input }, action),
  };
};
