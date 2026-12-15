import { labNoticeFor } from "@grasp-os/shared/interview-lab";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import type {
  InterviewApi,
  InterviewParticipation,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { failureText } from "../error-words.ts";
import { TopError } from "../frame/top-error.tsx";
import { fromTheTop } from "../onboarding/field/poses.ts";
import { isRefused, leaveInterview, openInterview, reachLab } from "./api.ts";
import type { Refused } from "./api.ts";
import { Actions, Page, Words } from "./calm.tsx";
import { Frame } from "./frame.tsx";
import { holdSession, releaseInterview } from "./kept.ts";
import { stopLoop } from "./loop.ts";
import { hangUp } from "./mic.ts";
import { enterResearchVisit, InterviewPage } from "./page.tsx";
import {
  configureRecording,
  primeRecording,
  retryRecording,
} from "./research-audio.ts";
import { ResearchContext } from "./research.tsx";
import type { ResearchInvite, ResearchRecording } from "./research.tsx";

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

type LabPrivacyApi = Pick<InterviewApi, "withdraw" | "delete">;

/** Withdrawing and deleting remain available even when continuing isn't. */
const LabPrivacyChoices = ({
  api,
  agree,
  children,
}: {
  api: LabPrivacyApi;
  agree?: () => Promise<null>;
  children?: ReactElement;
}) => {
  const { t } = useLingui();
  const [done, setDone] = useState<"withdrawn" | "deleted" | "agreed" | null>(
    null
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const run = async (
    action: () => Promise<unknown>,
    then: "withdrawn" | "deleted" | "agreed"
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
  return (
    <Frame pose={fromTheTop} startOver={false}>
      <Page>
        {done === null ? (
          <>
            {agree ? (
              <Words
                title={t`Before you continue your interview`}
                line={t`ElevenLabs will process your voice in the United States and may keep transcript data there for up to 30 days. Grasp’s recordings stay in the EU. Your earlier choices still apply.`}
              />
            ) : (
              <Words
                title={t`Grasp closed this interview`}
                line={t`It can’t go on. You can still withdraw, so nothing you said is used from now on, or delete it with any recordings.`}
              />
            )}
            {failed === null ? null : <TopError>{failed}</TopError>}
            <Actions>
              {agree ? (
                <Button
                  size="lg"
                  disabled={busy}
                  onClick={() => {
                    void run(agree, "agreed");
                  }}
                >
                  {t`I agree and want to continue`}
                </Button>
              ) : null}
              {agree ? null : (
                <Button
                  disabled={busy}
                  onClick={() => {
                    void run(api.withdraw, "withdrawn");
                  }}
                  size="lg"
                  variant="outline"
                >
                  {t`Withdraw`}
                </Button>
              )}
              <Button
                disabled={busy}
                onClick={() => {
                  setAsking(true);
                }}
                size="lg"
                variant="destructive"
              >
                {agree
                  ? t`Withdraw and delete my interview`
                  : t`Delete my interview`}
              </Button>
            </Actions>
          </>
        ) : (
          <Words
            live
            title={
              done === "deleted"
                ? t`Your interview and any recordings have been deleted.`
                : t`You withdrew. Nothing you said is used from now on.`
            }
          />
        )}
      </Page>
      <AlertDialog onOpenChange={setAsking} open={asking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Delete your interview?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {t`Deleting your interview withdraws your consent and deletes your interview, feedback, measurements and any recordings. Backups may keep a copy for up to 30 days.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t`Keep my interview`}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                void run(api.delete, "deleted");
              }}
              variant="destructive"
            >
              {t`Delete it`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Frame>
  );
};

export const LabRevoked = ({ api }: { api: LabPrivacyApi }) => (
  <LabPrivacyChoices api={api} />
);

/** Keep the interview and its audio unmounted until the Worker accepts the agreement. */
export const LabVoiceConsent = ({
  api,
  agree,
  children,
}: {
  api: LabPrivacyApi;
  agree: (() => Promise<null>) | undefined;
  children: ReactElement;
}) =>
  agree ? (
    <LabPrivacyChoices api={api} agree={agree}>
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
    reachLab(api, inviteId, notice, discardVoice);
    const load = async (): Promise<void> => {
      const session = await openInterview();
      if (!current) {
        return;
      }
      if (!isRefused(session)) {
        // The pause on reopening saves before the voice loop starts.
        // Older typed sessions must already be in the supported mode.
        const { progress } = session;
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
  /** One clip, sent to the lab's private store (`configureRecording` says how it fails). */
  upload: (
    pass: string,
    id: string,
    at: number,
    wav: Blob,
    signal: AbortSignal
  ) => Promise<void>;
  /** Deletes every recording and ends the yes to recording; the interview stays. */
  remove: () => Promise<unknown>;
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

/**
 * The recording of this visit: off until the server holds their yes, and
 * off at once on their first press to stop, before the server is asked.
 * Where taking part needs it, their stop ends their taking part, and the
 * server keeps that: taking part under the same notice with no recording
 * is what it says on every later visit, and nothing resumes it.
 */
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
  const [stopping, setStopping] = useState(false);
  const [halted, setHalted] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // A stage that keeps no recordings records nothing, whatever was chosen before.
  const on = host !== undefined && available && chosen && !halted && !ended;
  // No teardown on a change: a retry's press primes the audio before the re-render, which must keep it.
  useEffect(() => {
    configureRecording(
      host !== undefined && on ? host.upload : null,
      required,
      recorded
    );
  }, [on, host, required, recorded]);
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
    required,
    ended,
    stopping,
    chosen,
    on,
    failed,
    training,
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
    remove: async () => {
      halt();
      if (required) {
        // The conversation stops on this press, as the recording does: the page holds it
        // while `stopping`, and the microphone goes now.
        setStopping(true);
        hangUp();
      }
      try {
        await host.remove();
        setChosen(false);
        setEnded(required);
        setFailed(null);
      } catch (error) {
        setFailed(failureText(error));
      }
    },
    halt,
    retry: () => {
      setHalted(false);
      setFailed(null);
      // Ready again before the press is over, not on the next render: a halted recording's
      // upload is set again here, which the effect then finds in place.
      if (available && chosen && !ended) {
        configureRecording(host.upload, required, recorded);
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
  languageChosen = false,
  participating = false,
  recordingAvailable = false,
  recordingRequired = false,
  recordingConsent = false,
  trainingAllowed = false,
  recorded = false,
  recordingHost,
}: ResearchInvite & {
  api: InterviewApi;
  inviteId: string;
  renderResults?: (() => ReactNode) | undefined;
  agreeToAdd?: (() => Promise<null>) | undefined;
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
        recording,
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
