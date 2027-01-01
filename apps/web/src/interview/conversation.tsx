import { Text } from "@grasp-os/ui/components/text";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { TopError } from "../frame/top-error.tsx";
import { Cards } from "./cards.tsx";
import { Composer, SaveTrouble } from "./composer.tsx";
import { Foot, FootPress } from "./foot.tsx";
import { Guide } from "./guide.tsx";
import { useHisPart } from "./his-part.ts";
import { keepNow, update, useProgress } from "./kept.ts";
import { changeSummary, goOn, sendTyped, typingNow, useLoop } from "./loop.ts";
import { micProblem } from "./mic.ts";
import { useResearch } from "./research.tsx";
import { soundIsOn, useSaying } from "./speech.ts";
import { useSeat, useThrough } from "./stage/stage.tsx";
import { fits, room } from "./talk.stylex.ts";
import { Transcript, TranscriptButton } from "./transcript.tsx";
import type { Work } from "./working-line.tsx";

// The talk itself, after the yes: Stephen across from them, what is said on
// the window's edge beside him (transcript.tsx), and before him one thing
// only, the pill to answer in (composer.tsx). Nothing of what is said stands
// in front of him; on a phone the whole screen is his, and a button in the
// header opens the transcript over it. He comes through the glass first; then the rest is there.
// The engine (loop.ts, speech.ts, mic.ts) says, hears and decides whose turn
// it is; this only draws it. A press on Stephen pauses: he falls asleep where
// he sits, the clock waits, and another press goes on.

const styles = stylex.create({
  room: { position: "absolute", inset: 0 },
  // Stephen himself, to press: nothing of it is seen.
  him: {
    position: "absolute",
    insetBlockStart: { default: "4%", [fits.narrow]: 0 },
    insetInlineStart: {
      default: `calc((100% - ${room.paneWide}) / 2)`,
      [fits.narrow]: "50%",
    },
    width: {
      default: "min(66cqh, 50cqw)",
      [fits.narrow]: "88cqw",
    },
    height: {
      default: "calc(100% - 9rem)",
      [fits.narrow]: "calc(100% - 6rem)",
    },
    transform: "translateX(-50%)",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: "48px",
    backgroundColor: "transparent",
    cursor: "pointer",
    touchAction: "manipulation",
  },
  rests: {
    paddingBlock: space["2"],
    paddingInline: space["4"],
    borderRadius: "99px",
    backgroundColor: { default: null, [fits.narrow]: "#fff" },
    textAlign: "center",
  },
});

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

/** In the guide, they choose how to answer in the conversation after it. */
const choose = (mode: "talk" | "type"): void => {
  update((now) => ({ ...now, mode }));
  keepNow();
};

/** The pill they answer in, with what they must know about saving. */
const AnswerBox = ({
  guiding,
  onTalk,
  onPause,
}: {
  /** While he shows round: what they choose or type then is for the conversation after it. */
  guiding: boolean;
  onTalk: () => void;
  onPause: (() => void) | undefined;
}) => {
  const loop = useLoop();
  const voiceOnly = useResearch() !== null;
  const { mode } = useProgress();
  return (
    <>
      <SaveTrouble />
      <Composer
        doing={guiding ? "speaking" : loop.doing}
        fellBack={mode === "type" && loop.fellBack}
        micTrouble={mode === "type" ? micProblem() : null}
        onPause={onPause}
        onSend={sendTyped}
        onTalk={
          guiding
            ? () => {
                choose("talk");
              }
            : onTalk
        }
        onType={
          guiding
            ? () => {
                choose("type");
              }
            : undefined
        }
        onTyping={typingNow}
        talking={mode === "talk"}
        voiceOnly={voiceOnly}
      />
    </>
  );
};

/** They paused: he sleeps, and one press goes on. */
const Resting = ({ onResume }: { onResume: (() => void) | undefined }) => {
  const { t } = useLingui();
  return (
    <Foot name="rests">
      <span aria-live="polite" {...stylex.props(styles.rests)}>
        <Text as="span">{t`Take your time. We’ll pick up right here.`}</Text>
      </span>
      {onResume === undefined ? null : (
        <FootPress onPress={onResume}>{t`Continue`}</FootPress>
      )}
    </Foot>
  );
};

/** The box at the foot; while he shows round, in the guide's hands. */
const Asked = ({
  guiding,
  children,
}: {
  guiding: boolean;
  children: ReactNode;
}) =>
  guiding ? <Guide>{children}</Guide> : <Foot name="answer">{children}</Foot>;

const works: Record<ReturnType<typeof useLoop>["doing"], Work | null> = {
  idle: null,
  listening: "listens",
  speaking: "talks",
  thinking: "thinks",
};

/** How long his answer to a change stands once he said it, before the cards come back over it, in ms: read, where he isn't heard. */
const standsFor = (answer: string): number =>
  soundIsOn() ? 1200 : Math.min(8000, Math.max(2000, answer.length * 45));

/** The round of his summary whose answer to a change they had time for; none before he gave one. */
const useAnswerRead = (): number | null => {
  const { doing, summary } = useLoop();
  const [read, setRead] = useState<number | null>(null);
  const round = summary?.round ?? null;
  const answer = summary?.update ?? null;
  const said = doing === "listening";
  useEffect(() => {
    let timer: number | undefined;
    if (answer !== null && said) {
      timer = window.setTimeout(() => {
        setRead(round);
      }, standsFor(answer));
    }
    return () => {
      window.clearTimeout(timer);
    };
  }, [answer, round, said]);
  return answer === null ? round : read;
};

/**
 * He sums up, and what they said lies there on cards (cards.tsx) until they
 * say that something isn't there: then they tell him in the talk, and his
 * answer to it brings the cards back.
 */
