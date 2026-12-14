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

import { formatDateTime } from "../format.ts";
import { TopError } from "../frame/top-error.tsx";
import type { Refused } from "./api.ts";
import { Actions, Page, Words } from "./calm.tsx";
import { tool } from "./frame.tsx";
import { useRecordingStatus } from "./research-audio.ts";

export interface ResearchInvite {
  locale: InterviewLocale;
  expiresAt: number;
  /** Who they play, when the invite pins a persona: theirs to read, never told to the interviewer. */
  persona?: PersonaBrief | undefined;
  /** This stage keeps recordings: the choice to be recorded is offered. */
  recordingAvailable?: boolean | undefined;
  /** They already accepted this notice, even if they left before starting. */
  participating?: boolean | undefined;
  /** The server holds their yes to recording, given with the current notice. */
  recordingConsent?: boolean | undefined;
}

/**
 * Recording the conversation, as this visit holds it. Nothing is recorded
 * until the server keeps their yes (`chosen`), and only while `on`: from
 * the first press to stop, capture ends before the server is asked.
 */
export interface ResearchRecording {
  /** The choice is offered with the consent. */
  available: boolean;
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
}

/** A research interview: its invite, and what the host shows with the thanks once it is completed. */
export interface Research extends ResearchInvite {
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
 * Keep the disclosure in step with labNotice, and the research site's
 * Privacy page in step with this. No voice requests until they agree.
 * Taking part is limited to adults by choice of this research; the button
 * is their own statement of age, so ask for no birth date. Recording is a
 * second, separate yes: unticked, and offered only where it is kept. Someone
 * playing a guided role also reads what Stephen is told of it and that the
 * review's estimates of their play stay with researchers.
 */
export const ResearchConsent = ({
  expiresAt,
  recordingAvailable,
  onAgree,
  asking,
  refusal,
}: {
  expiresAt: number;
  recordingAvailable: boolean;
  onAgree: (record: boolean) => void;
  asking: boolean;
  refusal: string | null;
}) => {
  const { t } = useLingui();
  const date = formatDateTime(expiresAt);
  const [record, setRecord] = useState(false);
  // Only a guided role is reviewed for how it was played (labNoticeFor).
  const role = useResearch()?.persona?.factGuides !== undefined;
  return (
    <Page wide>
      <Words
        title={t`Help Grasp improve its AI interviewer`}
        line={t`For people aged 18 or older. Taking part is optional. Grasp uses what you share only for this research, never to train AI models.`}
      />
      <Text>
        {recordingAvailable ? (
          <Trans>
            The interview is spoken, so you need a microphone. Once you start,
            ElevenLabs processes your voice and Mistral reviews the transcript;
            they may keep copies for up to 30 days. Grasp keeps audio only if
            you choose to be recorded below.
          </Trans>
        ) : (
          <Trans>
            The interview is spoken, so you need a microphone. Once you start,
            ElevenLabs processes your voice and Mistral reviews the transcript;
            they may keep copies for up to 30 days. Grasp keeps no audio.
          </Trans>
        )}
      </Text>
      <Text>
        <Trans>
          Grasp researchers read your transcript, facts and feedback. For your
          latest visit Grasp also keeps your screen size category, speaking
          time, pauses, overlap, response delays and any microphone or
          connection problems; these measurements contain no audio. Nothing goes
          to your employer or the Brain.
        </Trans>
      </Text>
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
          Everything, including your email address if you gave one, is deleted
          by {date}; if you don’t agree, within 30 days. Backups may keep a copy
          for up to 30 days after deletion. Delete your interview at any time
          from your private link in this browser, or write to
          info@joingrasp.com.
        </Trans>
      </Text>
      {recordingAvailable ? (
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
          disabled={asking}
          onClick={() => {
            onAgree(recordingAvailable && record);
          }}
          size="lg"
        >{t`I’m 18 or older and agree to take part`}</Button>
      </Actions>
    </Page>
  );
};

/** Asks before recording stops and its recordings are deleted; the interview stays. */
export const StopRecording = ({
  open,
  onOpenChange,
  onStop,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStop: () => void;
}) => {
  const { t } = useLingui();
  return (
    <AlertDialog onOpenChange={onOpenChange} open={open}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Stop recording?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {t`Recording stops now and Grasp deletes every recording of this interview. Your interview stays, and you can go on talking.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t`Keep recording`}</AlertDialogCancel>
          <AlertDialogAction onClick={onStop} variant="destructive">
            {t`Stop and delete recordings`}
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
      />
    </>
  );
};
