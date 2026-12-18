import { Button } from "@grasp-os/ui/components/button";
import { Icon, MicIcon, MicOffIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { TopError } from "../frame/top-error.tsx";
import { Actions, UnderTray, useShell } from "./band.tsx";
import { Composer, SaveTrouble } from "./composer.tsx";
import { Countdown } from "./countdown.tsx";
import { Guide } from "./guide.tsx";
import { Heard } from "./heard.tsx";
import { keepNow, update, useProgress } from "./kept.ts";
import { changeSummary, goOn, sendTyped, typingNow, useLoop } from "./loop.ts";
import type { LoopState } from "./loop.ts";
import { micProblem, muteMic, useMicMuted } from "./mic.ts";
import { OrbPress, OrbWords, StephenOrb } from "./orb.tsx";
import { withLineText, withoutLine } from "./progress.ts";
import { useResearch } from "./research.tsx";
import { SpokenSummary, SummaryAnswer } from "./summary.tsx";
import { TalkBox, TalkRoom } from "./talk-room.tsx";

// The conversation, after the yes: in the tray Stephen on his stage and the
// minutes left, the transcript at its end (talk-room.tsx), in the card
// the answer box, spoken while it may be, typed
// otherwise. He is the pause himself: one press, and one more to go on.
// What he says is read in the transcript, word by word with his voice. A screen reader is told each line of his once, whole, as it
// rests. The engine (loop.ts, speech.ts, mic.ts) says, hears and decides
// whose turn it is; this only draws it. At the end he sums it up, and his
// summary takes the tray (summary.tsx): the one summary, also when the
// minutes are over.

const styles = stylex.create({
  // Spoken only: the mute in the middle under the tray.
  voiceOnly: { display: "flex", justifyContent: "center" },
});

/** Watches `element`'s height, telling it each time it changes; returns what stops it. */
const watchHeight = (
  element: HTMLElement,
  tell: (height: number) => void
): (() => void) => {
  const watch = new ResizeObserver(() => {
    tell(element.offsetHeight);
    // In landscape the keyboard can leave less than a question and a
    // multiline answer. Keep the focused editor and its Send button together.
    if (element.contains(document.activeElement)) {
      element.scrollIntoView({ block: "nearest" });
    }
  });
  watch.observe(element);
  if (element.parentElement !== null) {
    watch.observe(element.parentElement);
  }
  return () => {
    watch.disconnect();
  };
};

/**
 * Stephen on the stage while they talk, one press all over: it pauses, and
 * asleep it goes on. Out loud or typed, what he says is in the transcript;
 * here it is only told to a screen reader, each line once, as it rests.
 */
const Asking = ({
  paused,
  onPause,
  onResume,
}: {
  paused: boolean;
  /** They press his orb: it pauses. */
  onPause: (() => void) | undefined;
  /** They press his sleeping orb: it goes on. */
  onResume: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const loop = useLoop();
  const { lines } = useProgress();
  // Before his first line, as the conversation opens just after "let's get started": his orb
  // rests, never a thinking spin, so the start reads as him, not as something loading.
  const opening = lines.length === 0 && loop.doing === "thinking";
  const atRest = loop.doing === "speaking" ? "" : loop.line;
  return (
    <>
      <OrbPress
        label={paused ? t`Continue` : t`Pause`}
        onPress={paused ? onResume : onPause}
      >
        <StephenOrb
          asleep={paused}
          step="talk"
          {...(opening ? { doing: "idle" as const } : {})}
        />
        {/* Asleep, he is the one way on: it says so. */}
        {paused ? <OrbWords>{t`Continue`}</OrbWords> : null}
      </OrbPress>
      <div aria-live="polite" {...stylex.props(visuallyHidden)}>
        {paused ? t`Paused` : atRest}
      </div>
    </>
  );
};

/** What they say as it is heard, until it is a line of the transcript. */
const HeardNow = () => {
  const { said } = useLoop();
  // How many lines of theirs the transcript holds: one more, and what stands here goes there.
  const sent = useProgress().lines.filter(
    ({ from }) => from === "person"
  ).length;
  return <Heard sent={sent} text={said?.waiting === true ? said.text : ""} />;
};

/** The conversation can't go on: why, in the bar at the top, as every error here, never as his line, with a way to try again where that can help. */
const TurnTrouble = () => {
  const { t } = useLingui();
  const { trouble } = useLoop();
  return (
    <TopError
      action={
        trouble?.again === true ? { label: t`Try again`, run: goOn } : undefined
      }
    >
      {trouble?.message}
    </TopError>
  );
};

/** In the guide, they choose to type in the conversation after it. */
const chooseType = (): void => {
  update((now) => ({ ...now, mode: "type" }));
  keepNow();
};

/** In the guide, they choose to talk in the conversation after it after all. */
const chooseTalk = (): void => {
  update((now) => ({ ...now, mode: "talk" }));
  keepNow();
};

/**
 * Spoken only (a research interview): the way to mute themselves for a
 * moment; never a box to type in, nor a way to switch to one.
 */
const VoiceOnlyBox = () => {
  const { t } = useLingui();
  const muted = useMicMuted();
  return (
    <div {...stylex.props(styles.voiceOnly)}>
      <SaveTrouble />
      <Button
        onClick={() => {
          muteMic(!muted);
        }}
        variant={muted ? "secondary" : "outline"}
      >
        <Icon icon={muted ? MicOffIcon : MicIcon} />
        {muted ? t`Unmute` : t`Mute`}
      </Button>
    </div>
  );
};

/** The box in the card, with what they must know about saving. */
const AnswerBox = ({
  guiding,
  onTalk,
}: {
  /**
   * While the guide tells about it: drawn as it will be, and its switch to
   * typing already works (what they type waits for the conversation).
   */
  guiding: boolean;
  onTalk: () => void;
}) => {
  const { t } = useLingui();
  const loop = useLoop();
  const { mode } = useProgress();
  return (
    <div data-guide="answer">
      <SaveTrouble />
      <Composer
        micTrouble={mode === "type" ? micProblem() : null}
        fellBack={mode === "type" && loop.fellBack}
        // In the guide it is drawn as it will be while he talks: spoken, at rest.
        doing={guiding ? "speaking" : loop.doing}
        line={loop.saying}
        onSend={sendTyped}
        // In the guide, what they choose is for the conversation after it: typed, it opens
        // without sound and with the box to type in; talking again, out loud.
        onTalk={guiding ? chooseTalk : onTalk}
        {...(guiding ? { onType: chooseType } : {})}
        onTyping={typingNow}
        placeholder={t`Type your answer…`}
        talking={mode === "talk"}
      />
    </div>
  );
};

/**
 * Their answer to his summary, in the box's place: whether it stands there,
 * and the way to change something in it, which brings the box back until he
 * answers that; a new summary of his asks afresh.
 */
const useSummaryAnswer = (summary: LoopState["summary"]) => {
  // The saying of his summary they chose to change: its answer comes back once he answers that.
  const [changingOf, setChangingOf] = useState<number | null>(null);
  const round = summary?.round ?? null;
  return {
    changing: round !== null && changingOf === round,
    change: () => {
      setChangingOf(round);
      changeSummary();
    },
  };
};

/** The conversation, or the summary it ends on, and the box under the tray. */
export const Conversation = ({
  guiding = false,
  left,
  onTalk,
  paused = false,
  onResume,
  onPause,
}: {
  /** The quick look round before the first question, on the same stage (guide.tsx). */
  guiding?: boolean;
  /** Seconds left. */
  left: number;
  onTalk: () => void;
  /**
   * Paused, in place (the owner's asks, 2026-11-26 and 27): his orb falls
   * asleep where it stood, slowly. Nothing else moves: the transcript stays
   * as it was, what was said is kept, and the clock waits.
   */
  paused?: boolean;
  onResume?: () => void;
  /** They press his orb (Ruben: the orb is the pause). */
  onPause?: () => void;
}) => {
  useShell();

  /** How tall the box stood before the pause, so the tray over its place stays as it was. */
  const [boxHeight, setBoxHeight] = useState(0);
  const { lines, mode } = useProgress();
  const loop = useLoop();
  // His summary, once he begins it, has the whole tray; not while they pause in it.
  const summary = guiding || paused ? null : loop.summary;
  const { changing, change } = useSummaryAnswer(summary);
  // Its answer stands in the foot, in the box's place, unless they change something in it.
  const answering = summary !== null && !changing;
  const slot = (element: HTMLDivElement | null) =>
    paused || element === null ? undefined : watchHeight(element, setBoxHeight);
  // A research interview is spoken only: no box to type in.
  const research = useResearch();
  const box =
    research === null ? (
      <AnswerBox
        guiding={guiding}
        // Afresh once the guide is done, with the cursor in the box for whoever types.
        key={guiding ? "guide" : "asking"}
        onTalk={onTalk}
      />
    ) : (
      <VoiceOnlyBox />
    );
  const typing = mode === "type";
  const clock = <Countdown left={left} />;
  const answerBox = (
    <TalkBox height={paused ? boxHeight : null} ref={slot}>
      {paused || answering ? null : box}
    </TalkBox>
  );
  return (
    <>
      <TurnTrouble />
      {summary === null ? (
        <TalkRoom
          box={answerBox}
          // The minutes count from his first question, not while he shows them round.
          clock={guiding ? null : clock}
          heard={paused ? null : <HeardNow />}
          lines={lines}
          lit={guiding && typing}
          onEdit={(at, text) => {
            // Kept at once, as a removal is: their own words, put right.
            update((now) => withLineText(now, at, text));
            keepNow();
          }}
          onRemove={(at) => {
            // Kept at once: removing can't wait for the next save.
            update((now) => withoutLine(now, at));
            keepNow();
          }}
          paused={paused}
          typing={typing}
        >
          {guiding ? (
            <Guide onPause={onPause} typing={typing} />
          ) : (
            <Asking onPause={onPause} onResume={onResume} paused={paused} />
          )}
        </TalkRoom>
      ) : (
        <SpokenSummary
          // What they say to change is seen being heard here too: the stage isn't there.
          heard={changing ? <HeardNow /> : null}
          // And the conversation goes on: its minutes, and the press on him that pauses it.
          {...(changing ? { clock, onPause } : {})}
        />
      )}
      {answering ? (
        <Actions>
          <SummaryAnswer onChange={change} />
        </Actions>
      ) : null}
      {changing ? <UnderTray>{answerBox}</UnderTray> : null}
    </>
  );
};
