import type { Feeling, Trick } from "@grasp-os/souls/draw";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { focusRing, visuallyHidden } from "@grasp-os/ui/lib/styles";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useRef, useState } from "react";
import type { RefObject } from "react";

import { reportError } from "../errors/error-reports.ts";
import { face } from "./face.stylex.ts";
import { lights } from "./stage/feels.ts";
import { stephen } from "./stage/stephen.ts";

// How it was to talk to Stephen, at the end of the interview: five round
// faces, each in the light he gives when he feels like that, and he feels
// along: he turns to the one they point at, and once they press one he shows
// what it does to him. Then a box asks why. Both are theirs to give or
// leave, and to change while the link works.

const comes = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(12px)" },
});
const springs = "cubic-bezier(0.3, 1.7, 0.5, 1)";
const narrow = "@container interview (width < 40rem)";
const tight = "@container interview (width < 24rem)";

const styles = stylex.create({
  rating: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["4"],
    width: "100%",
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  faces: {
    display: "flex",
    justifyContent: "center",
    gap: { default: "12px", [narrow]: "8px", [tight]: "6px" },
    paddingBlock: space["1"],
  },
  face: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    width: { default: "68px", [narrow]: "56px", [tight]: "48px" },
    height: { default: "68px", [narrow]: "56px", [tight]: "48px" },
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: "50%",
    backgroundColor: "rgb(255 255 255 / 0.8)",
    color: face.ink,
    cursor: "pointer",
    transform: { default: "none", ":hover": "translateY(-5px) scale(1.06)" },
    transitionProperty: {
      default: "transform, color, box-shadow",
      [media.reducedMotion]: "none",
    },
    transitionDuration: "500ms, 300ms, 400ms",
    transitionTimingFunction: `${springs}, ease, ease`,
  },
  chosen: (deep: string) => ({
    color: "#fff",
    transform: "translateY(-4px) scale(1.18)",
    boxShadow: `0 18px 34px -16px ${deep}`,
  }),
  other: {
    transform: { default: "scale(0.88)", ":hover": "translateY(-3px)" },
  },
  // Its light, up while they point at it and all the way once they choose it.
  light: {
    position: "absolute",
    inset: 0,
    borderRadius: "50%",
    opacity: 0,
    transitionProperty: { default: "opacity", [media.reducedMotion]: "none" },
    transitionDuration: "350ms",
  },
  glows: (bright: string, full: string, deep: string) => ({
    backgroundImage: `linear-gradient(165deg, ${bright}, ${full} 55%, ${deep})`,
  }),
  half: { opacity: 0.55 },
  whole: { opacity: 1 },
  drawing: {
    position: "relative",
    width: "56%",
    height: "56%",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2.1,
    strokeLinecap: "round",
  },
  why: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["3"],
    width: "100%",
    maxWidth: "24rem",
    animationName: { default: comes, [media.reducedMotion]: "none" },
    animationDuration: "500ms",
    animationTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  },
  field: { display: "block", width: "100%", textAlign: "start" },
});

/** The five faces, worst first: how it makes Stephen feel, what he does then, and how far its mouth turns up. */
const faces: readonly { feels: Feeling; does: Trick; smile: number }[] = [
  { feels: "sad", does: "sigh", smile: -4.6 },
  { feels: "unsure", does: "shrug", smile: -2.2 },
  { feels: "calm", does: "nod", smile: 0 },
  { feels: "happy", does: "giggle", smile: 2.8 },
  { feels: "proud", does: "cheer", smile: 5.6 },
];

/** He takes a face as they press it; for the best one he throws his arms up, and dances after. */
const takes = (rating: number): void => {
  const pressed = faces[rating - 1];
  if (pressed === undefined) {
    return;
  }
  const { feels, does } = pressed;
  stephen.feels(feels);
  if (does !== "cheer") {
    stephen.soon([
      0.26,
      () => {
        stephen.acts(does);
      },
    ]);
    return;
  }
  stephen.soon(
    [
      0.48,
      () => {
        stephen.acts("cheer");
      },
    ],
    [
      3.8,
      () => {
        stephen.feels("happy");
        stephen.acts("dance");
      },
    ]
  );
};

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

/** Two eyes and a mouth. */
const Drawing = ({ smile }: { smile: number }) => (
  <svg
    aria-hidden="true"
    focusable="false"
    viewBox="0 0 30 30"
    {...stylex.props(styles.drawing)}
  >
    <path
      d={`M10.2 9.8v2.6M19.8 9.8v2.6M9 ${19.6 - smile / 2.4}q6 ${smile * 1.5} 12 0`}
    />
  </svg>
);

