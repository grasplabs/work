import type {
  Assessment,
  InterviewChoice,
  PersonaBrief,
  PersonaOption,
  PublicEnrollment,
  ResearchCatalog,
} from "@grasp-os/shared/interview-lab";
import { interviewLeaveMaxBytes } from "@grasp-os/shared/interview-leave";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import type {
  InterviewApi,
  InterviewParticipation,
} from "@grasp-os/shared/interview-links";
import type {
  VoiceOpen,
  VoiceSessionJoin,
} from "@grasp-os/shared/interview-voice";

import { ClipRefusedError } from "../../web/src/interview/research-clip.ts";
import { readResearchMetrics } from "../../web/src/interview/research-metrics.ts";
import type { ResearchInvite } from "../../web/src/interview/research.tsx";

/**
 * What claiming a private link answers: the interview's language and
 * deadline, who the participant plays, and whether taking part means being
 * recorded (every interview agreed to under the recorded notice). Once
 * staff revoked the link, only its language and earlier deletion options.
 *
 * A staff invitation asks first, before anything else, which language to
 * speak and, unless staff gave a fictional person, whom the participant
 * will be (`choice`, with the fictional people they may pick). Until the
 * Worker holds that answer, its language is a placeholder.
 */
export type Claimed =
  | (ResearchInvite & {
      languageChosen?: true;
      choice?: { personas: PersonaOption[] };
      persona?: PersonaBrief;
      recordingRequired: boolean;
      trainingAllowed: boolean;
      needsVoiceConsent?: "resume" | "add";
      revoked?: undefined;
    })
  | {
      locale: ResearchInvite["locale"];
      revoked: true;
      separateAudioDeletion?: true;
    };

/**
 * How often a live call's pass is renewed. The Worker holds a call for
 * 150 s from its last renewal (an hour at most), so a renewal or two may
 * fail for a moment without dropping a call that works.
 */
export const voiceRenewMs = 30_000;

/** What the Worker answers once it no longer holds a call: it expired, ended or the interview is gone. */
const voiceGone: ReadonlySet<string | undefined> = new Set([
  "interview.voice_not_started",
  "interview.closed",
]);

/** What the page asks of the Worker's interview: the shared API, and the lab's own erasure of one call. */
type LabAction = keyof InterviewApi | "discardVoice" | "removeRecording";

/**
 * `onVoiceLost` hears of a call the Worker no longer holds, by its pass,
 * so the page ends it as one that dropped.
 */
