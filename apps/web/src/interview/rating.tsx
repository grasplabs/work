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
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { fadeIn, visuallyHidden } from "@grasp-os/ui/lib/styles";
import { duration, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useRef, useState } from "react";

import { reportError } from "../error-reports.ts";
import { useInterviewer } from "./kept.ts";

// How it was to talk to Stephen, at the end of the interview: one of five,
// from bad to great, on Damsko's own segmented track. Once one is picked, a
// box under it asks why. Both are theirs to give or leave, and to change
// while the link works.

const styles = stylex.create({
  // The rating's room on the page: whole until their words are sent and
  // thanked for, then it folds shut (and takes the page's gap above it with
  // it), so nothing jumps when it goes.
  fold: {
    display: "grid",
    gridTemplateRows: "1fr",
    width: "100%",
    transitionProperty: {
      default: "grid-template-rows, margin-block-start, opacity",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.open,
    transitionTimingFunction: duration.ease,
  },
  folded: {
    gridTemplateRows: "0fr",
    marginBlockStart: `calc(-1 * ${space["4"]})`,
    opacity: 0,
  },
  folding: { minHeight: 0, overflow: "hidden" },
  open: { minHeight: 0 },
  rating: {
    display: "flex",
    flexDirection: "column",
    // Beside Stephen where the window is low, from the line his thanks start on (closed.tsx).
    alignItems: {
      default: "center",
      "@container interview (max-height: 55rem)": {
        default: "center",
        [media.sm]: "flex-start",
      },
    },
    gap: space["3"],
    width: "100%",
    paddingBlockStart: space["4"],
  },
  // Each of the five wide enough for a finger.
  scale: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    width: "100%",
    maxWidth: "17.5rem",
  },
  ends: {
    display: "flex",
    justifyContent: "space-between",
    gap: space["4"],
    paddingInline: space["2"],
  },
  // In the page's flow, under the five: what stands under it makes room for it, never lies under it.
  why: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    width: "100%",
    maxWidth: "24rem",
    textAlign: "start",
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

/** The scale, worst first. */
const ratings = [1, 2, 3, 4, 5] as const;

/**
 * How it was to talk to him: one of five to press, and once one is pressed,
 * a box under them to say why. A rating is kept at once; their words when
 * they send them (Enter, or the button).
 */
export const Rating = ({
  value,
  feedback,
  onRate,
  onFeedback,
}: {
  value: number | undefined;
  feedback: string | undefined;
  onRate: (rating: number) => void;
  /** Sends their words: whether they were kept (when not, the box stays open with them). */
  onFeedback: (feedback: string) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const who = interviewerNames[useInterviewer()];
  const question = t`How was talking to ${who}?`;
  const names = [t`Bad`, t`Not great`, t`Okay`, t`Good`, t`Great`] as const;
  // Their words while they write them; the box stays open until they send.
  const [draft, setDraft] = useState(feedback ?? "");
  const [writing, setWriting] = useState(false);
  const box = useId();
  const why = useRef<HTMLFormElement>(null);
  // Opened by their own press, it comes into view. The cursor stays on the five: the arrow keys go
  // on from one to the next there, and Tab goes into it.
  useEffect(() => {
    if (writing) {
      why.current?.scrollIntoView({ block: "nearest" });
    }
  }, [writing]);
  const asks = askedFor(value, {
    good: t`What made it good? Anything that could be better?`,
    middling: t`What would have made it better?`,
    bad: t`What went wrong? Every word helps.`,
  });
  // Their words sent: thanks in a dialog, then the rating folds away. Sent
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
    // One that throws keeps nothing: the box stays open with their words,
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
          <div {...stylex.props(styles.scale)}>
            <ToggleGroup
              aria-label={question}
              fullWidth
              onValueChange={([picked]) => {
                // The chosen one pressed again is still their answer: it only asks why again.
                if (picked !== undefined) {
                  onRate(Number(picked));
                }
                setWriting(true);
              }}
              size="lg"
              value={value === undefined ? [] : [String(value)]}
            >
              {ratings.map((rating) => {
                const name = names[rating - 1];
                return (
                  <ToggleGroupItem
                    aria-label={t`${rating}: ${name}`}
                    key={rating}
                    tooltip={name}
                    value={String(rating)}
                  >
                    {rating}
                  </ToggleGroupItem>
                );
              })}
            </ToggleGroup>
            {/* What its two ends mean, to see: each of the five says its own name. */}
            <div aria-hidden="true" {...stylex.props(styles.ends)}>
              <Text as="span" color="muted" size="xs">
                {names[0]}
              </Text>
              <Text as="span" color="muted" size="xs">
                {names[4]}
              </Text>
            </div>
          </div>
          {writing ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
              ref={why}
              {...stylex.props(styles.why, fadeIn)}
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
