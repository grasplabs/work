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
import { Heading } from "@grasp-os/ui/components/heading";
import { HoldButton } from "@grasp-os/ui/components/hold-button";
import { Text } from "@grasp-os/ui/components/text";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { Icon, TrashIcon } from "@grasp-os/ui/lib/icons";
import { colors, duration, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { ErrorText } from "../error-text.tsx";
import { failureText } from "../error-words.ts";
import { formatDateTime } from "../format.ts";
import { TopError } from "../frame/top-error.tsx";
import { SaveTrouble } from "./composer.tsx";
import { tool } from "./frame.tsx";
import { sayingMs } from "./loop.ts";
import { StephenOrb } from "./orb.tsx";
import { Rating } from "./rating.tsx";
import { useRecordingStatus } from "./research-audio.ts";
import { recordingHold, useNextCall, useResearch } from "./research.tsx";
import { SpokenText, useSaid } from "./spoken.tsx";

// The end of an interview (prototype `interview-view.tsx`, `Closed`,
// `Rating` and `DeleteInterview`), redrawn round Stephen himself (Ruben,
// 2026-11-28: "something creative"): his orb, smaller, at rest after the
// conversation, his thanks under it in one short line, and the one thing
// asked here, how it was to talk to him, which he answers: pressed, his orb
// swells and a ring of his mint leaves it. Adding something is a quiet way
// at the foot, with how long the link still works. Deleting is top right,
// out of the way, and has to be held before it even asks. Once the link's 7
// days are over, it only reads: his thanks and a note, nothing to press.

const styles = stylex.create({
  page: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["6"],
    width: "100%",
    maxWidth: "30rem",
    textAlign: "center",
  },
  // His orb, at rest: it answers a rating with a swell and a ring of his mint, and takes on the
  // face they lean to: glowing for a good one, a little lit for "okay", sunk and drained for a
  // bad one (Ruben: "it should feel very sad").
  orb: {
    position: "relative",
    isolation: "isolate",
    display: "grid",
    placeItems: "center",
    transitionProperty: {
      default: "filter, transform",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.open,
    transitionTimingFunction: duration.ease,
  },
  glad: {
    filter:
      "drop-shadow(0 0 18px color-mix(in srgb, var(--damsko-mint) 75%, transparent)) drop-shadow(0 0 48px color-mix(in srgb, var(--damsko-mint) 45%, transparent))",
    transform: "translateY(-4px) scale(1.04)",
  },
  // A breath of light that comes and goes, while the good one stands.
  gladPulse: {
    animationName: {
      default: stylex.keyframes({
        "0%": { opacity: 0.55 },
        "50%": { opacity: 1 },
        "100%": { opacity: 0.55 },
      }),
      [media.reducedMotion]: "none",
    },
    animationDuration: "2200ms",
    animationIterationCount: "infinite",
    animationTimingFunction: "ease-in-out",
  },
  aura: {
    position: "absolute",
    inset: "-18%",
    borderRadius: "50%",
    backgroundImage:
      "radial-gradient(circle, color-mix(in srgb, var(--damsko-mint) 38%, transparent) 0%, transparent 65%)",
    pointerEvents: "none",
    zIndex: -1,
  },
  okay: {
    filter:
      "drop-shadow(0 0 10px color-mix(in srgb, var(--damsko-mint) 35%, transparent))",
  },
  sad: {
    filter: "saturate(0.25) brightness(0.92)",
    transform: "translateY(10px) scale(0.94)",
  },
  ring: {
    position: "absolute",
    inset: 0,
    borderRadius: "50%",
    borderWidth: "3px",
    borderStyle: "dotted",
    borderColor: colors.mint,
    pointerEvents: "none",
    opacity: 0,
    animationName: {
      default: stylex.keyframes({
        "0%": { opacity: 1, transform: "scale(0.9)" },
        "100%": { opacity: 0, transform: "scale(1.4)" },
      }),
      [media.reducedMotion]: "none",
    },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
  },
  // The way back in, quiet at the foot, well apart from the rest.
  later: { marginBlockStart: space["8"] },
  // His thanks and the one question under it, as one group: a serif title, one quiet line, the faces.
  words: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["4"],
    textWrap: "balance",
  },
});

/** What his orb takes on for a rating: glad for the top two, a little for the middle one, sad below. */
const moodOf = (
  rating: number | null | undefined
): "glad" | "okay" | "sad" | null => {
  if (rating === null || rating === undefined) {
    return null;
  }
  if (rating >= 4) {
    return "glad";
  }
  return rating === 3 ? "okay" : "sad";
};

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
    <div {...stylex.props(styles.words)}>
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
  const line = message === "" ? title : `${title} ${message}`;
  // He says his thanks once, as the screen comes; a screen reader too.
  const [saying, setSaying] = useState(true);
  useEffect(() => {
    announce(line);
    const id = window.setTimeout(() => {
      setSaying(false);
    }, sayingMs(line));
    return () => {
      window.clearTimeout(id);
    };
  }, [line]);
  const said = useSaid({ line, saying: 1, from: 0, speaking: saying });
  // Each rating they give, counted: his orb answers each one afresh.
  const [answered, setAnswered] = useState(0);
  // The face under the pointer, before or after a press: his orb leans to it.
  const [lean, setLean] = useState<number | null>(null);
  const orb = useRef<HTMLDivElement>(null);
  return (
    <div {...stylex.props(styles.page)}>
      <div
        aria-hidden="true"
        ref={orb}
        {...stylex.props(
          styles.orb,
          moodOf(lean ?? rating) === "glad" && styles.glad,
          moodOf(lean ?? rating) === "okay" && styles.okay,
          moodOf(lean ?? rating) === "sad" && styles.sad
        )}
      >
        {moodOf(lean ?? rating) === "glad" ? (
          <span {...stylex.props(styles.aura, styles.gladPulse)} />
        ) : null}
        <StephenOrb
          asleep={moodOf(lean ?? rating) === "sad"}
          doing={
            saying || moodOf(lean ?? rating) === "glad" ? "speaking" : "idle"
          }
          small
        />
        {/* A ring afresh for each rating; the orb itself stays as it is, only swells. */}
        {answered > 0 ? (
          <span key={answered} {...stylex.props(styles.ring)} />
        ) : null}
      </div>
      <div {...stylex.props(styles.words)}>
        <Heading level={1} size="xl">
          <SpokenText said={said} text={title} />
        </Heading>
        {message === "" ? null : (
          <Text color="muted">
            {/* The line stands still: only the title is drawn as he says it. */}
            {message}
          </Text>
        )}
        {readOnly ? null : (
          <Rating
            feedback={feedback}
            onFeedback={onFeedback}
            onLean={setLean}
            onRate={(given) => {
              onRate(given);
              setAnswered((was) => was + 1);
              if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
                orb.current?.animate(
                  [
                    { transform: "scale(1)" },
                    { transform: "scale(1.08)", offset: 0.35 },
                    { transform: "scale(1)" },
                  ],
                  { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
                );
              }
            }}
            value={rating}
          />
        )}
      </div>
      {readOnly ? null : (
        <>
          {/* A rating or their words not kept, or refused, shows here too. */}
          <SaveTrouble />
          {/* The way back in, one quiet link at the foot (Ruben: no clutter). */}
          <div {...stylex.props(styles.later)}>
            <AddToInterview onAdd={onAdd} />
          </div>
        </>
      )}
    </div>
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
            <AlertDialogTitle>{t`Delete your interview?`}</AlertDialogTitle>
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
