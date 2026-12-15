import type { PersonaBrief } from "@grasp-os/shared/interview-lab";
import type { InterviewParticipation } from "@grasp-os/shared/interview-links";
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
  /** They agree to take part, recorded or not. */
  participate: (record: boolean) => Promise<InterviewParticipation | Refused>;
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
  dot: {
    display: "inline-flex",
    color: colors.destructive,
    [iconVars.size]: "10px",
  },
  // A phone keeps the dot alone, named by the button's label.
  label: { display: { default: "none", [media.sm]: "inline" } },
  gap: { display: "inline-flex", alignItems: "center", gap: space["2"] },
});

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
            {t`Grasp records both voices during the interview. Muting stops recording your microphone. Stephen’s voice is still recorded. The sound check, guide and pauses are excluded. Recordings are stored privately in the EU, heard only by Grasp researchers to check interview quality, never used to train AI and deleted by ${date}. You can stop recording and delete the recordings at any time and keep your interview.`}
          </FieldDescription>
        </FieldContent>
      </Field>
    </div>
  );
};

/**
 * The yes to being recorded where this interview needs it: unticked, and
 * taking part waits for it. Not wanting it is a fine answer: they don't
 * take part.
 */
const RecordConsent = ({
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
          <FieldLabel>{t`I agree that my conversation is recorded`}</FieldLabel>
          <FieldDescription>
            {t`This research records every interview, so you can only take part if you agree. Grasp records both voices during the interview. Muting stops recording your microphone. Stephen’s voice is still recorded. The sound check, guide and pauses are excluded. Recordings are stored privately in the EU, heard only by Grasp researchers to check interview quality, never used to train AI and deleted by ${date}.`}
          </FieldDescription>
        </FieldContent>
      </Field>
    </div>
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

/**
 * Keep the disclosure in step with the "benchmarked" notice (labNoticeFor),
 * and the research site's Privacy page in step with this. No voice requests
 * until they agree.
 * Taking part is limited to adults by choice of this research; the button
 * is their own statement of age, so ask for no birth date. Recording is a
 * second, separate yes: unticked, and offered only where it is kept. Someone
 * playing a guided role also reads what Stephen is told of it and that the
 * review's estimates of their play stay with researchers.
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
  onAgree: (record: boolean) => void;
  asking: boolean;
  refusal: string | null;
}) => {
  const { t } = useLingui();
  const date = formatDate(expiresAt);
  const [record, setRecord] = useState(false);
  // Only a guided role is reviewed for how it was played (labNoticeFor).
  const persona = useResearch()?.persona;
  const role = persona?.factGuides !== undefined;
  if (recordingRequired && !recordingAvailable) {
    return <RecordingUnavailable />;
  }
  return (
    <Page wide>
      <Words
        title={t`Help Grasp improve its AI interviewer`}
        line={t`For people aged 18 or older. Taking part is optional. Grasp uses what you share only for this research, never to train AI models.`}
      />
      <Text>
        {recordingRequired ? (
          <Trans>
            The interview is spoken and recorded, so you need a microphone.
            ElevenLabs processes your voice in real time in the United States.
            Mistral reviews the transcript. Both providers may keep transcript
            data for up to 30 days. Grasp stores recordings in the EU with
            Cloudflare. Cloudflare hosts this site and delivers your invitation
            email.
          </Trans>
        ) : null}
        {!recordingRequired && recordingAvailable ? (
          <Trans>
            The interview is spoken, so you need a microphone. ElevenLabs
            processes your voice in real time in the United States. Mistral
            reviews the transcript. Both providers may keep transcript data for
            up to 30 days. If you choose to be recorded below, Grasp stores the
            recordings in the EU with Cloudflare.
          </Trans>
        ) : null}
        {recordingAvailable ? null : (
          <Trans>
            The interview is spoken, so you need a microphone. ElevenLabs
            processes your voice in real time in the United States. Mistral
            reviews the transcript. Both providers may keep transcript data for
            up to 30 days. Grasp keeps no audio.
          </Trans>
        )}
      </Text>
      <Text>
        <Trans>
          Grasp researchers read your transcript, facts and feedback. For your
          latest visit Grasp also keeps your screen size category, speaking
          time, pauses, overlap, response delays and any microphone or
          connection problems; these measurements contain no audio. Nothing goes
          to your employer or to any company’s Grasp.
        </Trans>
      </Text>
      {persona === undefined ? (
        <Text>
          <Trans>
            You’ll talk about your own work, so ElevenLabs also receives your
            first name, role, team and company, for Stephen to ask about them.
          </Trans>
        </Text>
      ) : null}
      {role ? (
        <Text>
          <Trans>
            You’ll play a fictional person. Stephen is told only who they are
            and where they work, never their background or notes. After the
            interview, an AI review estimates whether your answers followed the
            role and its style, how each fact came up and whether Stephen’s
            notes match what you said. Only Grasp researchers see these
            estimates. They can be wrong and are never used to judge you.
          </Trans>
        </Text>
      ) : null}
      <Text>
        <Trans>
          Grasp keeps your interview, transcript and recordings until {date}, at
          most five years. Your contact details — your email address and invite
          details — are deleted within 30 days. Anything said in the interview,
          by you or Stephen, including your first name, job title, team or
          company, stays in the transcript until {date} or until you delete your
          interview. If you don’t agree, everything is deleted within 30 days.
        </Trans>
      </Text>
      <Text>
        <Trans>
          After {date}, Grasp keeps only anonymous statistics that can’t be
          linked to you: scores, your rating, review grades, how many facts were
          found and corrected, duration, conversation measurements, device type,
          language and the month you were invited, with no audio, transcript or
          personal details. Delete your interview before then, from your private
          link in this browser or by writing to info@joingrasp.com, and nothing
          is kept, not even these statistics. Backups may keep a copy for up to
          30 days after deletion.
        </Trans>
      </Text>
      {recordingRequired ? (
        <Text>
          <Trans>
            You can stop at any time. Stopping the recording ends your interview
            and deletes every recording, and no statistics are kept. Your
            transcript stays until you delete your interview, or until {date}.
          </Trans>
        </Text>
      ) : null}
      {recordingRequired ? (
        <RecordConsent
          date={date}
          disabled={asking}
          onRecord={setRecord}
          record={record}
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
            onAgree(recordingAvailable && record);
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
              ? t`This research records every interview, so stopping the recording ends your interview. The conversation stops now and Grasp deletes every recording. Your transcript stays until you delete your interview.`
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
