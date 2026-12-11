import {
  hearAnswerSchema,
  hearSecondsMax,
  interviewHearPath,
} from "@grasp-os/shared/interview-hear";
import type { HearFields } from "@grasp-os/shared/interview-hear";
import {
  interviewLeaveMaxBytes,
  interviewLeavePath,
} from "@grasp-os/shared/interview-leave";
import type { InterviewLeave } from "@grasp-os/shared/interview-leave";
import { participationNotice } from "@grasp-os/shared/interview-links";
import type {
  ApprovedFact,
  InterviewApproval,
  InterviewDeleted,
  InterviewFeedback,
  InterviewLater,
  InterviewParticipation,
  InterviewSave,
  InterviewSaved,
  InterviewSession,
  InterviewWithdrawal,
} from "@grasp-os/shared/interview-links";
import type {
  VoiceOpen,
  VoiceSessionJoin,
} from "@grasp-os/shared/interview-voice";
import type { CoreApi } from "@grasp-os/shared/rpc";
import type { InterviewCall } from "@grasp-os/shared/voice";
import { t } from "@lingui/core/macro";
import type { RpcStub } from "capnweb";

import type { CoreConnection } from "../core-connection.ts";
import { withTimeout } from "../core.ts";
import { codeOf, failureText } from "../error-words.ts";

// The interview's page talks to core over the tab's connection, as every
// page does: core's `interview()` (core's onboarding/interview-rpc.ts),
// which reads the session in the connection's cookie on each call and
// opens only the interview sent to that account (GRA-1790). Where a link's
// secret alone opens one (a staging test company), the secret from the
// page's address (after its `#`) goes with it. As the page goes, its
// farewell goes kept alive by the browser instead (`farewell`), as the
// connection is not.

/** What a call that didn't work tells: why, core's code, and words for people. */
export interface Refused {
  refused: true;
  /**
   * No answer from core (`offline`), core busy or failing for a moment
   * (`busy`): both pass, and are asked again. Anything else is core's
   * answer (`refused`).
   */
  why: "offline" | "busy" | "refused";
  code: string | null;
  message: string;
}

export const isRefused = (value: unknown): value is Refused =>
  typeof value === "object" && value !== null && "refused" in value;

/** Core's interview, as the page holds it. */
type InterviewStub = Awaited<ReturnType<RpcStub<CoreApi>["interview"]>>;

/** The interview core gave the page on one of its connections (`api`). */
interface Opened {
  api: RpcStub<CoreApi>;
  interview: Promise<InterviewStub>;
}

/** Where the page's calls go: core's connection, and the link's secret where it alone opens the interview. */
interface Reach {
  core: CoreConnection;
  link: string | undefined;
  /** The interview on the connection core gave the page last, asked for once on it. */
  opened: Opened | undefined;
}

let reach: Reach | null = null;

/** Lets go of the interview `opened` holds, once it came. */
const release = async (opened: Opened | undefined): Promise<void> => {
  try {
    const interview = await opened?.interview;
    interview?.[Symbol.dispose]();
  } catch {
    // It never came: there is nothing to let go of.
  }
};

/** From now on, the page's calls go to the interview on `core`, with `link` where it alone opens it. */
export const reachInterview = (core: CoreConnection, link?: string): void => {
  void release(reach?.opened);
  reach = { core, link, opened: undefined };
};

/** The page left the interview: nothing more goes to it. */
export const leaveInterview = (): void => {
  void release(reach?.opened);
  reach = null;
};

/**
 * The interview on `api`, the connection core has now: asked for once on
 * it, the one on a connection before let go of, and asked again once
 * asking failed.
 */
const interviewOn = async (
  here: Reach,
  api: RpcStub<CoreApi>
): Promise<InterviewStub> => {
  if (here.opened?.api !== api) {
    void release(here.opened);
    const asking = async (): Promise<InterviewStub> => {
      try {
        return await api.interview(here.link);
      } catch (error) {
        // Asked again on the next call.
        if (here.opened?.api === api) {
          here.opened = undefined;
        }
        throw error;
      }
    };
    here.opened = { api, interview: asking() };
  }
  return await here.opened.interview;
};

/**
 * What a line said, or heard, in the interview carries for core to know
 * it is (`interviewCallSchema`); none outside one.
 */
export const interviewCall = (): InterviewCall | null => {
  if (reach === null) {
    return null;
  }
  return reach.link === undefined ? {} : { link: reach.link };
};

/** How long a call to keep or open may take. */
const callTimeoutMs = 30_000;

/** Core's codes for what passes by itself: too much at once, or busy for a moment. */
const busyCodes: ReadonlySet<string> = new Set([
  "internal.unexpected",
  "request.rate_limited",
  "request.timeout",
  "interview.limited",
  "interview.voice_busy",
  "interview.voice_closing",
  "interview.voice_not_started",
]);

/**
 * What a call failing with `error` tells. Everything core says carries a
 * code; a call without one never reached it, or no answer came.
 */
const refusalOf = (error: unknown): Refused => {
  const code = codeOf(error);
  if (code === undefined) {
    return {
      refused: true,
      why: "offline",
      code: null,
      message: t({
        message: "Grasp can't be reached right now. Try again in a moment.",
        context: "the interview",
      }),
    };
  }
  return {
    refused: true,
    why: busyCodes.has(code) ? "busy" : "refused",
    code,
    message: failureText(error),
  };
};