export const labTransport = (
  id: string,
  onVoiceLost: (pass: string) => void
) => {
  /** Each live call's renewal, by its pass, from its opening until it is closed. */
  const renewals = new Map<
    string,
    { timer: ReturnType<typeof setInterval>; busy: boolean }
  >();
  const stopRenewing = (pass: string) => {
    clearInterval(renewals.get(pass)?.timer);
    renewals.delete(pass);
  };
  // Run before the interview's pagehide handlers, even when the browser has
  // yet to mark the document hidden. A restored page makes ordinary saves again.
  let leaving = false;
  let requestedVoice = false;
  window.addEventListener(
    "pagehide",
    () => {
      leaving = true;
      // The page's farewell closes its calls; none is renewed from here on.
      for (const pass of renewals.keys()) {
        stopRenewing(pass);
      }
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

  // One channel per interview. No link token, pass or interview content
  // crosses tabs. The Worker still revokes the pass without this fast path.
  let tabs: BroadcastChannel | undefined;
  let inFlight = 0;
  const send = async (
    path: string,
    data: unknown,
    action?: LabAction
  ): Promise<Response> => {
    const body = JSON.stringify(data);
    // A phone can hide the page before closing it. The two saves share
    // the browser's limit, and the final closeVoice still needs room.
    // Discarding a stranger's call is kept alive always: the page may go
    // during the goodbye that follows it.
    const background =
      action === "discardVoice" ||
      ((action === "save" || action === "closeVoice") &&
        (leaving || document.visibilityState === "hidden"));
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
    action?: LabAction
  ): Promise<T> => {
    const response = await send(path, data, action);
    // A server error says nothing of the interview: it may pass, as being offline does.
    if (response.status >= 500) {
      throw new Error("Interview unavailable");
    }
    const result: unknown = await response.json();
    if (!response.ok) {
      const code = interviewErrors.codeOf(result);
      if (code) {
        throw interviewErrors.create(code);
      }
      throw new Error("Interview unavailable");
    }
    if (
      action === "delete" ||
      action === "withdraw" ||
      action === "removeRecording"
    ) {
      // Only after confirmation. A channel never receives its own message.
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
      tabs?.postMessage("ended");
    }
    // SAFETY: the same-origin lab Worker implements the shared InterviewApi.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return result as T;
  };

  const renew = async (pass: string) => {
    const renewal = renewals.get(pass);
    // One at a time: a slow answer skips a beat rather than stack requests.
    if (renewal === undefined || renewal.busy) {
      return;
    }
    renewal.busy = true;
    try {
      await post<null>("/api/interview", {
        action: "renewVoice",
        input: pass,
        recordingProtocol: 2,
      });
    } catch (error) {
      // Offline or busy for a moment passes; an answer after the call was closed tells nothing.
      if (
        renewals.get(pass) === renewal &&
        voiceGone.has(interviewErrors.codeOf(error))
      ) {
        stopRenewing(pass);
        onVoiceLost(pass);
      }
    } finally {
      renewal.busy = false;
    }
  };
  const call = async <T>(action: keyof InterviewApi, input?: unknown) =>
    await post<T>(
      "/api/interview",
      // Only a save carries the measurements: a snapshot that replaces the last.
      {
        action,
        input,
        ...((action === "save" ||
          action === "approve" ||
          action === "openVoice") && { recordingProtocol: 2 }),
        ...(action === "save" && { metrics: readResearchMetrics() }),
      },
      action
    );

  // If the first request is lost, closing the call (including on pagehide)
  // retries erasure instead of keeping its clips. The server accepts repeats.
  const discarding = new Set<string>();
  const discardVoice = async (pass: string) => {
    stopRenewing(pass);
    discarding.add(pass);
    await post<null>(
      "/api/interview",
      { action: "discardVoice", input: pass },
      "discardVoice"
    );
    discarding.delete(pass);
  };

  return {
    inviteId: id,
    onEndedElsewhere: (end: () => void) => {
      if (typeof BroadcastChannel !== "undefined") {
        tabs = new BroadcastChannel(`grasp-research-${id}`);
        tabs.addEventListener("message", (event: MessageEvent<unknown>) => {
          if (event.data === "ended") {
            end();
          }
        });
      }
      return () => {
        tabs?.close();
        tabs = undefined;
      };
    },
    // Returning links already include the limits. After a call, check again
    // once the last clip is saved, before offering to reopen the interview.
    canResume: async () => {
      if (!requestedVoice) {
        return true;
      }
      const current = await post<Claimed>("/api/session", {});
      return (
        !current.revoked &&
        current.voiceLimitReached !== true &&
        current.recordingFull !== true &&
        (!current.recordingRequired || current.recordingConsent === true)
      );
    },
    claim: async (token: string) =>
      await post<Claimed>(
        "/api/session",
        /^[\w-]{43}$/u.test(token) ? { token } : {}
      ),
    /**
     * Answers a staff invitation's first question, once: the claim as it
     * stands after it. A second answer is refused (`interview.invalid`).
     */
    chooseInterview: async (input: InterviewChoice) =>
      await post<Claimed>("/api/interview", {
        action: "chooseInterview",
        input,
      }),
    agreeVoiceProcessing: async () =>
      await post<null>("/api/interview", {
        action: "agreeVoiceProcessing",
        input: 1,
      }),
    call,
    /** Opens a live call, renewed every `voiceRenewMs` until it is closed or the page goes. */
    openVoice: async (open: VoiceOpen) => {
      requestedVoice = true;
      const join = await call<VoiceSessionJoin>("openVoice", open);
      if (!leaving) {
        const { pass } = join;
        renewals.set(pass, {
          timer: setInterval(() => {
            void renew(pass);
          }, voiceRenewMs),
          busy: false,
        });
      }
      return join;
    },
    /** Closes a live call: its renewal stops before the Worker is told, whatever it answers. */
    closeVoice: async (pass: string) => {
      if (discarding.has(pass)) {
        await discardVoice(pass);
        return;
      }
      stopRenewing(pass);
      await call<null>("closeVoice", pass);
    },
    discardVoice,
    /** Send only permissions granted under this notice. */
    participate: async (notice: number, record: boolean, training = false) =>
      await post<InterviewParticipation>(
        "/api/interview",
        {
          action: "participate",
          input: notice,
          record,
          ...(training && { training }),
        },
        "participate"
      ),
    removeLegacyAudio: async () =>
      await post<{ removed: true }>(
        "/api/interview",
        {
          action: "removeRecording",
          endInterview: true,
        },
        "removeRecording"
      ),
    withdrawTraining: async () =>
      await post<null>("/api/interview", { action: "withdrawTraining" }),
    /**
     * One clip of the conversation: the voice pass in a header, never the
     * address. Its id makes a retry land once; 204 is the only success. A
     * refusal (4xx but a timeout of the request) is `ClipRefusedError`; the
     * recorder retries anything else, under its own timeout (`signal`).
     */
    upload: async (
      pass: string,
      clip: string,
      at: number,
      wav: Blob,
      signal: AbortSignal
    ) => {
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
        signal,
      });
      if (response.status === 204) {
        return;
      }
      if (
        response.status >= 400 &&
        response.status < 500 &&
        response.status !== 408 &&
        response.status !== 409
      ) {
        throw new ClipRefusedError(response.status);
      }
      throw new Error("Recording not saved");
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

const fetchCatalog = async (): Promise<ResearchCatalog> => {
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

let catalog: Promise<ResearchCatalog> | undefined;

/**
 * Whether anyone may sign up, and for whom, as the Worker lists it: asked
 * once a visit, as every page reads it. One that failed is asked again.
 */
export const loadCatalog = async (): Promise<ResearchCatalog> => {
  catalog ??= fetchCatalog();
  const current = catalog;
  try {
    return await current;
  } catch (error) {
    if (catalog === current) {
      catalog = undefined;
    }
    throw error;
  }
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