/** Why it was like that, in their own words: sent with Enter, or the button. */
const Why = ({
  asks,
  first,
  field,
  onSend,
}: {
  asks: string;
  first: string;
  field: RefObject<HTMLTextAreaElement | null>;
  /** Whether they were kept: when not, the box stays open with them. */
  onSend: (words: string) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const [draft, setDraft] = useState(first);
  const box = useId();
  // Opened by their own press: their words go straight in.
  useEffect(() => {
    field.current?.focus();
  }, [field]);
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
    const kept = await onSend(draft).catch((error: unknown) => {
      void reportError("uncaught", error);
      return false;
    });
    busy.current = false;
    if (!kept) {
      setSending(false);
    }
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
      {...stylex.props(styles.why)}
    >
      <label htmlFor={box} {...stylex.props(visuallyHidden)}>
        {asks}
      </label>
      <span {...stylex.props(styles.field)}>
        <Textarea
          id={box}
          onValueChange={setDraft}
          placeholder={asks}
          ref={field}
          // Held as sent while they go: nothing typed meanwhile is lost.
          readOnly={sending}
          rows={3}
          submitShortcut="enter"
          value={draft}
        />
      </span>
      <Button status={sending ? "loading" : "idle"} type="submit">
        {t`Send`}
      </Button>
    </form>
  );
};

/**
 * How it was to talk to him: five faces to press, and once one is pressed,
 * a box under them to say why. A face is kept at once; their words when they
 * send them.
 */
export const Rating = ({
  value,
  feedback,
  onRate,
  onFeedback,
  writing,
  onWriting,
}: {
  value: number | undefined;
  feedback: string | undefined;
  onRate: (rating: number) => void;
  /** Sends their words: whether they were kept (when not, the box stays open with them). */
  onFeedback: (feedback: string) => Promise<boolean>;
  /** The box for their words is open. */
  writing: boolean;
  onWriting: (writing: boolean) => void;
}) => {
  const { t } = useLingui();
  const question = t`How was our talk?`;
  const names = [t`Bad`, t`Not great`, t`Okay`, t`Good`, t`Great`] as const;
  const field = useRef<HTMLTextAreaElement>(null);
  // Sent while this screen stood: he thanks them for it.
  const [sent, setSent] = useState(false);
  // The face they point at, before they press one.
  const [over, setOver] = useState<number | null>(null);
  const asks = askedFor(value, {
    good: t`What made it good? Anything that could be better?`,
    middling: t`What would have made it better?`,
    bad: t`What went wrong? Every word helps.`,
  });
  const leans = (rating: number | null): void => {
    setOver(rating);
    const feels = faces[(rating ?? 0) - 1]?.feels;
    if (value === undefined && feels !== undefined) {
      stephen.feels(feels, true);
    }
  };
  // Told on an earlier visit, there is nothing left to ask.
  if (feedback !== undefined && !writing && !sent) {
    return null;
  }
  let heading = question;
  if (value !== undefined) {
    heading =
      sent && !writing ? t`Thank you for telling me.` : t`Want to say why?`;
  }
  return (
    <fieldset {...stylex.props(styles.rating)}>
      <legend {...stylex.props(visuallyHidden)}>{question}</legend>
      <Text aria-live="polite" as="span" size="lg">
        {heading}
      </Text>
      <span {...stylex.props(styles.faces)}>
        {faces.map(({ feels, smile }, at) => {
          const rating = at + 1;
          const chosen = value === rating;
          const { 1: bright, 2: full, 3: deep } = lights[feels];
          return (
            <button
              aria-label={names[at]}
              aria-pressed={chosen}
              key={feels}
              onBlur={() => {
                leans(null);
              }}
              onClick={() => {
                takes(rating);
                onRate(rating);
                onWriting(true);
                // Another face with the box open already: they write on.
                field.current?.focus();
              }}
              onFocus={() => {
                leans(rating);
              }}
              onPointerEnter={() => {
                leans(rating);
              }}
              onPointerLeave={() => {
                leans(null);
              }}
              title={names[at]}
              type="button"
              {...stylex.props(
                styles.face,
                focusRing,
                value !== undefined && !chosen && styles.other,
                chosen && styles.chosen(deep)
              )}
            >
              <span
                {...stylex.props(
                  styles.light,
                  styles.glows(bright, full, deep),
                  over === rating && styles.half,
                  chosen && styles.whole
                )}
              />
              <Drawing smile={smile} />
            </button>
          );
        })}
      </span>
      {value !== undefined && writing ? (
        <Why
          asks={asks}
          field={field}
          first={feedback ?? ""}
          onSend={async (words) => {
            const kept = await onFeedback(words);
            if (kept) {
              onWriting(false);
              setSent(words.trim() !== "");
            }
            return kept;
          }}
        />
      ) : null}
    </fieldset>
  );
};
