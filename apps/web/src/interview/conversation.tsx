import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, MicIcon, MicOffIcon } from "@grasp-os/ui/lib/icons";
import { fadeIn, visuallyHidden } from "@grasp-os/ui/lib/styles";
import { font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { TopError } from "../frame/top-error.tsx";
import { Composer, SaveTrouble } from "./composer.tsx";
import { Guide } from "./guide.tsx";
import { Heard } from "./heard.tsx";
import { keepNow, update, useProgress } from "./kept.ts";
import { changeSummary, goOn, sendTyped, typingNow, useLoop } from "./loop.ts";
import { micProblem, muteMic, useMicMuted } from "./mic.ts";
import { orbStyles, OrbPress, StephenOrb } from "./orb.tsx";
import { withLineText, withoutLine } from "./progress.ts";
import { useResearch } from "./research.tsx";
import { questionOf } from "./spoken.tsx";
import { SpokenSummary } from "./summary.tsx";
import { Transcript } from "./transcript.tsx";
import { useInterviewWords } from "./words.ts";

// The transcript carries the conversation. With it closed, someone typing
// still needs the current turn to answer, including the lead-in.

/** From this wide the transcript has room beside the stage. */
export const besideQuery = "(min-width: 80rem)";
const compact = "@container interview (max-height: 40rem)";
const short = "@container interview (max-height: 32rem)";
const beside = `@media ${besideQuery}`;

const styles = stylex.create({
  // Keep the question above the editor when a phone is sideways or its
  // keyboard takes half the screen. The orb remains the pause button.
  typed: {
    flexDirection: { default: "column", [short]: "row" },
    justifyContent: "center",
    gap: { default: space["5"], [compact]: space["2"] },
  },
  typedOrb: {
    zoom: { default: 1, [compact]: 0.55, [short]: 0.45 },
    flexShrink: 0,
  },
  // The stage takes the window; the transcript, when open, a column at its end.
  room: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    flexGrow: 1,
    minHeight: 0,
    boxSizing: "border-box",
    width: "100%",
    paddingInline: { default: space["4"], [media.sm]: space["10"] },
    paddingBlockEnd: {
      default: space["3"],
      [media.sm]: space["6"],
      [short]: space["2"],
    },
    // Even with a keyboard and an error bar together, both the question
    // and the bottom of the composer must be reachable.
    overflowY: "auto",
  },
  // The stage stays where it stood, in the middle of the window: the transcript takes the room
  // at its end, and the same room is left at its start, so opening it moves nothing.
  roomBeside: {
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [beside]: "minmax(18rem, 1fr) minmax(0, 44rem) minmax(18rem, 1fr)",
    },
    columnGap: space["10"],
  },
  // Closed, the transcript's column is no box at all, so the stage keeps the room's one row.
  transcriptClosed: { display: "contents" },
  centreBeside: { gridColumn: { default: null, [beside]: "2" } },
  // The transcript's column: at the window's end, at most as wide as a chat reads well.
  transcriptBeside: {
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    width: "100%",
    maxWidth: { default: null, [beside]: "26rem" },
    justifySelf: { default: null, [beside]: "end" },
    gridColumn: { default: null, [beside]: "3" },
  },
  centre: {
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    width: "100%",
    maxWidth: "44rem",
    marginInline: "auto",
  },
  // On a narrow window the open transcript takes the stage's place.
  hiddenNarrow: { display: { default: "none", [beside]: "flex" } },
  stage: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    flexGrow: 1,
    minHeight: { default: 0, [short]: "7rem" },
    overflowY: "auto",
    paddingBlock: {
      default: space["6"],
      "@media (max-height: 760px)": space["2"],
    },
  },
  centred: { justifyContent: "safe center" },
  // Keep the guide's landmarks in place.
  lead: {
    flexShrink: 1,
    flexBasis: { default: "28%", "@media (max-height: 760px)": "6%" },
    minHeight: 0,
  },
  // His summary: fills the stage so its list scrolls down near the foot, with no room kept over it.
  summary: {
    overflowY: "hidden",
    paddingBlockStart: space["2"],
    paddingBlockEnd: 0,
  },
  question: {
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["2"],
    textAlign: "center",
    // No word left alone on a line of its own.
    textWrap: "balance",
  },
  speaker: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["5"],
    width: "100%",
  },
  composer: { flexShrink: 0, paddingBlockStart: space["2"] },
  // Spoken only: their words over it as they are heard, and the mute in the middle under them.
  voiceOnly: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
  },
  // The room their words take over the box as they talk (heard.tsx: three lines and a half, and
  // its gap), less what the stage and the box keep already: the line over it never runs under them.
  heardRoom: {
    flexShrink: { default: 0, [short]: 1 },
    height: `calc(3.5 * ${font.textBaseLine} + ${space["3"]} - ${space["6"]})`,
  },
  // Paused, the box's place keeps the box's height: the orb above it stays where it stood.
  slot: { flexShrink: 0 },
  slotHeld: (height: number) => ({ minHeight: height }),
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