const useSummaryAnswer = (onStage: boolean) => {
  const { summary } = useLoop();
  // The saying of his summary they chose to change.
  const [changingOf, setChangingOf] = useState<number | null>(null);
  const round = summary?.round ?? null;
  const read = useAnswerRead();
  // The conversation dropped or paused: the next summary counts from one again.
  if (round === null && changingOf !== null) {
    setChangingOf(null);
  }
  const due = onStage && round !== null && changingOf !== round;
  return {
    carded: due && read === round,
    // He answered: nothing is asked of them until the cards are back.
    answered: due && read !== round,
    change: () => {
      setChangingOf(round);
      changeSummary();
    },
  };
};

/** While they talk he sits across from them. */
const Across = () => {
  useSeat("across");
  return null;
};

/** What he says, to a screen reader, once he has said it: it comes into the region that is there already. */
const Aloud = ({ quiet }: { quiet: boolean }) => {
  const { doing, line, saying } = useLoop();
  return (
    <div aria-live="polite" {...stylex.props(visuallyHidden)}>
      {quiet || doing === "speaking" || line === "" ? null : (
        <p key={saying}>{line}</p>
      )}
    </div>
  );
};

/** An open dialog, alert dialog, menu or listbox that should handle Escape before the sheet. */
const openLayer =
  '[role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden]), [role="menu"]:not([hidden]), [role="listbox"]:not([hidden]), dialog[open]';

/** Why the phone transcript opens by itself: silent guide fallback, typed conversation, or neither. */
const whyOpen = (
  guiding: boolean,
  silent: boolean,
  typing: boolean
): "no" | "guide" | "type" => {
  if (guiding) {
    return silent ? "guide" : "no";
  }
  return typing ? "type" : "no";
};

/**
 * Whether the transcript is open where it has no room beside him: once they
 * press its button, and by itself when he isn't heard (typing, or a guide
 * whose audio fell back to silent), since what he says stands only there.
 */
const useTranscriptOpen = ({
  guiding,
  available,
}: {
  guiding: boolean;
  /** The sheet can actually be shown now (he is through and cards don't cover it). */
  available: boolean;
}) => {
  const { mode } = useProgress();
  const saying = useSaying();
  const silentNow = guiding && (!soundIsOn() || saying?.audible === false);
  // Once the guide falls back to silent, keep that through pauses between
  // sentences and steps so the sheet stays steady and a manual close sticks.
  const [silentGuide, setSilentGuide] = useState(silentNow);
  if (!guiding && silentGuide) {
    setSilentGuide(false);
  } else if (silentNow && !silentGuide) {
    setSilentGuide(true);
  }
  const why = whyOpen(guiding, silentGuide || silentNow, mode === "type");
  const want = why !== "no";
  const [chose, setChose] = useState({ why, open: want });
  if (chose.why !== why) {
    setChose({ why, open: want });
  }
  const open = chose.why === why ? chose.open : want;
  const listening = available && open;
  useEffect(() => {
    // Heard on window so focused editors, dialogs and menus handle Escape first.
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector(openLayer) !== null
      ) {
        return;
      }
      setChose({ why, open: false });
    };
    if (listening) {
      window.addEventListener("keydown", escape);
    }
    return () => {
      window.removeEventListener("keydown", escape);
    };
  }, [listening, why]);
  return {
    open,
    toggle: () => {
      setChose({ why, open: !open });
    },
  };
};

/** The conversation, from the first word of the guide to the last of the summary. */
export const Conversation = ({
  guiding = false,
  onTalk,
  paused = false,
  onResume,
  onPause,
  onCards,
}: {
  /** He shows round before the first question (guide.tsx). */
  guiding?: boolean;
  onTalk: () => void;
  /** They paused, where they were. */
  paused?: boolean;
  onResume?: () => void;
  /** They press Stephen, or the pause: it pauses. */
  onPause?: () => void;
  /** Whether the summary cards are on screen now (so the header offers Pause only then). */
  onCards?: (shown: boolean) => void;
}) => {
  const { t } = useLingui();
  const through = useThrough();
  const doing = useHisPart({ guiding, resting: paused });
  const { carded, answered, change } = useSummaryAnswer(!guiding && !paused);
  useEffect(() => {
    onCards?.(carded);
  }, [carded, onCards]);
  useEffect(
    () => () => {
      onCards?.(false);
    },
    [onCards]
  );
  const written = useTranscriptOpen({
    guiding,
    available: through && !carded,
  });
  const press = paused ? onResume : onPause;
  const work = doing === "sleeping" ? null : works[doing];
  return (
    <>
      <TurnTrouble />
      <div {...stylex.props(styles.room)}>
        <h1 {...stylex.props(visuallyHidden)}>{t`Your talk with Stephen`}</h1>
        <Aloud quiet={guiding || paused} />
        {press === undefined || !through || carded ? null : (
          // The pill's own pause, or Continue, larger: those are what the keyboard and a screen reader have.
          <button
            aria-hidden="true"
            onClick={press}
            tabIndex={-1}
            type="button"
            {...stylex.props(styles.him)}
          />
        )}
        {carded ? <Cards onChange={change} /> : <Across />}
        {through ? (
          <>
            {carded ? null : (
              <TranscriptButton
                onPress={() => {
                  written.toggle();
                }}
                open={written.open}
              />
            )}
            <Transcript
              away={carded}
              open={written.open && !carded}
              resting={paused}
              work={work}
            />
          </>
        ) : null}
        {paused ? <Resting onResume={onResume} /> : null}
        {paused || !through || carded || answered ? null : (
          <Asked guiding={guiding}>
            <AnswerBox guiding={guiding} onPause={onPause} onTalk={onTalk} />
          </Asked>
        )}
      </div>
    </>
  );
};
