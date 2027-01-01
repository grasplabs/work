import { turnAnswerMax } from "@grasp-os/shared/interview-turn";
import { ArrowUpIcon, Icon, MicIcon, MicOffIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { font, media } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { TopError } from "../frame/top-error.tsx";
import { face } from "./face.stylex.ts";
import { usePointedAt } from "./guide-points.ts";
import { draftNow, holdDraft, useSaveState } from "./kept.ts";
import { liveLevels } from "./loop.ts";
import type { LoopState } from "./loop.ts";
import { micLevel, muteMic, useMicMuted } from "./mic.ts";
import type { MicProblem } from "./mic.ts";
import { voiceLevel } from "./speech.ts";
import { fits, pointed } from "./talk.stylex.ts";

// The one thing before Stephen: a pill to answer in. They talk, or type in
// it whenever they like: at its start their voice, which a press mutes, at
// its end the pause, which is Send once something is typed. Enter sends,
// Shift+Enter starts a new line, and an answer stops at the most the notes
// read of one.

const styles = stylex.create({
  pill: {
    display: "flex",
    alignItems: "flex-end",
    gap: "2px",
    boxSizing: "border-box",
    width: "100%",
    padding: "6px",
    borderRadius: "30px",
    backgroundColor: {
      default: "rgb(255 255 255 / 0.72)",
      [fits.narrow]: "#fff",
      [media.forcedColors]: "Canvas",
    },
    boxShadow: {
      default:
        "inset 0 0 0 1px rgb(255 255 255 / 0.9), 0 20px 50px -30px rgb(30 30 120 / 0.7)",
      [fits.narrow]: "0 14px 34px -24px rgb(30 30 120 / 0.8)",
    },
    backdropFilter: "blur(24px)",
    fontFamily: font.sans,
    color: face.ink,
    transitionProperty: "box-shadow",
    transitionDuration: "600ms",
  },
  round: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: "3rem",
    height: "3rem",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: "50%",
    color: face.ink,
    backgroundColor: { default: "transparent", ":hover": face.touch },
    cursor: "pointer",
    touchAction: "manipulation",
    transform: { default: null, ":active": "scale(0.94)" },
    transitionProperty: "background-color, transform",
    transitionDuration: "150ms",
  },
  send: {
    color: "#fff",
    backgroundColor: { default: face.pill, ":hover": face.pillLit },
  },
  // As high as what is typed, up to a few lines; then it scrolls in itself.
  words: {
    flexGrow: 1,
    minWidth: 0,
    boxSizing: "border-box",
    minHeight: "3rem",
    maxHeight: "min(9.5rem, 30cqh)",
    margin: 0,
    paddingBlock: "11px",
    paddingInline: { default: "8px", [fits.tight]: "2px" },
    borderWidth: 0,
    backgroundColor: "transparent",
    color: face.ink,
    fontFamily: font.sans,
    fontSize: { default: "1.0625rem", [fits.narrow]: "1rem" },
    lineHeight: "1.625rem",
    resize: "none",
    outline: "none",
    fieldSizing: "content",
    scrollbarWidth: "none",
    caretColor: face.mark,
    "::placeholder": {
      color: face.soft,
      opacity: 1,
      whiteSpace: "nowrap",
      textOverflow: "ellipsis",
      overflow: "hidden",
    },
  },
  // Only to talk in: what it says, in the field's place.
  says: { alignSelf: "center", color: face.soft, minHeight: 0 },
  wave: {
    display: "flex",
    alignItems: "center",
    gap: "3px",
    height: "20px",
    color: "rgb(70 70 130 / 0.5)",
    transitionProperty: "color",
    transitionDuration: "300ms",
  },
  theirs: { color: face.mark },
  still: { display: "flex", gap: "5px" },
  stroke: {
    width: "4px",
    height: "17px",
    borderRadius: "9px",
    backgroundColor: "currentColor",
  },
  bar: {
    width: "3.5px",
    height: "20px",
    borderRadius: "9px",
    backgroundColor: "currentColor",
    transform: "scaleY(0.18)",
  },
});

