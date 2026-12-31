import { Button } from "@grasp-os/ui/components/button";
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import {
  CircleAlertIcon,
  CircleIcon,
  Icon,
  PauseIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { formatDate } from "@grasp-os/web/format";
import { TopError } from "@grasp-os/web/frame/top-error";
import { Actions, Page, Words } from "@grasp-os/web/interview/calm";
import { tool } from "@grasp-os/web/interview/frame";
import {
  useRecordingStatus,
  useResearch,
} from "@grasp-os/web/interview/research";
import type {
  RecordingHold,
  ResearchRecording,
  ResearchScreens,
} from "@grasp-os/web/interview/research";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

const styles = stylex.create({
  // The choice reads as a form row, from the start, in the centred column.
  choice: { textAlign: "start" },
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

/** Single required acknowledgement for recording both voices and training Stephen. */
const AudioConsent = ({
  agreed,
  onAgreeChange,
  disabled,
}: {
  agreed: boolean;
  onAgreeChange: (agreed: boolean) => void;
  disabled: boolean;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.choice)}>
      <Field orientation="horizontal">
        <Checkbox
          required
          checked={agreed}
          disabled={disabled}
          onCheckedChange={(checked) => {
            onAgreeChange(checked === true);
          }}
        />
        <FieldContent>
          <FieldLabel>
            {t`I agree that Grasp will record both voices and may use my interview audio in the future to train and improve Stephen (required)`}
          </FieldLabel>
          <FieldDescription>
            {t`Excludes the sound check and pauses. Muting stops your microphone, not Stephen’s voice. Only Grasp may use the audio for training.`}
          </FieldDescription>
        </FieldContent>
      </Field>
    </div>
  );
};

/** Separate from the live controls. An active participant first pauses. */
const ResearchPrivacy = () => {
  const { t } = useLingui();
  const recording = useResearch()?.recording;
  if (!recording || recording.training === "off" || recording.ended) {
    return null;
  }
  const state = recording.training;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size={tool.select} variant="outline">{t`Privacy`}</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Privacy`}</DialogTitle>
          <DialogDescription>
            {state === "withdrawn" ? (
              <output>{t`Audio excluded from future training`}</output>
            ) : (
              t`Prevent future training with your audio. Your interview and recording stay unchanged.`
            )}
          </DialogDescription>
          {state === "failed" && (
            <p role="alert">{t`We couldn’t confirm your choice. Please try again.`}</p>
          )}
        </DialogHeader>
        <DialogFooter>
          <DialogClose>{t`Back to the interview`}</DialogClose>
          {state !== "withdrawn" && (
            <Button
              size="sm"
              disabled={state === "saving"}
              onClick={() => {
                void recording.withdrawTraining();
              }}
            >
              {state === "saving"
                ? t`Saving…`
                : t`Withdraw training permission`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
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
          Taking part is voluntary (18+). Grasp staff review your interview and
          never share it with your employer. ElevenLabs processes your live
          voice in the US with your first name, role, team and company. Mistral
          reviews the transcript in the EU, and both may keep transcripts up to
          30 days. Leave out confidential information and other people’s
          personal details.
        </Trans>
      </Text>
    );
  }
  if (guidedRole) {
    return (
      <Text>
        <Trans>
          Taking part is voluntary (18+). Grasp staff review your interview and
          never share it with your employer. ElevenLabs processes your live
          voice in the US, Mistral reviews the transcript in the EU, and both
          may keep transcripts up to 30 days. For this fictional role, only
          Grasp staff see AI estimates of how you played it, never to judge you.
          Keep confidential and personal details out.
        </Trans>
      </Text>
    );
  }
  return (
    <Text>
      <Trans>
        Taking part is voluntary (18+). Grasp staff review your interview and
        never share it with your employer. ElevenLabs processes your live voice
        in the US, Mistral reviews the transcript in the EU, and both may keep
        transcripts up to 30 days. Keep confidential and personal details out.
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
          Grasp stores recordings in the EU. We keep your interview, audio and
          visit measurements, such as speaking time and screen size category,
          until {date} (up to 5 years). After that, anonymous statistics remain
          only for completed interviews. We delete contact details within 30
          days of the invite.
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

/** How to pause, delete and withdraw training permission. */
const ControlParagraph = ({
  privacy,
  recordingRequired,
}: {
  privacy: string;
  recordingRequired: boolean;
}) => {
  if (recordingRequired) {
    return (
      <Text>
        <Trans>
          Pause to keep your audio and transcript and return later using your
          private link in this browser. Deleting the interview removes both and
          leaves no statistics. To withdraw training permission, pause or finish
          the interview. See our{" "}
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
 * Taking part is limited to adults by choice of this research. The button
 * is their own statement of age, so ask for no birth date. On the current
 * notice, recording both voices and using audio to train Stephen share a
 * single unchecked required acknowledgement. Legacy notices keep optional or
 * no recording. Someone playing a guided role also reads that the review's
 * estimates of their play stay with researchers.
 */
const ResearchConsent = ({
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
          privacy={privacyPath}
          recordingRequired={recordingRequired}
        />
      </div>
      {recordingRequired ? (
        <AudioConsent
          agreed={record}
          disabled={asking}
          onAgreeChange={setRecord}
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
            if (recordingRequired && !record) {
              return;
            }
            const recorded = recordingAvailable && record;
            onAgree(recorded, recordingRequired && recorded);
          }}
          size="lg"
        >{t`I’m 18 or older and agree to take part`}</Button>
      </Actions>
    </Page>
  );
};

/** The indicator describes capture. Pausing stops the entire conversation. */
const RecordingSign = ({ recording }: { recording: ResearchRecording }) => {
  const { t } = useLingui();
  const status = useRecordingStatus();
  if (
    !recording.on ||
    (status !== "recording" && status !== "saving" && status !== "failed")
  ) {
    return null;
  }
  const failed = status === "failed";
  const labels = {
    recording: t`Recording`,
    saving: t`Saving…`,
    failed: t`Recording failed`,
  };
  const label = labels[status];
  return (
    <output aria-label={label} {...stylex.props(styles.gap)}>
      <span {...stylex.props(!failed && styles.dot)}>
        <Icon icon={failed ? CircleAlertIcon : CircleIcon} />
      </span>
      <span {...stylex.props(styles.label)}>{label}</span>
    </output>
  );
};

const PauseInterview = ({ onPause }: { onPause: () => void }) => {
  const { t } = useLingui();
  return (
    <Button
      size={tool.select}
      variant="outline"
      aria-label={t`Pause interview`}
      tooltip={t`Pause interview`}
      onClick={onPause}
    >
      <Icon icon={PauseIcon} />
      <span {...stylex.props(styles.label)}>{t`Pause`}</span>
    </Button>
  );
};

const RecordingHeld = ({
  hold,
  recording,
  onRetry,
}: {
  hold: RecordingHold;
  recording: ResearchRecording;
  onRetry: () => void;
}) => {
  const { t } = useLingui();
  if (hold === "unrecorded") {
    return (
      <Page>
        <Words
          title={t`This interview can’t resume`}
          line={t`You agreed to an interview without recording. New calls require recording. Ask for a new invitation to take part.`}
        />
        <Actions>
          <Link href="mailto:info@joingrasp.com" variant="underline">
            info@joingrasp.com
          </Link>
        </Actions>
      </Page>
    );
  }
  if (hold === "stale") {
    return (
      <Page>
        <Words
          live
          title={t`This interview can't be opened`}
          line={t`Your interview has changed. Reload the page to continue.`}
        />
        <Actions>
          <Button
            onClick={() => {
              window.location.reload();
            }}
          >{t`Reload`}</Button>
        </Actions>
      </Page>
    );
  }
  if (hold === "full") {
    return (
      <Page>
        <Words
          live
          title={t`Recording limit reached`}
          line={t`The interview can’t continue without recording. Your saved audio and transcript are still available. You can delete the interview at any time.`}
        />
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
      {hold === "failed" ? (
        <Actions>
          <Button
            onClick={() => {
              recording.retry();
              onRetry();
            }}
            size="lg"
          >{t`Try again`}</Button>
        </Actions>
      ) : null}
    </Page>
  );
};

/** What the interview shows only in research (`ResearchScreens`). */
export const researchScreens: ResearchScreens = {
  Consent: ResearchConsent,
  RecordingHeld,
  RecordingSign,
  PauseInterview,
  Privacy: ResearchPrivacy,
};
