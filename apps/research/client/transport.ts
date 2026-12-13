import type {
  Assessment,
  PersonaBrief,
  PublicEnrollment,
  ResearchCatalog,
} from "@grasp-os/shared/interview-lab";
import { interviewLeaveMaxBytes } from "@grasp-os/shared/interview-leave";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import type {
  InterviewApi,
  InterviewParticipation,
} from "@grasp-os/shared/interview-links";

import { readResearchMetrics } from "../../web/src/interview/research-metrics.ts";
import type { ResearchInvite } from "../../web/src/interview/research.tsx";

/** What claiming a private link answers: the interview's language and deadline, and who the participant plays. */
export type Claimed = ResearchInvite & { persona?: PersonaBrief };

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
  const send = async (
    path: string,
    data: unknown,
    action?: keyof InterviewApi
  ): Promise<Response> => {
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
    try {
      return await fetch(path, {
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
  };
  const post = async <T>(
    path: string,
    data: unknown,
    action?: keyof InterviewApi
  ): Promise<T> => {
    const response = await send(path, data, action);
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
      await post<Claimed>(
        "/api/session",
        /^[\w-]{43}$/u.test(token) ? { token } : {}
      ),
    call: async <T>(action: keyof InterviewApi, input?: unknown) =>
      await post<T>(
        "/api/interview",
        // Only a save carries the measurements: a snapshot that replaces the last.
        action === "save"
          ? { action, input, metrics: readResearchMetrics() }
          : { action, input },
        action
      ),
    /** Taking part, with the separate opt-in to recording beside the notice. */
    participate: async (notice: number, record: boolean) =>
      await post<InterviewParticipation>(
        "/api/interview",
        { action: "participate", input: notice, record },
        "participate"
      ),
    /** Deletes every recording and ends the yes to recording; the interview stays. */
    removeRecording: async () =>
      await post<{ removed: true }>("/api/interview", {
        action: "removeRecording",
      }),
    /**
     * One clip of the conversation: the voice pass in a header, never the
     * address. Its id makes a retry land once; 204 is the only success.
     */
    upload: async (pass: string, clip: string, at: number, wav: Blob) => {
      const response = await fetch("/api/audio", {
        method: "POST",
        headers: {
          "content-type": "audio/wav",
          "x-interview-id": id,
          "x-voice-pass": pass,
          "x-clip-id": clip,
          "x-clip-time": String(at),
        },
        body: wav,
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status !== 204) {
        throw new Error("Recording not saved");
      }
    },
    /** The participant's own results, with the interview's credentials; null until it is complete. */
    results: async (): Promise<Assessment | null> => {
      const response = await send("/api/results", {});
      if (response.status === 409) {
        return null;
      }
      if (!response.ok) {
        throw new Error("Results unavailable");
      }
      // SAFETY: the same-origin lab Worker answers an Assessment.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      return (await response.json()) as Assessment;
    },
  };
};

/** The published content and whether anyone may sign up, as the Worker lists them. */
export const loadCatalog = async (): Promise<ResearchCatalog> => {
  const response = await fetch("/api/catalog", {
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error("Catalog unavailable");
  }
  // SAFETY: the same-origin lab Worker answers a ResearchCatalog.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return (await response.json()) as ResearchCatalog;
};

/**
 * How a sign-up went. The Worker answers alike for every address, so
 * `sent` says only that the request was taken, never that an email exists.
 */
export type Enrolled =
  | "sent"
  | "invalid"
  | "refused"
  | "busy"
  | "closed"
  | "offline";

const enrolledBy: Record<number, Enrolled> = {
  202: "sent",
  400: "invalid",
  403: "refused",
  429: "busy",
  503: "closed",
};

export const enroll = async (input: PublicEnrollment): Promise<Enrolled> => {
  try {
    const response = await fetch("/api/enroll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(30_000),
    });
    return enrolledBy[response.status] ?? "offline";
  } catch {
    return "offline";
  }
};
