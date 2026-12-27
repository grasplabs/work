import type { PersonaBrief } from "@grasp-os/shared/interview-lab";
import type { InterviewParticipation } from "@grasp-os/shared/interview-links";
import type { InterviewLocale } from "@grasp-os/shared/onboarding";
import {
  createContext,
  use,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { ComponentType, ReactNode } from "react";

import { interviewRecorder } from "./api.ts";
import type { Refused } from "./api.ts";
import type { RecordingStatus } from "./recorder.ts";

// A research interview, as the research site (apps/research/client) hands
// it to the pages it shares with an employee's own: what the invitation
// allows, the recording, and the screens only it has.

export interface ResearchInvite {
  locale: InterviewLocale;
  expiresAt: number;
  /** Who they play, when the invite pins a persona: theirs to read, never told to the interviewer. */
  persona?: PersonaBrief | undefined;
  /** This stage keeps recordings: the choice to be recorded is offered. */
  recordingAvailable?: boolean | undefined;
  /**
   * Being recorded is a condition of this interview: their yes to it is
   * their yes to take part, and stopping it ends their taking part. False
   * for whoever agreed to an earlier notice, where recording stays optional.
   */
  recordingRequired?: boolean | undefined;
  /** They already accepted this notice, even if they left before starting. */
  participating?: boolean | undefined;
  /** The server holds their yes to recording, given with the current notice. */
  recordingConsent?: boolean | undefined;
  trainingAllowed?: boolean | undefined;
  /** Audio of this interview is kept already, from an earlier visit. */
  recorded?: boolean | undefined;
  recordingFull?: boolean | undefined;
  voiceLimitReached?: boolean | undefined;
  /** Only notices that originally offered separate erasure. */
  separateAudioDeletion?: boolean | undefined;
}

/**
 * Recording the conversation, as this visit holds it. Nothing is recorded
 * until the server keeps their yes (`chosen`), and only while `on`: from
 * the first press to stop, capture ends before the server is asked.
 */
export interface ResearchRecording {
  /** The choice is offered with the consent. */
  available: boolean;
  /** They stopped a recording this interview needs: their taking part is over, for good. */
  ended: boolean;
  /** The server keeps their yes to recording; theirs to undo. */
  chosen: boolean;
  /** Clips are captured and sent now. */
  on: boolean;
  /** Future training consent: granted on the current notice, withdrawable anytime. */
  training: "off" | "allowed" | "saving" | "failed" | "withdrawn";
  withdrawTraining: () => Promise<void>;
  removeLegacyAudio: () => Promise<void>;
  /** They agree to take part, recorded or not. */
  participate: (
    record: boolean,
    training: boolean
  ) => Promise<InterviewParticipation | Refused>;
  /** Stops recording here at once: the whole interview is being deleted. */
  halt: () => void;
  /** On their press: a recording that failed or was halted gets ready again. */
  retry: () => void;
}

export type RecordingHold =
  | "failed"
  | "unavailable"
  | "full"
  | "stale"
  | "unrecorded";

/** The screens and controls only a research interview has: the site's own. */
export interface ResearchScreens {
  /** What taking part means, and their yes to it. */
  Consent: ComponentType<{
    expiresAt: number;
    recordingAvailable: boolean;
    /** Being recorded is a condition of taking part (`ResearchInvite.recordingRequired`). */
    recordingRequired: boolean;
    onAgree: (record: boolean, training: boolean) => void;
    asking: boolean;
    refusal: string | null;
  }>;
  /** In place of the conversation, while it can't be recorded. */
  RecordingHeld: ComponentType<{
    hold: RecordingHold;
    recording: ResearchRecording;
    onRetry: () => void;
  }>;
  RecordingSign: ComponentType<{ recording: ResearchRecording }>;
  PauseInterview: ComponentType<{ onPause: () => void }>;
  Privacy: ComponentType;
}

/** A research interview: its invite, and what the host shows with the thanks once it is completed. */
export interface Research extends ResearchInvite {
  screens: ResearchScreens;
  canResume?: (() => Promise<boolean>) | undefined;
  /** A completed interview can show its results before a fresh voice agreement. */
  agreeToAdd?: (() => Promise<null>) | undefined;
  renderResults?: (() => ReactNode) | undefined;
  recording?: ResearchRecording | undefined;
}

export const ResearchContext = createContext<Research | null>(null);
export const useResearch = (): Research | null => use(ResearchContext);

const subscribeToRecorder = (listener: () => void): (() => void) =>
  interviewRecorder().subscribe(listener);
const statusOfRecorder = (): RecordingStatus => interviewRecorder().status();
export const useRecordingStatus = (): RecordingStatus =>
  useSyncExternalStore(subscribeToRecorder, statusOfRecorder);

/** Check before the press, so the press itself can start the microphone. */
export const useNextCall = () => {
  const research = useResearch();
  const status = useRecordingStatus();
  const check = research?.canResume;
  const waiting = status === "saving" || status === "recording";
  const [available, setAvailable] = useState<boolean | "failed" | null>(null);
  useEffect(() => {
    let current = true;
    const refresh = async () => {
      if (!check || waiting) {
        return;
      }
      let result: boolean | "failed";
      try {
        result = await check();
      } catch {
        result = "failed";
      }
      if (current) {
        setAvailable(result);
      }
    };
    void refresh();
    return () => {
      current = false;
    };
  }, [check, waiting]);
  if (
    research?.voiceLimitReached === true ||
    research?.recordingFull === true ||
    available === false
  ) {
    return "ended";
  }
  if (available === "failed") {
    return "failed";
  }
  return research && (waiting || (check && available === null))
    ? "waiting"
    : "ready";
};

export const recordingHold = (
  research: Research | null,
  status: RecordingStatus,
  told: boolean
): RecordingHold | null => {
  const recording = research?.recording;
  if (recording?.ended === true) {
    return null;
  }
  if (recording?.chosen !== true) {
    // Another tab may have agreed after this one opened the invitation.
    if (told && research?.recordingRequired === true) {
      return "stale";
    }
    return recording && research?.participating === true ? "unrecorded" : null;
  }
  if (!recording.available) {
    return "unavailable";
  }
  if (research?.recordingFull === true || status === "full") {
    return "full";
  }
  return !recording.on || status === "failed" ? "failed" : null;
};
