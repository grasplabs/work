import { interviewerNames } from "@grasp-os/shared/onboarding";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { focusWithin, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useRef, useState } from "react";

import { reportError } from "../error-reports.ts";
import { useInterviewer } from "./kept.ts";
import { StephenRatingFace } from "./rating-faces.tsx";

/** The five faces, worst first, as the rating is kept. */
const ratings = [1, 2, 3, 4, 5] as const;

const open = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(-0.375rem) scale(0.98)" },
  to: { opacity: 1, transform: "none" },
});

const styles = stylex.create({
  // The rating's room on the page: whole until their words are sent and
  // thanked for, then it folds shut (and takes the page's gap above it with
  // it), so nothing jumps when it goes.
  fold: {
    display: "grid",
    gridTemplateRows: "1fr",
    gridTemplateColumns: "minmax(0, 1fr)",
    width: "100%",
    transitionProperty: {
      default: "grid-template-rows, margin-block-start, opacity, transform",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.open,
    transitionTimingFunction: duration.ease,
  },
  folded: {
    gridTemplateRows: "0fr",
    marginBlockStart: `calc(-1 * ${space["4"]})`,
    opacity: 0,
    transform: "scale(0.96)",
  },
  folding: { minHeight: 0, overflow: "hidden" },
  open: { minHeight: 0 },
  rating: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    width: "100%",
  },
  faces: {
    display: "flex",
    // Use 8px of the card's padding on each side so five 48px faces fit at 320px.
    width: `calc(100% + ${space[4]})`,
    alignItems: "center",
    justifyContent: "center",
    gap: { default: space[1], [media.sm]: space[2] },
    marginBlockStart: space[4],
  },
  // The face is the radio's label. The browser owns arrow keys and the tab stop.
  face: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    minWidth: 0,
    width: "3.25rem",
    aspectRatio: "1",
    borderRadius: radius.circle,
    transitionProperty: {
      default: "background-color, transform, opacity",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  native: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    margin: 0,
    opacity: 0,
    cursor: "pointer",
  },
  near: {
    backgroundColor: colors.successSubtle,
    transform: { default: "scale(1.06)", [media.reducedMotion]: "none" },
  },
  selected: {
    boxShadow: `inset 0 0 0 2px ${colors.mintDeep}`,
    border: { default: null, [media.forcedColors]: "2px solid Highlight" },
  },
  other: { opacity: 0.65 },
  // The name of the face they point at or chose; its line is kept, so nothing moves as it comes.
  name: { minHeight: font.textSmLine, marginBlock: space[2] },
  card: {
    position: "relative",
    marginBlockStart: space["3"],
    marginInline: "auto",
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    width: "100%",
    maxWidth: "24rem",
    textAlign: "start",
    animationName: { default: open, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
  },
  send: { alignSelf: "flex-end" },
});

/** What the box asks, by how it went. */
const askedFor = (
  value: number | undefined,
  ask: { good: string; middling: string; bad: string }
): string => {
  if (value === undefined || value >= 4) {
    return ask.good;
  }
  return value === 3 ? ask.middling : ask.bad;
};

/**
 * Whether the rating is done with: thanked for and folded away, or their
 * words kept while they weren't writing here (sent before they went to
 * add something and agreed again, answered only now), as when they were
 * sent before this screen came.
 */
const nothingToAsk = ({
  stage,
  feedback,
  writing,
}: {
  stage: "asking" | "thanked" | "leaving" | "gone";
  feedback: string | undefined;
  writing: boolean;
}): boolean =>
  stage === "gone" ||
  (stage === "asking" && feedback !== undefined && !writing);

/** Save each rating immediately. Their optional comment is sent separately. */
export const Rating = ({
  value,
  feedback,
  onRate,
  onFeedback,
}: {
  value: number | undefined;
  feedback: string | undefined;
  onRate: (rating: number) => void;
  /** Sends their words: whether they were kept (when not, the card stays open with them). */
  onFeedback: (feedback: string) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const who = interviewerNames[useInterviewer()];
  const question = t`How was talking to ${who}?`;
  const names = [t`Bad`, t`Not great`, t`Okay`, t`Good`, t`Great`] as const;
  // Their words while they write them; the card stays open until they send.
  const [draft, setDraft] = useState(feedback ?? "");
  const [writing, setWriting] = useState(false);
  // Preview the score under the pointer or keyboard focus.
  const group = useId();
  const [over, setOver] = useState<number | null>(null);
  const box = useId();
  const asks = askedFor(value, {
    good: t`What made it good? Anything that could be better?`,
    middling: t`What would have made it better?`,
    bad: t`What went wrong? Every word helps.`,
  });
  // Their words sent: thanks in a dialog, then the faces fold away. Sent
  // before this screen came, there is nothing left to ask.
  const [stage, setStage] = useState<"asking" | "thanked" | "leaving" | "gone">(
    feedback === undefined ? "asking" : "gone"
  );
  const leaving = stage === "leaving";
  // While their words are on their way, the button says so and takes no
  // second press, nor Enter: read and set at once, unlike `sending`, which
  // a press in the same tick still reads as before.
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const send = async (): Promise<void> => {
    if (busy.current) {
      return;
    }
    busy.current = true;
    setSending(true);
    // One that throws keeps nothing: the card stays open with their words,
    // ready to send again, and the fault is reported.
    const kept = await onFeedback(draft).catch((error: unknown) => {
      void reportError("uncaught", error);
      return false;
    });
    busy.current = false;
    setSending(false);
    if (!kept) {
      return;
    }
    setWriting(false);
    if (draft.trim() !== "") {
      setStage("thanked");
    }
  };
  const fold = (): void => {
    // With reduced motion nothing moves, so nothing ends: gone at once.
    setStage(
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "gone"
        : "leaving"
    );
  };
  let heading = question;
  if (value !== undefined) {
    heading =
      feedback !== undefined && !writing
        ? t`Thank you for telling me.`
        : t`Thank you. Want to say why?`;
  }
  const named = over ?? value;
  const thanks = (
    <Dialog
      onOpenChange={(opened) => {
        if (!opened) {
          fold();
        }
      }}
      open={stage === "thanked"}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Thank you for telling me.`}</DialogTitle>
          <DialogDescription>
            {t`Every word helps ${who} get better at this.`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose variant="default">{t`Continue`}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  if (nothingToAsk({ stage, feedback, writing })) {
    return null;
  }
  return (
    <div
      onTransitionEnd={(event) => {
        if (leaving && event.target === event.currentTarget) {
          setStage("gone");
        }
      }}
      {...stylex.props(styles.fold, leaving && styles.folded)}
    >
      {thanks}
      <div {...stylex.props(leaving ? styles.folding : styles.open)}>
        <div {...stylex.props(styles.rating)}>
          <Text aria-live="polite" as="span" color="muted">
            {heading}
          </Text>
          <div
            role="radiogroup"
            aria-label={question}
            {...stylex.props(styles.faces)}
          >
            {ratings.map((rating) => {
              const chosen = value === rating;
              const pointed = over === rating;
              return (
                <label
                  key={rating}
                  {...stylex.props(
                    styles.face,
                    (chosen || pointed) && styles.near,
                    chosen && styles.selected,
                    value !== undefined && !chosen && !pointed && styles.other,
                    focusWithin
                  )}
                >
                  <input
                    aria-label={names[rating - 1]}
                    checked={chosen}
                    name={group}
                    onBlur={() => {
                      setOver(null);
                    }}
                    onChange={() => {
                      onRate(rating);
                      setWriting(true);
                    }}
                    onClick={() => {
                      // Selecting an already saved score again opens the comment too.
                      if (chosen) {
                        setWriting(true);
                      }
                    }}
                    onFocus={() => {
                      setOver(rating);
                    }}
                    onPointerEnter={() => {
                      setOver(rating);
                    }}
                    onPointerLeave={() => {
                      setOver(null);
                    }}
                    type="radio"
                    value={rating}
                    {...stylex.props(styles.native)}
                  />
                  <StephenRatingFace
                    hovered={pointed}
                    selected={chosen}
                    size={48}
                    value={rating}
                  />
                </label>
              );
            })}
          </div>
          {/* Each radio already has its accessible name. */}
          <span aria-hidden="true" {...stylex.props(styles.name)}>
            <Text as="span" size="sm">
              {named === undefined ? "" : names[named - 1]}
            </Text>
          </span>
          {value !== undefined && writing ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
              {...stylex.props(styles.card)}
            >
              <label htmlFor={box} {...stylex.props(visuallyHidden)}>
                {asks}
              </label>
              <Textarea
                id={box}
                onValueChange={(next) => {
                  setDraft(next);
                }}
                placeholder={asks}
                // Held as sent while they go: nothing typed meanwhile is lost.
                readOnly={sending}
                rows={3}
                submitShortcut="enter"
                value={draft}
              />
              <Button
                size="sm"
                status={sending ? "loading" : "idle"}
                style={styles.send}
                type="submit"
              >
                {t`Send`}
              </Button>
            </form>
          ) : null}
        </div>
      </div>
    </div>
  );
};
