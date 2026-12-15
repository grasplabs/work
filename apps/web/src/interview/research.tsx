import type { PersonaBrief } from "@grasp-os/shared/interview-lab";
import type { InterviewParticipation } from "@grasp-os/shared/interview-links";
import {
  interviewLabHost,
  legacyInterviewHost,
  stages,
} from "@grasp-os/shared/names";
import type { InterviewLocale } from "@grasp-os/shared/onboarding";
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
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { CircleAlertIcon, CircleIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createContext, use, useState } from "react";
import type { ReactNode } from "react";

import { formatDate } from "../format.ts";
import { TopError } from "../frame/top-error.tsx";
import type { Refused } from "./api.ts";
import { Actions, Page, Quiet, Words } from "./calm.tsx";
import { tool } from "./frame.tsx";
import { useRecordingStatus } from "./research-audio.ts";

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
}

/**
 * Recording the conversation, as this visit holds it. Nothing is recorded
 * until the server keeps their yes (`chosen`), and only while `on`: from
 * the first press to stop, capture ends before the server is asked.
 */
export interface ResearchRecording {
  /** The choice is offered with the consent. */
  available: boolean;
  /** Taking part means being recorded (`ResearchInvite.recordingRequired`). */
  required: boolean;
  /** They stopped a recording this interview needs: their taking part is over, for good. */
  ended: boolean;
  /** Their press to stop a recording this interview needs, until the server ends it. */
  stopping: boolean;
  /** The server keeps their yes to recording; theirs to undo. */
  chosen: boolean;
  /** Clips are captured and sent now. */
  on: boolean;
  /** Why deleting the recordings didn't work, when it didn't. */
  failed: string | null;
  /** Only a separate opt-in allows future training. */
  training: "off" | "allowed" | "saving" | "failed" | "withdrawn";
  withdrawTraining: () => Promise<void>;
  /** They agree to take part, recorded or not. */
  participate: (
    record: boolean,
    training: boolean
  ) => Promise<InterviewParticipation | Refused>;
  /** Stops recording at once, then deletes every recording; the interview stays. */
  remove: () => Promise<void>;
  /** Stops recording here at once: the whole interview is being deleted. */
  halt: () => void;
  /** On their press: a recording that failed or was halted gets ready again. */
  retry: () => void;
}

/** A research interview: its invite, and what the host shows with the thanks once it is completed. */
export interface Research extends ResearchInvite {
  /** A completed interview can show its results before a fresh voice agreement. */
  agreeToAdd?: (() => Promise<null>) | undefined;
  renderResults?: (() => ReactNode) | undefined;
  recording?: ResearchRecording | undefined;
}

export const ResearchContext = createContext<Research | null>(null);
export const useResearch = (): Research | null => use(ResearchContext);

const styles = stylex.create({
  // The choice reads as a form row, from the start, in the centred column.
  choice: { textAlign: "start" },
  choices: { display: "grid", gap: space["5"] },
  copy: { display: "grid", gap: space["3"], textAlign: "start" },
  dot: {
    display: "inline-flex",
    color: colors.destructive,
    [iconVars.size]: "10px",
  },
  // A phone keeps the dot alone, named by the button's label.
  label: { display: { default: "none", [media.sm]: "inline" } },
  gap: { display: "inline-flex", alignItems: "center", gap: space["2"] },
});

const privacyPath = "/privacy";

/**
 * Where the research privacy page lives for this host. Legacy private-link
 * hosts (`interviews.*`) serve issued links only, so they point to their
 * stage's research site (`research.*`).
 */
const privacyHref = (origin: string): string => {
  const stage = stages.find(
    (each) => origin === `https://${legacyInterviewHost(each)}`
  );
  return stage === undefined
    ? privacyPath
    : `https://${interviewLabHost(stage)}${privacyPath}`;
};

/** The optional, unticked choice to be recorded: separate from taking part. */
const RecordChoice = ({
  date,
  record,
  onRecord,
  disabled,
}: {
  date: string;
  record: boolean;
  onRecord: (record: boolean) => void;
  disabled: boolean;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.choice)}>
      <Field orientation="horizontal">
        <Checkbox
          checked={record}
          disabled={disabled}
          onCheckedChange={(checked) => {
            onRecord(checked === true);
          }}
        />
        <FieldContent>
          <FieldLabel>{t`Also record my conversation (optional)`}</FieldLabel>
          <FieldDescription>
            {t`Grasp records both voices during the interview, excluding the sound check and pauses. Muting stops your microphone, not Stephen’s voice. Kept until ${date}, never for AI training.`}
          </FieldDescription>
        </FieldContent>
      </Field>
    </div>
  );
};

