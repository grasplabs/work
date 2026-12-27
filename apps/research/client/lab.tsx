import { labNoticeFor } from "@grasp-os/shared/interview-lab";
import type { LabSession } from "@grasp-os/shared/interview-lab";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import type {
  InterviewApi,
  InterviewParticipation,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
import { Button } from "@grasp-os/ui/components/button";
import { failureText } from "@grasp-os/web/error-words";
import { TopError } from "@grasp-os/web/frame/top-error";
import {
  isRefused,
  leaveInterview,
  openInterview,
  reachLab,
} from "@grasp-os/web/interview/api";
import type { Refused } from "@grasp-os/web/interview/api";
import { Actions, Page, Words } from "@grasp-os/web/interview/calm";
import { DeleteInterview } from "@grasp-os/web/interview/closed";
import { Frame } from "@grasp-os/web/interview/frame";
import { holdSession, releaseInterview } from "@grasp-os/web/interview/kept";
import { stopLoop } from "@grasp-os/web/interview/loop";
import { hangUp } from "@grasp-os/web/interview/mic";
import {
  AfterVoiceStops,
  enterResearchVisit,
  InterviewPage,
} from "@grasp-os/web/interview/page";
import { ResearchContext } from "@grasp-os/web/interview/research";
import type {
  ResearchInvite,
  ResearchRecording,
} from "@grasp-os/web/interview/research";
import { fromTheTop } from "@grasp-os/web/onboarding/field/poses";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { metrics as measures, restoreResearchMetrics } from "./metrics.ts";
import {
  configureRecording,
  primeRecording,
  recorder,
  retryRecording,
} from "./recorder.ts";
import { researchScreens } from "./screens.tsx";

/**
 * Claiming a private link requires an explicit press, even on a first
 * visit. `failed` says why the last press didn't open it: the link was
 * refused (`refused`), or the site wasn't reached (`offline`).
 */
export const LabWelcome = ({
  onOpen,
  busy,
  failed,
}: {
  onOpen: () => void;
  busy: boolean;
  failed: "refused" | "offline" | null;
}) => {
  const { t } = useLingui();
  return (
    <Frame pose={fromTheTop} startOver={false}>
      <Page>
        <Words
          title={t`Your interview with Stephen`}
          line={t`Open this private link on the device and in the browser you’ll use for the interview. ElevenLabs processes your voice in real time in the United States. Grasp stores any recordings in the EU with Cloudflare.`}
        />
        {failed === "refused" ? (
          <TopError>{t`This link may be invalid, expired or already opened in another browser. Try the original link in the browser you first used. To withdraw without access, contact info@joingrasp.com.`}</TopError>
        ) : null}
        {failed === "offline" ? (
          <TopError>{t`Your interview couldn’t be opened. Check your connection and try again.`}</TopError>
        ) : null}
        <Actions>
          <Button size="lg" disabled={busy} onClick={onOpen}>
            {busy ? t`Opening your conversation…` : t`Open interview`}
          </Button>
        </Actions>
      </Page>
    </Frame>
  );
};

export const LabEndedElsewhere = () => {
  const { t } = useLingui();
  return (
    <Frame pose={fromTheTop} startOver={false}>
      <AfterVoiceStops>
        <Page>
          <Words live title={t`You stopped taking part`} />
        </Page>
      </AfterVoiceStops>
    </Frame>
  );
};

type LabPrivacyApi = Pick<InterviewApi, "delete">;

/** Deletion always requires confirmation, even when the link can no longer resume. */
const LabPrivacyChoices = ({
  api,
  agree,
  removeLegacyAudio,
  children,
}: {
  api: LabPrivacyApi;
  agree?: () => Promise<null>;
  removeLegacyAudio?: (() => Promise<unknown>) | undefined;
  children?: ReactElement;
}) => {
  const { t } = useLingui();
  const [done, setDone] = useState<"audio" | "deleted" | "agreed" | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const run = async (
    action: () => Promise<unknown>,
    then: "deleted" | "agreed"
  ) => {
    setBusy(true);
    setFailed(null);
    try {
      await action();
      setDone(then);
    } catch (error) {
      setFailed(
        then === "agreed" && !interviewErrors.codeOf(error)
          ? t`We couldn’t save your agreement. Check your connection and try again.`
          : failureText(error)
      );
    }
    setBusy(false);
  };
  if (done === "agreed") {
    return children;
  }
  const removeAudio =
    removeLegacyAudio && done === null
      ? async () => {
          await removeLegacyAudio();
          setDone("audio");
          setFailed(null);
        }
      : undefined;
  return (
    <Frame pose={fromTheTop} startOver={false}>
      <Page>
        {done === "deleted" ? (
          <Words
            live
            title={t`Your interview and any recordings have been deleted.`}
          />
        ) : (
          <>
            {agree && done === null ? (
              <Words
                title={t`Before you continue your interview`}
                line={t`ElevenLabs will process your voice in the United States and may keep transcript data there for up to 30 days. Grasp’s recordings stay in the EU. Your earlier choices still apply.`}
              />
            ) : (
              <Words
                title={
                  done === "audio"
                    ? t`You stopped taking part`
                    : t`Grasp closed this interview`
                }
                line={
                  done === "audio"
                    ? t`The audio has been deleted. You can still delete your transcript and the rest of the interview.`
                    : t`You can still delete this interview, including the transcript and any recordings.`
                }
              />
            )}
            {failed === null ? null : <TopError>{failed}</TopError>}
            <Actions>
              {agree && done === null ? (
                <Button
                  disabled={busy}
                  onClick={() => {
                    void run(agree, "agreed");
                  }}
                  size="lg"
                >
                  {t`I agree and want to continue`}
                </Button>
              ) : null}
              <DeleteInterview
                inline
                privacy={{ busy, removeLegacyAudio: removeAudio }}
                onDelete={() => {
                  void run(api.delete, "deleted");
                }}
              />
            </Actions>
          </>
        )}
      </Page>
    </Frame>
  );
};

export const LabRevoked = ({
  api,
  removeLegacyAudio,
}: {
  api: LabPrivacyApi;
  removeLegacyAudio?: (() => Promise<unknown>) | undefined;
}) => <LabPrivacyChoices api={api} removeLegacyAudio={removeLegacyAudio} />;

/** Keep the interview and its audio unmounted until the Worker accepts the agreement. */
export const LabVoiceConsent = ({
  api,
  agree,
  removeLegacyAudio,
  children,
}: {
  api: LabPrivacyApi;
  agree: (() => Promise<null>) | undefined;
  removeLegacyAudio?: (() => Promise<unknown>) | undefined;
  children: ReactElement;
}) =>
  agree ? (
    <LabPrivacyChoices
      api={api}
      agree={agree}
      removeLegacyAudio={removeLegacyAudio}
    >
      {children}
    </LabPrivacyChoices>
  ) : (
    children
  );

/** The bootstrap has already exchanged the private link for this browser's session. */
const Participant = ({
  api,
  inviteId,
  notice,
  languageChosen,
  discardVoice,
  retry,
}: {
  api: InterviewApi;
  inviteId: string;
  notice: number;
  languageChosen: boolean;
  discardVoice: LabRecordingHost["discardVoice"] | undefined;
  retry: () => void;
}) => {
  const { t } = useLingui();
  const [opened, setOpened] = useState<InterviewSession | Refused | null>(null);
  useEffect(() => {
    let current = true;
    enterResearchVisit(api, languageChosen);
    reachLab({
      lab: api,
      inviteId,
      notice,
      discardVoice,
      recorder,
      metrics: measures,
    });
    const load = async (): Promise<void> => {
      const session = await openInterview();
      if (!current) {
        return;
      }
      if (!isRefused(session)) {
        // The pause on reopening saves before the voice loop starts.
        // Older typed sessions must already be in the supported mode.
        const { progress, metrics }: LabSession = session;
        restoreResearchMetrics(metrics);
        holdSession({
          ...session,
          progress:
            progress?.mode === "type"
              ? { ...progress, mode: "talk" }
              : progress,
        });
      }
      setOpened(session);
    };
    void load();
    return () => {
      current = false;
      stopLoop({ keep: false });
      releaseInterview();
      leaveInterview();
    };
  }, [api, inviteId, languageChosen, notice, discardVoice]);
  if (opened !== null && !isRefused(opened)) {
    return <InterviewPage session={opened} />;
  }
  return (
    <Frame pose={fromTheTop} startOver={false}>
      <Page>
        {opened === null ? (
          <Words live title={t`Opening your conversation…`} />
        ) : (
          <>
            <Words live title={t`This interview can't be opened`} />
            <TopError>{opened.message}</TopError>
            <Actions>
              <Button variant="outline" onClick={retry}>{t`Try again`}</Button>
            </Actions>
          </>
        )}
      </Page>
    </Frame>
  );
};

/** The host stores the agreement and clips and handles withdrawals. Keep it one object for the visit. */
export interface LabRecordingHost {
  /** Send the permissions explicitly with the notice the participant saw. */
  participate: (
    notice: number,
    record: boolean,
    training?: boolean
  ) => Promise<InterviewParticipation>;
  withdrawTraining: () => Promise<null>;
  removeLegacyAudio: () => Promise<unknown>;
  /** One clip, sent to the lab's private store (`configureRecording` says how it fails). */
  upload: (
    pass: string,
    id: string,
    at: number,
    wav: Blob,
    signal: AbortSignal
  ) => Promise<void>;
  /**
   * The call on `pass` was with someone else than the participant: deletes
   * its clips only, and takes no more of it (`discardVoice` in api.ts).
   */
  discardVoice: (pass: string) => Promise<unknown>;
}

/** What the server says of their recording as the visit opens. */
interface RecordingTerms {
  available: boolean;
  required: boolean;
  /** They took part under the notice as it is now. */
  participating: boolean;
  consent: boolean;
  trainingAllowed: boolean;
  /** Audio of an earlier visit is kept. */
  recorded: boolean;
}

/** Earlier participants who stopped recording can still delete their transcript. */
const useRecording = (
  host: LabRecordingHost | undefined,
  {
    available,
    required,
    participating,
    consent,
    recorded,
    trainingAllowed,
  }: RecordingTerms,
  notice: number
): ResearchRecording | undefined => {
  const [training, setTraining] = useState<ResearchRecording["training"]>(
    trainingAllowed ? "allowed" : "off"
  );
  const [chosen, setChosen] = useState(consent);
  const [ended, setEnded] = useState(required && participating && !consent);
  const [halted, setHalted] = useState(false);
  // A stage that keeps no recordings records nothing, whatever was chosen before.
  const on = host !== undefined && available && chosen && !halted && !ended;
  // No teardown on a change: a retry's press primes the audio before the re-render, which must keep it.
  useEffect(() => {
    configureRecording(
      host !== undefined && on ? host.upload : null,
      chosen,
      recorded
    );
  }, [on, host, chosen, recorded]);
  useEffect(
    () => () => {
      configureRecording(null);
    },
    []
  );
  if (host === undefined) {
    return undefined;
  }
  const halt = (): void => {
    configureRecording(null);
    setHalted(true);
  };
  return {
    available,
    ended,
    chosen,
    on,
    training,
    removeLegacyAudio: async () => {
      await host.removeLegacyAudio();
      halt();
      hangUp();
      setChosen(false);
      setEnded(true);
    },
    withdrawTraining: async () => {
      setTraining("saving");
      try {
        await host.withdrawTraining();
        setTraining("withdrawn");
      } catch {
        setTraining("failed");
      }
    },
    participate: async (record, allowTraining) => {
      try {
        const trainingAgreed = required && record && allowTraining;
        const answer = await host.participate(notice, record, trainingAgreed);
        setTraining(trainingAgreed ? "allowed" : "off");
        setChosen(record);
        setHalted(false);
        return answer;
      } catch (error) {
        return {
          refused: true,
          why: "refused",
          code: null,
          message: failureText(error),
        };
      }
    },
    halt,
    retry: () => {
      setHalted(false);
      // Ready again before the press is over, not on the next render: a halted recording's
      // upload is set again here, which the effect then finds in place.
      if (available && chosen && !ended) {
        configureRecording(host.upload, chosen, recorded);
      }
      retryRecording();
      // On their press, so the browser lets its audio run.
      primeRecording();
    },
  };
};

/**
 * A research interview, once its link is claimed in this browser: the persona the invite pins,
 * when it does, and what the host shows with the thanks once it is completed (`renderResults`).
 */
export const LabInterview = ({
  api,
  inviteId,
  locale,
  expiresAt,
  persona,
  renderResults,
  agreeToAdd,
  canResume,
  languageChosen = false,
  participating = false,
  recordingAvailable = false,
  recordingRequired = false,
  recordingConsent = false,
  trainingAllowed = false,
  recorded = false,
  recordingFull = false,
  voiceLimitReached = false,
  separateAudioDeletion = false,
  recordingHost,
}: ResearchInvite & {
  api: InterviewApi;
  inviteId: string;
  renderResults?: (() => ReactNode) | undefined;
  agreeToAdd?: (() => Promise<null>) | undefined;
  canResume?: (() => Promise<boolean>) | undefined;
  /** They just picked a language while setting up this invitation. */
  languageChosen?: boolean;
  /** Without one, nothing is recorded or offered. */
  recordingHost?: LabRecordingHost | undefined;
}) => {
  const [attempt, setAttempt] = useState(0);
  const [agreedToAdd, setAgreedToAdd] = useState(false);
  // Only someone yet to agree reads a notice: the current one.
  const notice = labNoticeFor(
    persona,
    recordingRequired ? "benchmarked" : "optional"
  );
  const recording = useRecording(
    recordingHost,
    {
      available: recordingAvailable,
      required: recordingRequired,
      participating,
      consent: recordingConsent,
      trainingAllowed,
      recorded,
    },
    notice
  );
  return (
    <ResearchContext
      value={{
        locale,
        expiresAt,
        persona,
        renderResults,
        canResume,
        agreeToAdd:
          agreeToAdd && !agreedToAdd
            ? async () => {
                await agreeToAdd();
                setAgreedToAdd(true);
                return null;
              }
            : undefined,
        participating,
        recordingAvailable,
        recordingRequired,
        recordingConsent,
        recordingFull,
        voiceLimitReached,
        separateAudioDeletion,
        recording,
        screens: researchScreens,
      }}
    >
      <Participant
        key={attempt}
        api={api}
        inviteId={inviteId}
        notice={notice}
        languageChosen={languageChosen}
        discardVoice={recordingHost?.discardVoice}
        retry={() => {
          setAttempt((previous) => previous + 1);
        }}
      />
    </ResearchContext>
  );
};