/** The only written prompt when the transcript is put away in a typed interview. */
const TypedPrompt = ({ line }: { line: string }) => {
  const asked = questionOf(line);
  const before = asked === null ? "" : line.slice(0, asked.at).trim();
  return (
    <div aria-live="polite" {...stylex.props(styles.question)}>
      {before === "" ? null : <Text color="muted">{before}</Text>}
      <Heading level={1} size="sm">
        {asked?.question ?? line}
      </Heading>
    </div>
  );
};

const Asking = ({
  transcript,
  paused = false,
  changing,
  onChange,
  onPause,
  onResume,
}: {
  transcript: boolean;
  /** They press his orb: it pauses. */
  onPause?: (() => void) | undefined;
  /** They press his sleeping orb: it goes on. */
  onResume?: (() => void) | undefined;
  paused?: boolean;
  /** They chose to change something in his summary. */
  changing: boolean;
  onChange: () => void;
}) => {
  const { t } = useLingui();
  const loop = useLoop();
  const { mode, lines } = useProgress();
  // Before his first line, as the conversation opens just after "let's get started": his orb
  // rests, never a thinking spin, so the start reads as him, not as something loading.
  const opening = lines.length === 0 && loop.doing === "thinking";
  const prompt = mode === "type" && !transcript;
  if (!paused && loop.summary !== null) {
    return <SpokenSummary changing={changing} onChange={onChange} />;
  }
  return (
    <div {...stylex.props(styles.speaker, prompt && styles.typed)}>
      <div {...stylex.props(prompt && styles.typedOrb)}>
        <OrbPress
          label={paused ? t`Continue` : t`Pause`}
          onPress={paused ? onResume : onPause}
        >
          <StephenOrb asleep={paused} doing={opening ? "idle" : loop.doing} />
          {paused && (
            <span aria-hidden="true" {...stylex.props(orbStyles.pill, fadeIn)}>
              {t`Continue`}
            </span>
          )}
        </OrbPress>
      </div>
      {prompt && !paused && loop.line !== "" && (
        <TypedPrompt line={loop.line} />
      )}
      {!paused && !prompt ? (
        // What he says is still given to a screen reader, once it rests.
        <div aria-live="polite" {...stylex.props(visuallyHidden)}>
          {loop.doing === "speaking" ? "" : loop.line}
        </div>
      ) : null}
    </div>
  );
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
 * Spoken only (a research interview): what they say as it is heard, and the way to mute
 * themselves for a moment; never a box to type in, nor a way to switch to one.
 */
const VoiceOnlyBox = () => {
  const { t } = useLingui();
  const { said } = useLoop();
  const muted = useMicMuted();
  // How many lines of theirs the transcript holds: one more, and what stands over it goes there.
  const sent = useProgress().lines.filter(
    ({ from }) => from === "person"
  ).length;
  return (
    <div {...stylex.props(styles.composer, styles.voiceOnly)}>
      <SaveTrouble />
      <Heard sent={sent} text={said?.waiting === true ? said.text : ""} />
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

/** The box at the bottom, with what they must know about saving over it. */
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
  const words = useInterviewWords();
  const { mode } = useProgress();
  return (
    <div data-guide="answer" {...stylex.props(styles.composer)}>
      <SaveTrouble />
      <Composer
        micTrouble={mode === "type" ? micProblem() : null}
        fellBack={mode === "type" && loop.fellBack}
        // In the guide it is drawn as it will be while he talks: spoken, at rest.
        doing={guiding ? "speaking" : loop.doing}
        line={loop.saying}
        names={words.tag}
        onSend={sendTyped}
        // In the guide, what they choose is for the conversation after it: typed, it opens
        // without sound and with the box to type in; talking again, out loud.
        onTalk={guiding ? chooseTalk : onTalk}
        {...(guiding ? { onType: chooseType } : {})}
        onTyping={typingNow}
        placeholder={t`Type your answer…`}
        said={loop.said}
        talking={mode === "talk"}
      />
    </div>
  );
};

/** The room: the stage and its foot in the middle, the transcript at its end when open. */
const Room = ({
  transcript,
  alone,
  children,
}: {
  /** The transcript is open. */
  transcript: boolean;
  /** No room beside the stage: the transcript takes its place. */
  alone: boolean;
  children: ReactNode;
}) => {
  const progress = useProgress();
  return (
    <div {...stylex.props(styles.room, transcript && styles.roomBeside)}>
      <div
        inert={alone}
        {...stylex.props(
          styles.centre,
          transcript && styles.hiddenNarrow,
          transcript && styles.centreBeside
        )}
      >
        {children}
      </div>
      <div
        {...stylex.props(
          transcript ? styles.transcriptBeside : styles.transcriptClosed
        )}
      >
        <Transcript
          alone={alone}
          lines={progress.lines}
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
          open={transcript}
        />
      </div>
    </div>
  );
};

/**
 * His summary on the stage: whether its answer stands in the box's place,
 * and whether they chose to change something in it. Its answer stands under it, and the box only
 * comes back once they want to change something; a new summary of his asks
 * afresh.
 */
const useSummaryAnswer = (onStage: boolean) => {
  const { summary } = useLoop();
  // The saying of his summary they chose to change: its answer comes back once he answers that.
  const [changingOf, setChangingOf] = useState<number | null>(null);
  const round = summary?.round ?? null;
  const changing = round !== null && changingOf === round;
  return {
    answered: onStage && round !== null && !changing,
    changing,
    change: () => {
      setChangingOf(round);
      changeSummary();
    },
  };
};

/** The conversation: the stage, and the box at its foot. */
export const Conversation = ({
  guiding = false,
  transcript,
  alone,
  onTalk,
  paused = false,
  onResume,
  onPause,
}: {
  /** The quick look round before the first question, in the questions' place (guide.tsx). */
  guiding?: boolean;
  transcript: boolean;
  alone: boolean;
  onTalk: () => void;
  /**
   * Paused, in place (the owner's asks, 2026-11-26 and 27): his orb falls
   * asleep where it stood, slowly, one word under it says so, and the box at
   * the foot is a quiet button to go on. Nothing else moves: the transcript
   * stays as it was, what was said is kept, and the clock waits.
   */
  paused?: boolean;
  onResume?: () => void;
  /** They press his orb: it pauses (Ruben: the orb is the pause). */
  onPause?: () => void;
}) => {
  const slot = useRef<HTMLDivElement>(null);
  /** How tall the box stood before the pause, so the orb above its place stays where it stood. */
  const [boxHeight, setBoxHeight] = useState(0);
  useEffect(() => {
    const element = slot.current;
    return paused || element === null
      ? undefined
      : watchHeight(element, setBoxHeight);
  }, [paused]);
  const summing = useLoop().summary !== null && !paused;
  // A research interview is spoken only: no box to type in.
  const box =
    useResearch() === null ? (
      <AnswerBox
        guiding={guiding}
        // Afresh once the guide is done, with the cursor in the box for whoever types.
        key={guiding ? "guide" : "asking"}
        onTalk={onTalk}
      />
    ) : (
      <VoiceOnlyBox />
    );
  // Over his summary the box gives way to its answer, unless they change something in it.
  const { answered, changing, change } = useSummaryAnswer(!guiding && !paused);
  return (
    <>
      <TurnTrouble />
      <Room alone={alone} transcript={transcript}>
        <div
          {...stylex.props(
            styles.stage,
            !guiding && styles.centred,
            summing && styles.summary
          )}
        >
          {guiding && <div aria-hidden="true" {...stylex.props(styles.lead)} />}
          {guiding && !paused ? (
            <Guide onPause={onPause} />
          ) : (
            <Asking
              transcript={transcript}
              changing={changing}
              onChange={change}
              onPause={onPause}
              onResume={onResume}
              paused={paused}
            />
          )}
        </div>
        {answered ? null : (
          <div aria-hidden="true" {...stylex.props(styles.heardRoom)} />
        )}
        <div
          ref={slot}
          {...stylex.props(styles.slot, paused && styles.slotHeld(boxHeight))}
        >
          {paused || answered ? null : box}
        </div>
      </Room>
    </>
  );
};
