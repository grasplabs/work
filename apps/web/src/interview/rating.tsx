import { interviewerNames } from "@grasp-os/shared/onboarding";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { fadeIn, visuallyHidden } from "@grasp-os/ui/lib/styles";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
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
  // Keep the question and all five controls in place when the form appears.
  reply: {
    width: "100%",
    maxWidth: "24rem",
    minHeight: "7rem",
  },
  why: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    width: "100%",
    maxWidth: "24rem",
    textAlign: "start",
  },
  send: { alignSelf: "flex-end" },
  thanks: { outline: "none" },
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
  onPreview,
  onFeedback,
}: {
  value: number | undefined;
  feedback: string | undefined;
  onRate: (rating: number) => void;
  onPreview: (rating?: number) => void;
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
  const asks = askedFor(value, {
    good: t`What made it good? Anything that could be better?`,
    middling: t`What would have made it better?`,
    bad: t`What went wrong? Every word helps.`,
  });
  const [thanked, setThanked] = useState(false);
  const replyForm = useRef<HTMLFormElement>(null);
  const thanks = useRef<HTMLDivElement>(null);
  const scale = useRef<HTMLDivElement>(null);
  const wasWriting = useRef(false);
  useEffect(() => {
    if (writing) {
      replyForm.current?.scrollIntoView?.({ block: "nearest" });
    } else if (wasWriting.current) {
      if (thanked) {
        thanks.current?.focus();
      } else {
        (
          scale.current?.querySelector<HTMLElement>('[aria-pressed="true"]') ??
          scale.current?.querySelector<HTMLElement>("button")
        )?.focus();
      }
    }
    wasWriting.current = writing;
  }, [writing, thanked]);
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
    setThanked(draft.trim() !== "");
  };
  if (feedback !== undefined && !writing && !thanked) {
    return null;
  }
  return (
    <div {...stylex.props(styles.rating)}>
      <Text as="span" color="muted">
        {question}
      </Text>
      <div ref={scale} {...stylex.props(styles.scale)}>
        <ToggleGroup
          aria-label={question}
          fullWidth
          onValueChange={([picked]) => {
            // The chosen one pressed again is still their answer: it only asks why again.
            if (picked !== undefined) {
              onRate(Number(picked));
            }
            setThanked(false);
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
                onBlur={() => {
                  onPreview();
                }}
                onFocus={() => {
                  onPreview(rating);
                }}
                onPointerEnter={(event) => {
                  if (event.pointerType !== "touch") {
                    onPreview(rating);
                  }
                }}
                onPointerLeave={() => {
                  onPreview();
                }}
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
      <div {...stylex.props(styles.reply)}>
        {writing ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
            ref={replyForm}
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
              autoResize={false}
              readOnly={sending}
              rows={2}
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
        <div aria-live="polite" aria-atomic="true">
          {thanked ? (
            <div
              ref={thanks}
              tabIndex={-1}
              {...stylex.props(fadeIn, styles.thanks)}
            >
              <Text>{t`Thank you for telling me.`}</Text>
              <Text color="muted">{t`Every word helps ${who} get better at this.`}</Text>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
};