/** How much of the voice each bar takes, so the four never move as one. */
const bars = [0.62, 1, 0.8, 0.5] as const;

/** The bars rise with whoever speaks: theirs while they may talk, his while he does. */
const waves =
  (loud: () => number) =>
  (wave: HTMLElement | null): (() => void) | undefined => {
    if (
      wave === null ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return undefined;
    }
    let frame = 0;
    let level = 0;
    const step = (now: number) => {
      level += (Math.min(1, loud()) - level) * 0.3;
      for (const [at, bar] of [...wave.children].entries()) {
        const sway = 0.75 + 0.25 * Math.sin(now / (90 + at * 23) + at * 1.7);
        const high = 0.18 + 0.82 * level * (bars[at] ?? 1) * sway;
        if (bar instanceof HTMLElement) {
          bar.style.transform = `scaleY(${high})`;
        }
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
    };
  };
const hearsThem = waves(() => micLevel() * 1.6);
const hearsHim = waves(() => Math.max(liveLevels().his * 2.2, voiceLevel()));

const Wave = ({ theirs }: { theirs: boolean }) => (
  <span
    aria-hidden="true"
    key={theirs ? "theirs" : "his"}
    ref={theirs ? hearsThem : hearsHim}
    {...stylex.props(styles.wave, theirs && styles.theirs)}
  >
    {bars.map((bar) => (
      <i key={bar} {...stylex.props(styles.bar)} />
    ))}
  </span>
);

/** A round button in the pill. */
const Round = ({
  label,
  icon,
  strong = false,
  pressed,
  onPress,
  children,
}: {
  label: string;
  icon?: IconData;
  strong?: boolean;
  pressed?: boolean;
  onPress: () => void;
  children?: React.ReactNode;
}) => (
  <button
    aria-label={label}
    aria-pressed={pressed}
    onClick={onPress}
    title={label}
    type="button"
    {...stylex.props(styles.round, strong && styles.send, focusRing)}
  >
    {icon === undefined ? children : <Icon icon={icon} />}
  </button>
);

/** What was typed, kept as it is while the pill is away (kept.ts keeps it as Damsko's fields do). */
const draftText = (): string =>
  draftNow()
    .filter((part) => typeof part === "string")
    .join("");

/** Their voice: how loud it is, and muted at a press; for whoever types, the way back to talking. */
const Voice = ({
  talking,
  theirTurn,
  onTalk,
}: {
  talking: boolean;
  theirTurn: boolean;
  onTalk: () => void;
}) => {
  const { t } = useLingui();
  const muted = useMicMuted();
  if (!talking) {
    return (
      <Round icon={MicIcon} label={t`Switch back to voice`} onPress={onTalk} />
    );
  }
  return muted ? (
    <Round
      icon={MicOffIcon}
      label={t`Turn your microphone on`}
      onPress={() => {
        muteMic(false);
      }}
    />
  ) : (
    <Round
      label={t`Mute your microphone`}
      onPress={() => {
        muteMic(true);
      }}
    >
      <Wave theirs={theirTurn} />
    </Round>
  );
};

/** What the empty pill says: whose turn it is, with a muted microphone shown first. */
const useSays = (
  talking: boolean,
  doing: LoopState["doing"],
  voiceOnly: boolean
): string => {
  const { t } = useLingui();
  const muted = useMicMuted();
  if (!(talking || voiceOnly)) {
    return t`Type your answer`;
  }
  if (muted) {
    return t`Your microphone is off`;
  }
  if (doing === "speaking") {
    return t`Stephen is talking`;
  }
  return voiceOnly ? t`I’m listening` : t`I’m listening, or type here`;
};

/** Why they can't talk, in the bar at the top as every error here is. */
const MicTrouble = ({
  micTrouble,
  fellBack,
}: {
  micTrouble: MicProblem | null;
  fellBack: boolean;
}) => {
  const { t } = useLingui();
  if (micTrouble === "blocked") {
    return <TopError>{t`Your browser blocked the microphone.`}</TopError>;
  }
  if (micTrouble !== null) {
    return (
      <TopError>
        {t`The microphone is not available here. Type your answer.`}
      </TopError>
    );
  }
  return fellBack ? (
    <TopError>
      {t`Talking isn’t working right now, so we switched to typing. Press the voice button to try again.`}
    </TopError>
  ) : null;
};

export const Composer = ({
  talking,
  voiceOnly = false,
  micTrouble,
  fellBack = false,
  doing,
  onSend,
  onTalk,
  onTyping,
  onType,
  onPause,
}: {
  /** They chose to talk, not to type. */
  talking: boolean;
  /** A research interview is spoken: nothing is typed in it. */
  voiceOnly?: boolean;
  /** Why there is no microphone while they type, if there isn't: the top bar says so. */
  micTrouble: MicProblem | null;
  /** Their voice conversation couldn't be had, so it went on typed by itself (loop.ts `fellBack`). */
  fellBack?: boolean;
  doing: LoopState["doing"];
  onSend: (text: string) => void;
  /** Back to talking, for whoever types now: the microphone is asked for again. */
  onTalk: () => void;
  /** They are typing: whoever they talk with waits for it. */
  onTyping: () => void;
  /** They went to type rather than talk (in the guide, for the conversation after it). */
  onType?: () => void;
  onPause: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  // What they were typing when the pill last went: it is drawn anew after a pause.
  const [text, setText] = useState(draftText);
  const says = useSays(talking, doing, voiceOnly);
  const shown = usePointedAt("answer");
  const field = useRef<HTMLTextAreaElement>(null);
  const typed = text.trim() !== "";
  // For whoever types the cursor is in it, so typing is all it takes.
  useEffect(() => {
    if (!talking) {
      field.current?.focus({ preventScroll: true });
    }
  }, [talking]);
  const write = (words: string) => {
    setText(words);
    holdDraft(words === "" ? [] : [words]);
  };
  const send = () => {
    if (typed) {
      onSend(text.trim());
      write("");
    }
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
      {...stylex.props(styles.pill, shown && pointed.at)}
    >
      <MicTrouble fellBack={fellBack} micTrouble={micTrouble} />
      <Voice
        onTalk={onTalk}
        talking={talking || voiceOnly}
        theirTurn={doing === "listening"}
      />
      {voiceOnly ? (
        <span {...stylex.props(styles.words, styles.says)}>{says}</span>
      ) : (
        <textarea
          aria-label={t({
            message: "Your answer",
            context: "the person interviewed",
          })}
          enterKeyHint="send"
          maxLength={turnAnswerMax}
          onChange={(event) => {
            write(event.target.value);
            if (event.target.value.trim() !== "") {
              onTyping();
            }
          }}
          onFocus={onType}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              send();
            }
          }}
          placeholder={says}
          ref={field}
          rows={1}
          value={text}
          {...stylex.props(styles.words)}
        />
      )}
      {typed ? (
        <Round icon={ArrowUpIcon} label={t`Send`} onPress={send} strong />
      ) : null}
      {typed || onPause === undefined ? null : (
        <Round
          label={voiceOnly ? t`Pause interview` : t`Pause`}
          onPress={onPause}
        >
          <span aria-hidden="true" {...stylex.props(styles.still)}>
            <i {...stylex.props(styles.stroke)} />
            <i {...stylex.props(styles.stroke)} />
          </span>
        </Round>
      )}
    </form>
  );
};

/** What they must know about saving: not kept yet and tried again, taken over by the copy kept elsewhere, or refused. */
export const SaveTrouble = () => {
  const { t } = useLingui();
  const save = useSaveState();
  let text: string | null = null;
  if (save.state === "retrying") {
    text = t`Not saved yet. Trying again.`;
  } else if (save.state === "elsewhere") {
    text = t`This interview went on in another window. You now see that one.`;
  } else if (save.state === "refused") {
    text = save.message;
  }
  // In the bar at the top, as every error here is.
  return <TopError>{text}</TopError>;
};