/** Recording and training are two independent choices on the current notice. */
const AudioConsent = ({
  record,
  training,
  onRecord,
  onTraining,
  disabled,
}: {
  record: boolean;
  training: boolean;
  onRecord: (record: boolean) => void;
  onTraining: (training: boolean) => void;
  disabled: boolean;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.choice, styles.choices)}>
      <Field orientation="horizontal">
        <Checkbox
          required
          checked={record}
          disabled={disabled}
          onCheckedChange={(checked) => {
            onRecord(checked === true);
          }}
        />
        <FieldContent>
          <FieldLabel>{t`I agree to audio recording (required)`}</FieldLabel>
          <FieldDescription>
            {t`Grasp records both voices during the interview, excluding the sound check and pauses. Muting stops your microphone, not Stephen’s voice.`}
          </FieldDescription>
        </FieldContent>
      </Field>
      <Field orientation="horizontal">
        <Checkbox
          checked={training}
          disabled={disabled}
          onCheckedChange={(checked) => {
            onTraining(checked === true);
          }}
        />
        <FieldContent>
          <FieldLabel>{t`Allow Grasp to use my audio to train Stephen (optional)`}</FieldLabel>
          <FieldDescription>
            {t`Only Grasp can use the audio for this. You can stop future training through your private link and still take part.`}
          </FieldDescription>
        </FieldContent>
      </Field>
    </div>
  );
};

export const TrainingWithdrawal = () => {
  const { t } = useLingui();
  const recording = useResearch()?.recording;
  if (!recording || recording.training === "off" || recording.ended) {
    return null;
  }
  const state = recording.training;
  return (
    <>
      {state === "withdrawn" && (
        <output>{t`Audio excluded from future training`}</output>
      )}
      {state === "failed" && (
        <TopError>{t`We couldn’t confirm your choice. Select “Stop audio training” to try again.`}</TopError>
      )}
      {state !== "withdrawn" && (
        <Button
          size={tool.select}
          variant="outline"
          disabled={state === "saving"}
          tooltip={t`Prevent future training with your audio. Your interview and recording stay unchanged.`}
          onClick={() => {
            void recording.withdrawTraining();
          }}
        >
          {state === "saving" ? t`Saving…` : t`Stop audio training`}
        </Button>
      )}
    </>
  );
};

/** A research interview that needs recording, where recording can't be kept now: nothing to agree to. */
const RecordingUnavailable = () => {
  const { t } = useLingui();
  return (
    <Page>
      <Words
        title={t`This interview isn’t available right now`}
        line={t`This research records every interview, and recording isn’t available at the moment. Nothing was recorded. Open your link again later, or write to info@joingrasp.com.`}
      />
    </Page>
  );
};

/** Paragraph 1: who handles the interview, tailored to own work vs fictional role. */
const OverviewParagraph = ({
  ownWork,
  guidedRole,
}: {
  ownWork: boolean;
  guidedRole: boolean;
}) => {
  if (ownWork) {
    return (
      <Text>
        <Trans>
          Taking part is voluntary (18+). Grasp staff review your interview to
          improve Stephen, never sharing it with your employer. ElevenLabs
          processes your live voice in the US with your first name, role, team
          and company. Mistral reviews the transcript in the EU, and both may
          keep transcripts up to 30 days.
        </Trans>
      </Text>
    );
  }
  if (guidedRole) {
    return (
      <Text>
        <Trans>
          Taking part is voluntary (18+). Grasp staff review your interview to
          improve Stephen, never sharing it with your employer. ElevenLabs
          processes your live voice in the US, Mistral reviews the transcript in
          the EU, and both may keep transcripts up to 30 days. For this
          fictional role, only Grasp staff see AI estimates of how you played
          it, never to judge you.
        </Trans>
      </Text>
    );
  }
  return (
    <Text>
      <Trans>
        Taking part is voluntary (18+). Grasp staff review your interview to
        improve Stephen, never sharing it with your employer. ElevenLabs
        processes your live voice in the US, Mistral reviews the transcript in
        the EU, and both may keep transcripts up to 30 days.
      </Trans>
    </Text>
  );
};

/** Paragraph 2: storage, retention until the exact date, anonymous stats and AI training. */
const StorageParagraph = ({
  date,
  recordingAvailable,
  recordingRequired,
}: {
  date: string;
  recordingAvailable: boolean;
  recordingRequired: boolean;
}) => {
  if (recordingRequired) {
    return (
      <Text>
        <Trans>
          Grasp stores recordings in the EU. We keep your interview and
          recording for up to 5 years, until {date}. After that, only anonymous
          statistics remain. Training Stephen with your audio is optional.
        </Trans>
      </Text>
    );
  }
  if (recordingAvailable) {
    return (
      <Text>
        <Trans>
          If you allow recording below, Grasp stores it in the EU. We keep your
          interview until {date} (up to 5 years), with only anonymous statistics
          kept afterward, and never train AI on it.
        </Trans>
      </Text>
    );
  }
  return (
    <Text>
      <Trans>
        Grasp keeps no audio and never trains AI on your interview. We keep your
        interview until {date} (up to 5 years), with only anonymous statistics
        kept afterward.
      </Trans>
    </Text>
  );
};

