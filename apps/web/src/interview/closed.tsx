import { interviewErrors } from "@grasp-os/shared/interview-links";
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
import { HoldButton } from "@grasp-os/ui/components/hold-button";
import { Text } from "@grasp-os/ui/components/text";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { Icon, TrashIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { ErrorText } from "../errors/error-text.tsx";
import { failureText } from "../errors/error-words.ts";
import { formatDateTime } from "../format.ts";
import { TopError } from "../frame/top-error.tsx";
import { windowTitle } from "../onboarding/room-windows.ts";
import { Actions, Part, Words } from "./calm-screen.tsx";
import { SaveTrouble } from "./composer.tsx";
import { tool } from "./frame.tsx";
import { OurTalk } from "./our-talk.tsx";
import { Rating } from "./rating.tsx";
import {
  recordingHold,
  useNextCall,
  useRecordingStatus,
  useResearch,
} from "./research.tsx";

// The end of an interview: Stephen's thanks in one short line, how it was to
// talk to him (rating.tsx), and the talk itself to read or to keep
// (our-talk.tsx). Adding something is a quiet way at the foot. Deleting is
// top right, out of the way, and has to be held before it even asks. Once
// the link's 7 days are over, it only reads: his thanks, a note, and the talk.

const styles = stylex.create({
  agree: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["4"],
    textWrap: "balance",
  },
});

// Keep the results and rating available. A separate press after the agreement
// is saved gives the browser a fresh gesture for the microphone.
const AddToInterview = ({ onAdd }: { onAdd: () => void }) => {
  const { t } = useLingui();
  const research = useResearch();
  const agree = research?.agreeToAdd;
  const hold = recordingHold(research, useRecordingStatus(), true);
  const [state, setState] = useState<"idle" | "saving" | { error: string }>(
    "idle"
  );
  const next = useNextCall();
  if (hold !== null || next !== "ready") {
    return hold === "full" ? (
      <Text color="muted">{t`Recording limit reached`}</Text>
    ) : null;
  }
  if (!agree) {
    return (
      <Button
        onClick={onAdd}
        size="sm"
        variant="link"
      >{t`Forgot something? Add it`}</Button>
    );
  }
  const save = async () => {
    setState("saving");
    try {
      await agree();
    } catch (error) {
      setState({
        error: interviewErrors.codeOf(error)
          ? failureText(error)
          : t`We couldn’t save your agreement. Check your connection and try again.`,
      });
    }
  };
  return (
    <div {...stylex.props(styles.agree)}>
      <Text>{t`To add something by voice, first agree to US processing.`}</Text>
      <Text color="muted">{t`ElevenLabs will process your voice in the United States and may keep transcript data there for up to 30 days. Grasp’s recordings stay in the EU. Your earlier choices still apply.`}</Text>
      <ErrorText>
        {typeof state === "object" ? state.error : undefined}
      </ErrorText>
      <Button
        variant="outline"
        disabled={state === "saving"}
        onClick={() => {
          void save();
        }}
      >
        {t`I agree and want to continue`}
      </Button>
    </div>
  );
};

const useClosingNote = (readOnly: boolean): string => {
  const { t } = useLingui();
  const research = useResearch();
  if (research !== null) {
    const date = formatDateTime(research.expiresAt);
    return t`Your link expires and the lab deletes your interview on ${date}.`;
  }
  return readOnly
    ? t`What you approved is saved. The 7 days to add something or delete it have passed.`
    : "";
};

/** His thanks, and what they can still do: add something, and say how it was; or, once the link only reads, that it does. */
export const Closed = ({
  name,
  readOnly,
  rating,
  feedback,
  onRate,
  onFeedback,
  onAdd,
}: {
  name: string;
  /** The link's 7 days are over: nothing more is added, rated or deleted through it. */
  readOnly: boolean;
  rating: number | undefined;
  feedback: string | undefined;
  onRate: (rating: number) => void;
  /** Sends their words: whether core kept them. */
  onFeedback: (feedback: string) => Promise<boolean>;
  onAdd: () => void;
}) => {
  const { t } = useLingui();
  const title = t`Thank you, ${name}.`;
  const message = useClosingNote(readOnly);
  // While they write there is one thing on the screen.
  const [writing, setWriting] = useState(false);
  // His thanks are read out once, as the screen comes.
  const line = message === "" ? title : `${title} ${message}`;
  useEffect(() => {
    announce(line);
  }, [line]);
  return (
    <>
      <Words line={message === "" ? undefined : message} title={title} />
      {readOnly ? null : (
        <Part>
          <Rating
            feedback={feedback}
            onFeedback={onFeedback}
            onRate={onRate}
            onWriting={setWriting}
            value={rating}
            writing={writing}
          />
          {/* A rating or their words not kept, or refused, shows here too. */}
          <SaveTrouble />
        </Part>
      )}
      {writing ? null : (
        <Actions>
          <OurTalk name={name} takes={readOnly ? "nothing" : "changes"} />
          {readOnly ? null : <AddToInterview onAdd={onAdd} />}
        </Actions>
      )}
    </>
  );
};

