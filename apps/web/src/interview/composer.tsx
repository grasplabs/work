import { turnAnswerMax } from "@grasp-os/shared/interview-turn";
import { Button } from "@grasp-os/ui/components/button";
import type {
  VoiceField,
  VoiceFieldMode,
} from "@grasp-os/ui/components/prompt-input-voice-field";
import { useI18n } from "@grasp-os/ui/lib/i18n";
import {
  AudioWaveformIcon,
  Icon,
  MicIcon,
  MicOffIcon,
  ArrowUpIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { announce, nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { ringInsetMarker } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState, useRef, useEffect, useLayoutEffect } from "react";
import type { Ref } from "react";

import { TopError } from "../frame/top-error.tsx";
import { loadVoiceHill } from "../voice/voice-hill-load.ts";
import { ground } from "./interview.stylex.ts";
import { useSaveState } from "./kept.ts";
import type { LoopState } from "./loop.ts";
import { micLevel, muteMic, useMicMuted } from "./mic.ts";
import type { MicProblem } from "./mic.ts";

// A single row, anchored at its foot. The canvas owns only the space left by
// the two controls, including when their labels change language.
const styles = stylex.create({
  card: {
    display: "flex",
    alignItems: "flex-end",
    gap: space["1"],
    paddingInline: space["1"],
    paddingBlock: "1px",
    minHeight: "48px",
    boxSizing: "border-box",
    margin: 0,
    backgroundColor: colors.muted,
    borderWidth: size.hairline,
    borderColor: colors.border,
    borderStyle: "solid",
    borderRadius: { default: space["6"], [media.lg]: radius.lg },
    cornerShape: { default: "round", [media.lg]: radius.shape },
    outline: {
      default: "none",
      ":has(textarea:focus-visible)": `${size.hairline} solid ${colors.ring}`,
    },
    overflow: "hidden",
  },
  wave: {
    flex: "1 1 0",
    minWidth: 0,
    height: "44px",
    marginInlineEnd: space["2"],
    pointerEvents: "none",
    "--damsko-primary": ground.jade,
    "--damsko-ring": ground.jade,
  },
  editor: {
    flex: "1 1 0",
    minWidth: 0,
    // Keep the breathing room outside the scrollport, so a fifth line
    // scrolls the first completely out of view.
    minHeight: "24px",
    maxHeight: "clamp(24px, 22cqh - 20px, 96px)",
    paddingBlock: 0,
    marginBlock: "10px",
    paddingInline: space["2"],
    boxSizing: "border-box",
    fontFamily: font.sans,
    fontSize: { default: "16px", [media.sm]: "15px" },
    lineHeight: "24px",
    color: colors.foreground,
    backgroundColor: "transparent",
    borderWidth: 0,
    resize: "none",
    outline: "none",
    fieldSizing: "content",
  },
  growing: {
    height: "var(--answer-height, 48px)",
    transitionProperty: { default: "height", [media.reducedMotion]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
});

// Measure the field at its native line breaks. Only the frame eases to the
// new height, so measuring again never feeds the transition back into itself.
const fitAnswer = (field: HTMLTextAreaElement | null) => {
  const form = field?.form;
  if (!field || !form) {
    return nothing;
  }
  const fit = () => {
    form.style.setProperty("--answer-height", `${field.offsetHeight + 24}px`);
  };
  fit();
  const watch = new ResizeObserver(fit);
  watch.observe(field);
  return () => {
    watch.disconnect();
    form.style.removeProperty("--answer-height");
  };
};

const Spoken = ({
  doing,
  muteRef,
  onType,
}: {
  doing: LoopState["doing"];
  muteRef: Ref<HTMLButtonElement>;
  onType: () => void;
}) => {
  const { speechButton, voice } = useI18n().promptInput;
  const muted = useMicMuted();
  const canvas = useRef<HTMLCanvasElement>(null);
  const still = useReducedMotion();
  const active = doing === "listening" ? "listening" : "speaking";
  const mode = useRef<VoiceFieldMode>(active);
  const hill = useRef<VoiceField | null>(null);
  const turn = voice[active];
  useEffect(() => {
    announce(turn);
  }, [turn]);
  useLayoutEffect(() => {
    mode.current = muted ? "muted" : active;
    hill.current?.mode(mode.current);
  }, [muted, active]);
  useEffect(() => {
    const wave = canvas.current;
    if (!wave) {
      return nothing;
    }
    let gone = false;
    const draw = async () => {
      let start;
      try {
        start = await loadVoiceHill();
      } catch {
        // Voice and its controls still work if the drawing cannot load.
        return;
      }
      if (gone) {
        return;
      }
      const field = start(wave, {
        sample: () => ({
          level: mode.current === "listening" ? micLevel() : 0,
        }),
        still,
      });
      hill.current = field;
      field.mode(mode.current);
      field.run(true);
    };
    void draw();
    return () => {
      gone = true;
      hill.current?.stop();
      hill.current = null;
    };
  }, [still]);
  return (
    <>
      <canvas aria-hidden="true" ref={canvas} {...stylex.props(styles.wave)} />
      <Button
        ref={muteRef}
        data-guide="mute"
        size="icon-lg"
        variant="ghost"
        aria-label={muted ? speechButton.unmute : speechButton.mute}
        onClick={() => {
          muteMic(!muted);
        }}
      >
        <Icon icon={muted ? MicOffIcon : MicIcon} />
      </Button>
      <Button data-guide="type" size="lg" variant="ghost" onClick={onType}>
        {voice.close}
      </Button>
    </>
  );
};

export const Composer = ({
  placeholder,
  talking,
  micTrouble,
  fellBack = false,
  doing,
  line,
  onSend,
  onTalk,
  onTyping,
  onType,
}: {
  placeholder: string;
  /** They chose to talk, not to type. */
  talking: boolean;
  /** Why there is no microphone while they type, if there isn't: the top bar says so. */
  micTrouble: MicProblem | null;
  /** Their voice conversation couldn't be had, so it went on typed by itself (loop.ts `fellBack`). */
  fellBack?: boolean;
  doing: LoopState["doing"];
  /** Which of his lines is on screen. */
  line: number;
  onSend: (text: string) => void;
  /** Back to talking, for whoever types now: the microphone is asked for again. */
  onTalk: () => void;
  /** They are typing: whoever they talk with waits for it. */
  onTyping: () => void;
  /** They chose to type instead, beyond this line too (in the guide, for the conversation after it). */
  onType?: () => void;
}) => {
  const { t } = useLingui();
  // Whether something is typed: the card is spoken only while the box is empty.
  const [draft, setDraft] = useState("");
  // The same, read and set at once: a double click, or Enter and a click, in one tick sends once.
  const unsent = useRef("");
  const typed = draft.trim() !== "";
  // The line during which they asked to type instead: the box stays until his next, or "Talk".
  const [typing, setTyping] = useState<number | null>(null);
  // While they are in the box it stays theirs, his next line or not: it never goes from under
  // their cursor, nor hands their focus to the mute as it goes.
  const [inBox, setInBox] = useState(false);
  const typingOn = typing === line || (typing !== null && inBox);
  const spoken = talking && !typed && !typingOn && doing !== "idle";
  const answer = useRef<HTMLTextAreaElement>(null);
  const mute = useRef<HTMLButtonElement>(null);
  const focusMute = useRef(false);
  useLayoutEffect(() => {
    if (!spoken) {
      return fitAnswer(answer.current);
    }
    // Only an explicit switch should move focus into the voice controls.
    if (focusMute.current) {
      focusMute.current = false;
      mute.current?.focus();
    }
    return nothing;
  }, [spoken]);
  const words = useI18n().promptInput;
  const typeInstead = () => {
    setTyping(line);
    onType?.();
  };
  const write = (text: string) => {
    unsent.current = text;
    setDraft(text);
  };
  const send = () => {
    const text = unsent.current.trim();
    if (text !== "") {
      write("");
      answer.current?.focus();
      onSend(text);
    }
  };
  return (
    <form
      data-interview-composer=""
      {...stylex.props(styles.card, ringInsetMarker, !spoken && styles.growing)}
      aria-label={spoken ? words.voice.label : undefined}
      onBlurCapture={(event) => {
        // Moving to a button in the box must leave it mounted for the click.
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setInBox(false);
          focusMute.current = false;
        }
      }}
      onKeyDownCapture={(event) => {
        if (spoken && event.key === "Escape") {
          event.preventDefault();
          typeInstead();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {/* No microphone: said in the top bar, like every error here; the voice button in the card asks again. */}
      {micTrouble === null ? null : (
        <TopError>
          {micTrouble === "blocked"
            ? t`Your browser blocked the microphone.`
            : t`The microphone is not available here. Type your answer.`}
        </TopError>
      )}
      {micTrouble === null && fellBack ? (
        <TopError>
          {t`Talking isn’t working right now, so we switched to typing. Press the voice button to try again.`}
        </TopError>
      ) : null}
      {spoken ? (
        <Spoken doing={doing} muteRef={mute} onType={typeInstead} />
      ) : (
        <>
          <Button
            size="icon-lg"
            variant="ghost"
            aria-label={t`Switch back to voice`}
            onMouseDown={(event) => {
              // Some browsers blur the field without focusing the button.
              event.preventDefault();
            }}
            onClick={() => {
              focusMute.current = true;
              // What stands in the box would keep it there: pressed, it is voice they want.
              write("");
              setTyping(null);
              setInBox(false);
              // Typing, or the conversation dropped while they talked: he is reached again.
              if (!talking || doing === "idle") {
                onTalk();
              }
            }}
          >
            <Icon icon={AudioWaveformIcon} />
          </Button>
          <textarea
            ref={answer}
            aria-label={t({
              message: "Your answer",
              context: "the person interviewed",
            })}
            autoFocus
            placeholder={placeholder}
            maxLength={turnAnswerMax}
            rows={1}
            value={draft}
            onFocus={() => {
              focusMute.current = false;
              setInBox(true);
            }}
            onChange={(event) => {
              const text = event.currentTarget.value;
              // They type on: voice coming back later never takes their focus.
              focusMute.current = false;
              write(text);
              if (text.trim() !== "") {
                onTyping();
              }
            }}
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
            {...stylex.props(styles.editor)}
          />
          <Button
            variant="ghost"
            size="icon-lg"
            type="submit"
            disabled={!typed}
            focusableWhenDisabled
            aria-label={words.submit}
          >
            <Icon icon={ArrowUpIcon} />
          </Button>
        </>
      )}
    </form>
  );
};

/** What they must know about saving, over the box: not kept yet and tried again, taken over by the copy kept elsewhere, or refused. */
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