/** Paragraph 3: private-link control, stopping vs deleting consequences, and privacy page link. */
const ControlParagraph = ({
  date,
  privacy,
  recordingAvailable,
  recordingRequired,
}: {
  date: string;
  privacy: string;
  recordingAvailable: boolean;
  recordingRequired: boolean;
}) => {
  if (recordingRequired) {
    return (
      <Text>
        <Trans>
          Use your private link to stop recording or delete the interview.
          Stopping ends the interview and erases the audio. The transcript stays
          until {date} unless you delete the interview. Neither option leaves
          statistics. See our{" "}
          <Link
            href={privacy}
            rel="noopener noreferrer"
            target="_blank"
            variant="underline"
          >
            privacy page
          </Link>
          .
        </Trans>
      </Text>
    );
  }
  if (recordingAvailable) {
    return (
      <Text>
        <Trans>
          Use your private link anytime to stop recording and delete the audio
          while keeping your interview, or delete your whole interview with no
          statistics kept. Read our{" "}
          <Link
            href={privacy}
            rel="noopener noreferrer"
            target="_blank"
            variant="underline"
          >
            privacy page
          </Link>
          .
        </Trans>
      </Text>
    );
  }
  return (
    <Text>
      <Trans>
        Use your private link anytime to delete your interview. We keep no
        statistics if you do. Read our{" "}
        <Link
          href={privacy}
          rel="noopener noreferrer"
          target="_blank"
          variant="underline"
        >
          privacy page
        </Link>
        .
      </Trans>
    </Text>
  );
};

/**
 * Keep the disclosure in step with the "benchmarked" notice (labNoticeFor),
 * and the research site's Privacy page in step with this. No voice requests
 * until they agree.
 * Taking part is limited to adults by choice of this research; the button
 * is their own statement of age, so ask for no birth date. Recording is a
 * second, separate yes: unticked, and offered only where it is kept. Someone
 * playing a guided role also reads that the review's estimates of their play
 * stay with researchers.
 */
export const ResearchConsent = ({
  expiresAt,
  recordingAvailable,
  recordingRequired,
  onAgree,
  asking,
  refusal,
}: {
  expiresAt: number;
  recordingAvailable: boolean;
  /** Being recorded is a condition of taking part (`ResearchInvite.recordingRequired`). */
  recordingRequired: boolean;
  onAgree: (record: boolean, training: boolean) => void;
  asking: boolean;
  refusal: string | null;
}) => {
  const { t } = useLingui();
  const date = formatDate(expiresAt);
  const privacy = privacyHref(window.location.origin);
  const [training, setTraining] = useState(false);
  const [record, setRecord] = useState(false);
  // Only a guided role is reviewed for how it was played (labNoticeFor).
  const persona = useResearch()?.persona;
  const role = persona?.factGuides !== undefined;
  if (recordingRequired && !recordingAvailable) {
    return <RecordingUnavailable />;
  }
  return (
    <Page wide>
      <Words title={t`Help Grasp improve Stephen`} />
      <div {...stylex.props(styles.copy)}>
        <OverviewParagraph guidedRole={role} ownWork={persona === undefined} />
        <StorageParagraph
          date={date}
          recordingAvailable={recordingAvailable}
          recordingRequired={recordingRequired}
        />
        <ControlParagraph
          date={date}
          privacy={privacy}
          recordingAvailable={recordingAvailable}
          recordingRequired={recordingRequired}
        />
      </div>
      {recordingRequired ? (
        <AudioConsent
          disabled={asking}
          onRecord={setRecord}
          onTraining={setTraining}
          record={record}
          training={training}
        />
      ) : null}
      {!recordingRequired && recordingAvailable ? (
        <RecordChoice
          date={date}
          disabled={asking}
          onRecord={setRecord}
          record={record}
        />
      ) : null}
      <Actions>
        <TopError>{refusal}</TopError>
        <Button
          // Where recording is a condition, taking part waits for its own yes.
          disabled={asking || (recordingRequired && !record)}
          onClick={() => {
            onAgree(
              recordingAvailable && record,
              recordingRequired && training
            );
          }}
          size="lg"
        >{t`I’m 18 or older and agree to take part`}</Button>
      </Actions>
    </Page>
  );
};

/**
 * Asks before recording stops and its recordings are deleted. Where the
 * interview needs recording, stopping it ends their taking part; otherwise
 * the interview stays and goes on.
 */