/** Returned when a call lands after the page left the interview. */
const leftRefusal = (): Refused => ({
  refused: true,
  why: "refused",
  code: null,
  message: t({
    message: "This page left the interview. Load it again to go on.",
    context: "the interview",
  }),
});

/**
 * `call` on the interview, on the connection core has now: its answer, or
 * why not; refused once the page left the interview (`leaveInterview`).
 */
const called = async <T>(
  call: (interview: InterviewStub) => Promise<T>
): Promise<T | Refused> => {
  const here = reach;
  if (here === null) {
    return leftRefusal();
  }
  try {
    const api = await here.core.api();
    if (reach !== here) {
      return leftRefusal();
    }
    const interview = await interviewOn(here, api);
    return await withTimeout(call(interview), callTimeoutMs);
  } catch (error) {
    return refusalOf(error);
  }
};

/** Opens their interview for whoever is signed in, or says why not. */
export const openInterview = async (): Promise<InterviewSession | Refused> =>
  await called(async (interview) => await interview.open());

/** Keeps where the interview stands, as of `save.version`. */
export const saveProgress = async (
  save: InterviewSave
): Promise<InterviewSaved | Refused> =>
  await called(async (interview) => await interview.save(save));

/** Deletes everything said in it. */
export const deleteInterview = async (): Promise<InterviewDeleted | Refused> =>
  await called(async (interview) => await interview.delete());

/** They read what this is for and agree to take part, to the notice as this page shows it. */
export const participate = async (): Promise<
  InterviewParticipation | Refused
> =>
  await called(
    async (interview) =>
      await interview.participate(participationNotice.version)
  );

/** They approve the facts read back to them, each at the revision they saw. */
export const approveFacts = async (
  facts: ApprovedFact[]
): Promise<InterviewApproval | Refused> =>
  await called(async (interview) => await interview.approve(facts));

/** Not now: core reminds them at `at`, and answers the moment it keeps. */
export const remindLater = async (
  at: string
): Promise<InterviewLater | Refused> =>
  await called(async (interview) => await interview.remindLater(at));

/** What they write with their rating, kept beside their interview; empty takes it away. */
export const giveFeedback = async (
  feedback: string
): Promise<InterviewFeedback | Refused> =>
  await called(async (interview) => await interview.giveFeedback(feedback));

/** They withdraw: nothing of their interview is used from now on. */
export const withdrawInterview = async (): Promise<
  InterviewWithdrawal | Refused
> => await called(async (interview) => await interview.withdraw());

/**
 * Opens the interview's live conversation, through core: what the page
 * starts it with (a conversation token for Grasp's ElevenLabs agent),
 * never Grasp's key.
 */
export const openVoice = async (
  open: VoiceOpen
): Promise<VoiceSessionJoin | Refused> =>
  await called(async (interview) => await interview.openVoice(open));

/** Tells core the page left the conversation, on the pass it was opened with. */
export const closeVoice = async (pass: string): Promise<void> => {
  await called(async (interview) => {
    await interview.closeVoice(pass);
  });
};

/**
 * The page goes (`pagehide`): its last save and the live conversation it
 * left, sent at once, kept alive by the browser (`POST
 * /api/interviews/leave`), as the connection is not. One the browser
 * won't keep alive (all it keeps alive at once is 64 KiB,
 * `interviewLeaveMaxBytes`) goes over the connection instead, as far as
 * it gets.
 */
export const farewell = (leaving: Omit<InterviewLeave, "link">): void => {
  const here = reach;
  if (here === null) {
    return;
  }
  const overConnection = (): void => {
    if (leaving.pass !== undefined) {
      void closeVoice(leaving.pass);
    }
    if (leaving.save !== undefined) {
      void saveProgress(leaving.save);
    }
  };
  const body = JSON.stringify(
    here.link === undefined ? leaving : { ...leaving, link: here.link }
  );
  if (new Blob([body]).size > interviewLeaveMaxBytes) {
    overConnection();
    return;
  }
  // Sent before anything else runs: the browser keeps alive only what
  // started while the page was still there.
  void (async () => {
    try {
      await fetch(interviewLeavePath, {
        method: "POST",
        keepalive: true,
        headers: { "content-type": "application/json" },
        body,
      });
    } catch {
      overConnection();
    }
  })();
};

/** How long a recording may take to be written down. */
const hearTimeoutMs = 20_000;

/**
 * A stretch they said, written down from its recording, when it couldn't
 * be as they said it: what was heard, or why not. The recording is sent
 * once and kept nowhere.
 */
export const hearRecording = async ({
  audio,
  ...fields
}: Omit<HearFields, "seconds"> & {
  seconds: number;
  audio: Blob;
}): Promise<{ heard: string } | { reason: "failed" | "limited" }> => {
  const form = new FormData();
  if (fields.link !== undefined) {
    form.set("link", fields.link);
  }
  form.set("locale", fields.locale);
  form.set(
    "seconds",
    String(Math.min(hearSecondsMax, Math.max(0, fields.seconds)))
  );
  form.set("audio", audio, "stretch");
  try {
    const response = await fetch(interviewHearPath, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(hearTimeoutMs),
    });
    if (!response.ok) {
      return { reason: response.status === 429 ? "limited" : "failed" };
    }
    const parsed = hearAnswerSchema.safeParse(await response.json());
    return parsed.success
      ? { heard: parsed.data.heard.trim() }
      : { reason: "failed" };
  } catch {
    return { reason: "failed" };
  }
};
