import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, MicIcon, MicOffIcon } from "@grasp-os/ui/lib/icons";
import { fadeIn, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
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
import type { LoopState } from "./loop.ts";
import { micProblem, muteMic, useMicMuted } from "./mic.ts";
import { OrbPress, StephenOrb } from "./orb.tsx";
import { withLineText, withoutLine } from "./progress.ts";
import { useResearch } from "./research.tsx";
import { useSaidOf } from "./speech.ts";
import { questionOf, wordsOf } from "./spoken.tsx";
import { SpokenSummary } from "./summary.tsx";
import { Transcript } from "./transcript.tsx";
import { useInterviewWords } from "./words.ts";

// The conversation, after the yes: one thing in the middle of the window,
// Stephen's line, large, in the serif of what Grasp says, over it the
// minutes left, alone; at its foot Damsko's PromptInput, spoken while it
// may be (PromptInputVoice), typed otherwise. His words stream in as he
// says them: whole words, each fading in once, opacity only, on the
// library's `ui` duration and its in-and-out curve, a word not yet said
// keeping its room so the line never reflows; under reduced motion words
// show as they arrive. Their pace is his voice's, or the pace of speech
// without sound. As the streaming spec has it (grasplabs/damsko#54), the
// moving words are hidden from a screen reader, and the whole line is
// said to it once, when it rests. The engine (loop.ts, speech.ts, mic.ts) says, hears
// and decides whose turn it is; this only draws it. What was said before is
// in the transcript, beside the stage on a wide window, in its place on a
// narrow one. At the end he sums it up in the same place (summary.tsx):
// the one summary, also when the minutes are over.

/** From this wide the transcript has room beside the stage. */
export const besideQuery = "(min-width: 80rem)";
const compact = "@container interview (max-height: 40rem)";
const short = "@container interview (max-height: 32rem)";
const beside = `@media ${besideQuery}`;

// Each word comes out of a soft blur as it fades in, slower than it takes him to say the next,
// so the words run into each other as one stream rather than ticking in one at a time: the
// same motion as their own words over the box (heard.tsx).
const stream = stylex.create({
  word: {
    opacity: 1,
    filter: "blur(0)",
    transitionProperty: {
      default: "opacity, filter",
      [media.reducedMotion]: "none",
    },
    // Quick, so each word lands on his word, not drifting in after it ("too smooth").
    transitionDuration: "200ms",
    transitionTimingFunction: duration.ease,
  },
  unseen: { opacity: 0, filter: "blur(2px)" },
});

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
  // Typed: what he says around his question, then the question, one under the other.
  asked: {
    display: "flex",
    flexDirection: "column",
    gap: { default: space["3"], [short]: space["1"] },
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
  // The stage: his line a little above the middle of the room the card leaves, where the eye
  // rests. Its top stands still there: as the line grows while he says it, and the text under
  // the title comes, it grows downwards, and nothing already shown moves.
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
  // The room over the line: a share of the stage, given up first when the line needs it.
  lead: {
    flexGrow: 0,
    flexShrink: 1,
    // Less on a short window (1280x640): the line and the box need the room.
    flexBasis: { default: "28%", "@media (max-height: 760px)": "6%" },
    minHeight: 0,
  },
  // His summary: fills the stage so its list scrolls down near the foot, with no room kept over it.
  stageCentred: {
    justifyContent: "safe center",
    overflowY: "hidden",
    paddingBlockStart: space["2"],
    paddingBlockEnd: 0,
  },
  leadGone: { flexBasis: 0 },
  question: {
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["5"],
    textAlign: "center",
    // No word left alone on a line of its own.
    textWrap: "balance",
  },
  /** The orb's room while paused: the word under it takes no room, so the orb stays where it stood. */
  held: { position: "relative" },
  // His orb and his summary share one place: as he begins the summary, the orb steps back where
  // it stood and the summary comes up over it, so nothing jumps.
  stack: {
    display: "grid",
    justifyItems: "center",
    alignItems: "start",
    width: "100%",
  },
  stackSumming: {
    flexGrow: 1,
    minHeight: 0,
    maxHeight: "100%",
    gridTemplateRows: "minmax(0, 1fr)",
    gridTemplateColumns: "minmax(0, 1fr)",
    alignItems: "stretch",
  },
  layer: {
    gridArea: "1 / 1",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["5"],
    width: "100%",
    opacity: 1,
    transform: "scale(1)",
    transitionProperty: {
      default: "opacity, transform, visibility",
      [media.reducedMotion]: "opacity, visibility",
    },
    transitionDuration: duration.open,
    transitionTimingFunction: duration.ease,
  },
  layerSumming: {
    minHeight: 0,
    height: "100%",
    justifyContent: "safe center",
  },
  stepsBack: {
    opacity: 0,
    transform: "scale(0.92)",
    visibility: "hidden",
    pointerEvents: "none",
  },
  // The pill on his sleeping orb, as the guide's "I'm ready" (guide.tsx `orbWords`).
  orbPill: {
    position: "absolute",
    paddingBlock: space["2"],
    paddingInline: space["5"],
    borderRadius: "999px",
    backgroundColor: colors.primary,
    color: colors.primaryForeground,
    fontSize: "1rem",
    fontWeight: 500,
    whiteSpace: "nowrap",
    boxShadow: "0 6px 24px rgb(0 0 0 / 0.18)",
    pointerEvents: "none",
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

/**
 * `text` as it stands in a line being said: it starts at `from` in that
 * line, and `said` of the line is said; -1 when the line rests, all shown.
 */
const Streamed = ({
  text,
  from = 0,
  said,
}: {
  text: string;
  from?: number;
  said: number;
}) => (
  <>
    {/* The moving words are only seen; the words at rest are what a screen reader is given, once. */}
    <span aria-hidden="true">
      {wordsOf(text).map(({ word, start }) => (
        <span
          key={start}
          {...stylex.props(
            stream.word,
            said >= 0 && said <= from + start && stream.unseen
          )}
        >
          {word}
        </span>
      ))}
    </span>
    {said < 0 ? <span {...stylex.props(visuallyHidden)}>{text}</span> : null}
  </>
);

/** A line of his that asks nothing, on the stage: whole, large, no text under it. */
const SaidLine = ({ line, said }: { line: string; said: number }) => (
  <Heading level={1} size="xl">
    <Streamed said={said} text={line} />
  </Heading>
);

/**
 * His question, as the screen shows it: whole at once, fading in. Typed, nobody hears what he says
 * around it, so that stands over it, smaller, to be read (77 of 100 simulated people missed it
 * with only the question there): the question stays what the eye lands on.
 */
const AskedLine = ({
  question,
  before = "",
}: {
  question: string;
  before?: string;
}) => (
  <div {...stylex.props(fadeIn, styles.asked)}>
    {before === "" ? null : <Text color="muted">{before}</Text>}
    {/* A size down under a lead-in, so both fit a short window (1280x640) with the box. */}
    <Heading level={1} size={before === "" ? "xl" : "lg"}>
      <Streamed said={-1} text={question} />
    </Heading>
  </div>
);

/** What stands on the stage of his line: his question (typed, with what he says round it), or his line. */
const shownOf = (
  loop: Pick<LoopState, "line" | "doing">,
  talking: boolean,
  said: number
): ReactNode => {
  const asked = questionOf(loop.line);
  if (asked !== null) {
    return (
      <AskedLine
        key={asked.question}
        question={asked.question}
        // Typed, the rest of his turn too: without sound it is nowhere else on the stage.
        {...(talking ? {} : { before: loop.line.slice(0, asked.at).trim() })}
      />
    );
  }
  return !talking || loop.doing !== "speaking" ? (
    <SaidLine line={loop.line} said={said} />
  ) : null;
};

/**
 * The stage while they talk; the minutes left stand in the header
 * (page.tsx). Out loud he talks as people do, taking up what they said
 * before he asks; the screen shows only the question, in one plain
 * sentence, so voice and screen are two things that belong together, not
 * the same words twice. Until the question is there, nothing new stands:
 * no words that are taken away again. Typing too, the question alone is
 * the main text, never text under it: what they answer is plain at a
 * glance (the owner's ask, 2026-11-26). A line that asks nothing is shown
 * whole.
 */
const Asking = ({
  paused = false,
  changing,
  onChange,
  onPause,
  onResume,
}: {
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
  const saidOf = useSaidOf(loop.line);
  // While he says it, its words come one by one; once said, or waiting, they all stand.
  const said = loop.doing === "speaking" ? Math.max(loop.from, saidOf, 0) : -1;
  const shown = shownOf(loop, mode === "talk", said);
  // Talking, his orb alone stands in the middle, alive to the conversation, and what was said
  // is in the transcript beside it (the owner's ask, 2026-11-26). Typing, nobody hears him: his
  // question stands under it, to be read.
  const talking = mode === "talk";
  if (paused) {
    // Paused where it stood: the same orb falls asleep, with the guide's pill on it, "Continue",
    // to press (Grasp, 2026-11-30): not a word under it that says what is plain.
    return (
      <div aria-live="polite" {...stylex.props(styles.question, styles.held)}>
        <OrbPress label={t`Continue`} onPress={onResume}>
          <StephenOrb asleep step="talk" />
          <span aria-hidden="true" {...stylex.props(styles.orbPill, fadeIn)}>
            {t`Continue`}
          </span>
        </OrbPress>
      </div>
    );
  }
  // His summary, once he begins it: the one summary, what he says, big where his orb stood.
  const summing = loop.summary !== null;
  return (
    <div {...stylex.props(styles.stack, summing && styles.stackSumming)}>
      <div
        aria-hidden={summing}
        {...stylex.props(
          styles.layer,
          !talking && styles.typed,
          summing && styles.stepsBack
        )}
      >
        <div {...stylex.props(!talking && styles.typedOrb)}>
          <OrbPress label={t`Pause`} onPress={summing ? undefined : onPause}>
            <StephenOrb
              // His summary stands where he stood: he makes room for it.
              here={!summing}
              step="talk"
              {...(opening ? { doing: "idle" as const } : {})}
            />
          </OrbPress>
        </div>
        {talking || summing || loop.line === "" || shown === null ? null : (
          <div
            aria-live="polite"
            key={loop.saying}
            {...stylex.props(styles.question)}
          >
            {shown}
          </div>
        )}
        {talking && !summing && loop.line !== "" ? (
          // What he says is still given to a screen reader, once it rests.
          <div aria-live="polite" {...stylex.props(visuallyHidden)}>
            {loop.doing === "speaking" ? "" : loop.line}
          </div>
        ) : null}
      </div>
      {summing ? (
        <div {...stylex.props(styles.layer, styles.layerSumming)}>
          <SpokenSummary changing={changing} onChange={onChange} />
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

/** Where the stage puts what is on it: his summary, once he begins it, on its middle, with no room kept over it. */
const useSummaryPlace = (paused: boolean) => {
  const summing = useLoop().summary !== null && !paused;
  return summing
    ? {
        stage: stylex.props(styles.stage, styles.stageCentred),
        lead: stylex.props(styles.lead, styles.leadGone),
      }
    : { stage: stylex.props(styles.stage), lead: stylex.props(styles.lead) };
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
  const placed = useSummaryPlace(paused);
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
        <div {...placed.stage}>
          <div aria-hidden="true" {...placed.lead} />
          {guiding && !paused ? (
            <Guide onPause={onPause} />
          ) : (
            <Asking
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