export const StopRecording = ({
  open,
  required,
  onOpenChange,
  onStop,
}: {
  open: boolean;
  required: boolean;
  onOpenChange: (open: boolean) => void;
  onStop: () => void;
}) => {
  const { t } = useLingui();
  return (
    <AlertDialog onOpenChange={onOpenChange} open={open}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {required ? t`Stop taking part?` : t`Stop recording?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {required
              ? t`This research records every interview, so stopping the recording ends your interview. The conversation stops now and Grasp deletes every recording. Your transcript stays until the interview expires or you delete it sooner.`
              : t`Recording stops now and Grasp deletes every recording of this interview. Your interview stays, and you can go on talking.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t`Keep recording`}</AlertDialogCancel>
          <AlertDialogAction onClick={onStop} variant="destructive">
            {required
              ? t`Stop and end interview`
              : t`Stop and delete recordings`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/**
 * In the header while their voice is recorded: a red dot, with its word
 * from a tablet up, and a press away from stopping it. Shown only while
 * clips are taken, sent or failed, so it never claims a recording that
 * isn't made.
 */
export const RecordingSign = ({
  recording,
}: {
  recording: ResearchRecording;
}) => {
  const { t } = useLingui();
  const status = useRecordingStatus();
  const [asking, setAsking] = useState(false);
  if (
    !recording.on ||
    (status !== "recording" && status !== "saving" && status !== "failed")
  ) {
    return null;
  }
  const failed = status === "failed";
  const label = failed ? t`Recording failed` : t`Recording`;
  return (
    <>
      <Button
        aria-label={label}
        onClick={() => {
          setAsking(true);
        }}
        size={tool.select}
        tooltip={t`Stop recording`}
        variant="ghost"
      >
        <span {...stylex.props(styles.gap)}>
          <span {...stylex.props(!failed && styles.dot)}>
            <Icon icon={failed ? CircleAlertIcon : CircleIcon} />
          </span>
          <span {...stylex.props(styles.label)}>{label}</span>
        </span>
      </Button>
      <StopRecording
        onOpenChange={setAsking}
        onStop={() => {
          void recording.remove();
        }}
        open={asking}
        required={recording.required}
      />
    </>
  );
};

/**
 * Why an interview that needs recording is held: the recording failed or
 * was halted (`failed`), it can't be kept here now (`unavailable`), or
 * their stop is on its way to the server (`stopping`).
 */
export type RecordingHold = "failed" | "unavailable" | "stopping";

/**
 * Whether an interview that needs recording must hold still now: never
 * talking unrecorded. Only once they agreed to it, and while their taking
 * part hasn't ended.
 */
export const recordingHold = (
  recording: ResearchRecording | undefined,
  status: ReturnType<typeof useRecordingStatus>
): RecordingHold | null => {
  if (recording?.required !== true || !recording.chosen || recording.ended) {
    return null;
  }
  if (recording.stopping) {
    return "stopping";
  }
  if (!recording.available) {
    return "unavailable";
  }
  return !recording.on || status === "failed" ? "failed" : null;
};

/**
 * The conversation is held because the recording it needs isn't made: say
 * so, and let them try again on a press (which is what lets audio run in
 * a browser) or stop taking part.
 */
export const RecordingHeld = ({
  hold,
  recording,
  onRetry,
}: {
  hold: RecordingHold;
  recording: ResearchRecording;
  /** After the recording is ready again: the conversation goes on from this press. */
  onRetry: () => void;
}) => {
  const { t } = useLingui();
  const [asking, setAsking] = useState(false);
  if (hold === "stopping") {
    return (
      <Page>
        <Words
          live
          title={
            recording.failed === null
              ? t`Ending your interview…`
              : t`Your interview couldn’t be ended`
          }
        />
        {recording.failed === null ? null : (
          <Actions>
            <Button
              onClick={() => {
                void recording.remove();
              }}
              size="lg"
            >{t`Try again`}</Button>
          </Actions>
        )}
      </Page>
    );
  }
  return (
    <Page>
      <Words
        live
        title={
          hold === "unavailable"
            ? t`Recording isn’t available right now`
            : t`Recording stopped working`
        }
        line={
          hold === "unavailable"
            ? t`This research records every interview, so the interview is paused. Open your link again later to go on.`
            : t`This research records every interview, so the interview is paused. Nothing you say now is heard or kept. Try again to go on recording.`
        }
      />
      <Actions>
        {hold === "failed" ? (
          <Button
            onClick={() => {
              recording.retry();
              onRetry();
            }}
            size="lg"
          >{t`Try again`}</Button>
        ) : null}
        <Quiet>
          <Button
            onClick={() => {
              setAsking(true);
            }}
            variant="link"
          >{t`Stop taking part`}</Button>
        </Quiet>
      </Actions>
      <StopRecording
        onOpenChange={setAsking}
        onStop={() => {
          void recording.remove();
        }}
        open={asking}
        required
      />
    </Page>
  );
};