/** How long "Delete my interview" is held before it asks. */
const holdMs = 4000;

const earlierAudioChoice = (research: ReturnType<typeof useResearch>) =>
  research?.separateAudioDeletion === true &&
  research.recording?.chosen === true
    ? research.recording.removeLegacyAudio
    : undefined;

/**
 * The way to delete the interview, top right and quiet on purpose: theirs
 * to do, never something to be invited to. Held for four seconds, filling
 * up as it goes, it asks first, and says what would be lost and what they
 * can do instead. Research opens that choice with a single press, including
 * on a phone where access to withdrawal must work without a hold.
 */
export const DeleteInterview = ({
  onDelete,
  onWithdraw,
  inline = false,
  privacy,
}: {
  /** Before the voice agreement or on a revoked link there is no mounted interview. */
  privacy?: {
    busy: boolean;
    removeLegacyAudio?: (() => Promise<void>) | undefined;
  };
  onDelete: () => void;
  onWithdraw?: () => void;
  /** A visible action below Continue when a research interview is paused. */
  inline?: boolean;
}) => {
  const { t } = useLingui();
  const research = useResearch();
  const [asking, setAsking] = useState(false);
  const employee = research === null && privacy === undefined;
  const legacy = privacy?.removeLegacyAudio ?? earlierAudioChoice(research);
  const [removal, setRemoval] = useState<"idle" | "saving" | "failed">("idle");
  const removing = removal === "saving";
  const removeAudio = async () => {
    if (!legacy) {
      return;
    }
    setRemoval("saving");
    try {
      await legacy();
      setRemoval("idle");
      setAsking(false);
    } catch {
      setRemoval("failed");
    }
  };
  return (
    <>
      {inline ? (
        <Button
          variant="ghost"
          disabled={privacy?.busy}
          aria-label={t`Delete my interview`}
          onClick={() => {
            setAsking(true);
          }}
        >
          <Icon icon={TrashIcon} />
          {t`Delete my interview`}
        </Button>
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            {employee ? (
              <HoldButton
                aria-label={t`Delete my interview`}
                duration={holdMs}
                onConfirm={() => {
                  setAsking(true);
                }}
                size={tool.button}
                variant="ghost"
              >
                <Icon icon={TrashIcon} />
              </HoldButton>
            ) : (
              <Button
                aria-label={t`Delete my interview`}
                size={tool.button}
                variant="ghost"
                onClick={() => {
                  setAsking(true);
                }}
              >
                <Icon icon={TrashIcon} />
              </Button>
            )}
          </TooltipTrigger>
          <TooltipContent>{t`Delete my interview`}</TooltipContent>
        </Tooltip>
      )}
      <AlertDialog
        onOpenChange={(open) => {
          if (!removing) {
            setAsking(open);
            setRemoval("idle");
          }
        }}
        open={asking}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <span
                {...stylex.props(windowTitle.serif)}
              >{t`Delete your interview?`}</span>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {employee
                ? t`Everything you told me is removed for good and cannot be brought back. Is only something wrong? Then put it right with “Add it” instead.`
                : t`This permanently deletes your interview, including the audio, transcript, feedback and measurements. Your consent is withdrawn and your link stops working. Backups may keep a copy for up to 30 days.`}
            </AlertDialogDescription>
            {legacy ? (
              <AlertDialogDescription>{t`Under your earlier agreement, you can also delete just the audio. This ends your interview permanently and keeps your transcript until deletion or expiry.`}</AlertDialogDescription>
            ) : null}
            {removal === "failed" ? (
              <TopError>{t`We couldn’t confirm your choice. Please try again.`}</TopError>
            ) : null}
            {!employee || onWithdraw === undefined ? null : (
              <AlertDialogDescription>
                {t`Or withdraw: nothing you said is used from now on, and you can still read it here.`}
              </AlertDialogDescription>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={removing}
            >{t`Keep my interview`}</AlertDialogCancel>
            {legacy ? (
              <Button
                variant="outline"
                disabled={removing}
                onClick={() => {
                  void removeAudio();
                }}
              >{t`End interview and delete audio only`}</Button>
            ) : null}
            {!employee || onWithdraw === undefined ? null : (
              <AlertDialogAction onClick={onWithdraw} variant="outline">
                {t`Withdraw instead`}
              </AlertDialogAction>
            )}
            <AlertDialogAction
              disabled={removing}
              onClick={onDelete}
              variant="destructive"
            >
              <Icon icon={TrashIcon} />
              {legacy ? t`Delete my interview` : t`Delete it`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
