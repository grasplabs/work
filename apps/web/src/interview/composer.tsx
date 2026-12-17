import { turnAnswerMax } from "@grasp-os/shared/interview-turn";
import {
  PromptInput,
  PromptInputBody,
  PromptInputButton,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  PromptInputVoice,
} from "@grasp-os/ui/components/prompt-input";
import { AudioWaveformIcon, Icon } from "@grasp-os/ui/lib/icons";
import { size } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { TopError } from "../frame/top-error.tsx";
import { loadVoiceHill } from "../voice/voice-hill-load.ts";
import { useSaveState } from "./kept.ts";
import type { LoopState } from "./loop.ts";
import { micLevel, muteMic, useMicMuted } from "./mic.ts";
import type { MicProblem } from "./mic.ts";

// The box under the tray, as wide as it is (prototype `interview-view.tsx`, `Composer` and
// `ChatBox`): Damsko's PromptInput, as in any chat. Enter sends,
// Shift+Enter starts a new line, and an answer stops at the most the
// notes read of one. For whoever chose to talk, the card is a spoken conversation
// (PromptInputVoice) while Stephen talks or thinks and while he listens:
// one slim row with the sound as a field of light, the
// way to mute themselves for a moment, and the way to type instead, which
// brings the box back at once for the rest of his line. The product hears
// and speaks (mic.ts, speech.ts); the card only draws what it is told. What
// they say stands on the stage as it is heard (heard.tsx), and in the
// transcript once kept.

const styles = stylex.create({
  // Long answers scroll inside the editor, leaving its Send button in view.
  editor: {
    maxHeight: {
      default: size.promptInputHeight,
      "@container interview (max-height: 32rem)": "max(3rem, 22cqh)",
    },
  },
  // As wide as the tray over it, not the width Damsko gives a box that stands alone.
  card: { width: "100%", maxWidth: "none" },
  // Only the card: the light Damsko throws over its edge would lie on the page as a strip of dots.
  edge: { clipPath: `inset(calc(-1 * ${size.ringWidth}))` },
});

/** Whether `target` is in the box's text, where they type. */
const inText = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest('[data-slot="prompt-input-body"]') !== null;

/** Whether a PromptInput's value holds anything but spaces. */
const holdsWords = (value: readonly unknown[]): boolean =>
  value.some((part) => typeof part !== "string" || part.trim() !== "");

/**
 * The conversation, spoken, in the card's place: the microphone theirs to
 * mute, and "Type instead" as the way out. The card answers their voice
 * alone: while Stephen talks or thinks its field lies flat, and no time
 * runs in it, for the minutes left stand over Stephen.
 */
const Spoken = ({
  doing,
  onType,
}: {
  doing: LoopState["doing"];
  onType: () => void;
}) => {
  const muted = useMicMuted();
  const listening = doing === "listening";
  return (
    <PromptInputVoice
      muted={muted}
      onClose={onType}
      onMutedChange={muteMic}
      sample={() => ({ level: listening ? micLevel() : 0 })}
      status={listening ? "listening" : "speaking"}
      timed={false}
    />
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
  const [typed, setTyped] = useState(false);
  // The line during which they asked to type instead: the box stays until his next, or "Talk".
  const [typing, setTyping] = useState<number | null>(null);
  // While they are in the box it stays theirs, his next line or not: it never goes from under
  // their cursor, nor hands their focus to the mute as it goes.
  const [inBox, setInBox] = useState(false);
  const typingOn = typing === line || (typing !== null && inBox);
  const spoken = talking && !typed && !typingOn && doing !== "idle";
  return (
    <div
      onBlur={(event) => {
        if (!inText(event.relatedTarget)) {
          setInBox(false);
        }
      }}
      onFocus={(event) => {
        setInBox(inText(event.target));
      }}
    >
      <div {...stylex.props(styles.edge)}>
        <PromptInput
          compact
          style={styles.card}
          voiceField={loadVoiceHill}
          maxLength={turnAnswerMax}
          onSubmit={({ text }) => {
            const trimmed = text.trim();
            if (trimmed !== "") {
              onSend(trimmed);
            }
          }}
          onValueChange={(value) => {
            const holds = holdsWords(value);
            setTyped(holds);
            if (holds) {
              onTyping();
            }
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
            <Spoken
              doing={doing}
              onType={() => {
                setTyping(line);
                onType?.();
              }}
            />
          ) : (
            <>
              <PromptInputBody>
                <PromptInputTextarea
                  style={styles.editor}
                  aria-label={t({
                    message: "Your answer",
                    context: "the person interviewed",
                  })}
                  // The cursor is in the box, so typing is all it takes.
                  autoFocus
                  placeholder={placeholder}
                />
              </PromptInputBody>
              <PromptInputFooter>
                <PromptInputTools>
                  <PromptInputButton
                    aria-label={t`Switch back to voice`}
                    onClick={() => {
                      if (talking) {
                        setTyping(null);
                      } else {
                        onTalk();
                      }
                    }}
                    tooltip={t`Switch back to voice`}
                  >
                    <Icon icon={AudioWaveformIcon} />
                  </PromptInputButton>
                </PromptInputTools>
                <PromptInputSubmit />
              </PromptInputFooter>
            </>
          )}
        </PromptInput>
      </div>
    </div>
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
