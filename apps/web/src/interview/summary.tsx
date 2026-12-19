import { interviewLimits } from "@grasp-os/shared/interview-links";
import { Button } from "@grasp-os/ui/components/button";
import { ControlTooltip } from "@grasp-os/ui/components/tooltip";
import {
  Icon,
  PencilIcon,
  TrashIcon,
  ArrowRightIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  CheckIcon,
  PauseIcon,
  PlayIcon,
} from "@grasp-os/ui/lib/icons";
import { announce, nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";

import { workIcons } from "../work-icons/index.ts";
import { FrameContext } from "./band.tsx";
import { useProgress } from "./kept.ts";
import {
  agreeToSummary,
  changeSummary,
  closeSummaryChange,
  editSummaryPoint,
  onSettleEdit,
  removeSummaryPoint,
  pickSummaryPoint,
  restoreSummaryPoint,
  typingNow,
  useLoop,
} from "./loop.ts";
import { OrbPress } from "./orb.tsx";
import { useResearch } from "./research.tsx";
import { outline } from "./speech-cloud.ts";
import { StephenSpot } from "./stephen-spot.tsx";
import type { SummaryArt } from "./summary-art.ts";
import type { SummaryPick, Choice } from "./summary-picks.ts";
import { choiceSlots } from "./summary-picks.ts";
import { pointsOf, summaryIn, summaryPoints } from "./summary-points.ts";
import type { SummaryPoint } from "./summary-points.ts";
import { styles, washes, choiceStyles } from "./summary-styles.ts";
import { lineRow } from "./transcript-looks.stylex.ts";
import { useChoiceLabels } from "./words.ts";

type SummaryState = NonNullable<ReturnType<typeof useLoop>["summary"]>;

/** How a point's editor was closed: from the keyboard, the card takes the focus back. */
type Closed = "keyboard" | "pointer";

/**
 * A point open to put right in its own card: the words as they stand. Enter
 * keeps them, as does going elsewhere; Escape leaves them as they were.
 */
const PointEditor = ({
  id,
  number,
  text,
  onClose,
}: {
  id: string;
  number: number;
  text: string;
  onClose: (closed: Closed) => void;
}) => {
  const { t } = useLingui();
  const [words, setWords] = useState(text);
  // Closed once: as it goes, the field may still tell that it lost the focus.
  const closed = useRef(false);
  const close = (how: Closed, keep: boolean) => {
    if (closed.current) {
      return;
    }
    closed.current = true;
    if (keep) {
      editSummaryPoint(id, words);
    }
    onClose(how);
  };
  // Their yes to the summary, however it is pressed, is to what they were writing too.
  useEffect(() =>
    onSettleEdit(() => {
      close("pointer", true);
    })
  );
  return (
    <div
      {...stylex.props(styles.body)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          close("pointer", true);
        }
      }}
    >
      <textarea
        aria-label={t`Point ${number}`}
        autoFocus
        maxLength={interviewLimits.fact}
        onChange={(event) => {
          setWords(event.target.value);
          // He waits while they write, as he does for an answer.
          typingNow();
        }}
        onFocus={(event) => {
          const end = event.currentTarget.value.length;
          event.currentTarget.setSelectionRange(end, end);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) {
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            close("keyboard", false);
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            close("keyboard", true);
          }
        }}
        rows={1}
        value={words}
        {...stylex.props(styles.copy, styles.field)}
      />
      <span {...stylex.props(styles.tools)}>
        {[
          { keep: false, label: t`Cancel` },
          { keep: true, label: t`Save` },
        ].map(({ keep, label }) => (
          <Button
            key={label}
            onClick={(event) => {
              close(event.detail === 0 ? "keyboard" : "pointer", keep);
            }}
            // The field keeps the focus until the press itself: losing it would keep what Cancel leaves.
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            size="xs"
            variant="ghost"
          >
            {label}
          </Button>
        ))}
      </span>
    </div>
  );
};

const Choices = ({
  id,
  chosen,
  available,
  picks,
}: {
  id: string;
  chosen: Choice | undefined;
  available: number;
  picks: SummaryPick[];
}) => {
  const labels = useChoiceLabels();
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.tools)}>
      {(["drop", "keep"] as const).map((choice) => {
        const selected = choice === chosen;
        const icon = choice === "drop" ? ThumbsDownIcon : ThumbsUpIcon;
        const full =
          !chosen &&
          !picks.some((pick) => pick.choice === choice) &&
          picks.length >= available;
        return (
          <ControlTooltip
            key={choice}
            iconOnly={false}
            tooltip={
              full
                ? t`Your interview is full. You can’t add another preference.`
                : undefined
            }
          >
            <button
              aria-describedby={`statement-${id}`}
              type="button"
              aria-pressed={selected}
              aria-disabled={full}
              onClick={(event) => {
                event.stopPropagation();
                if (!full) {
                  pickSummaryPoint({ id, choice });
                }
              }}
              {...stylex.props(
                choiceStyles.option,
                selected && choiceStyles.selected,
                full && choiceStyles.disabled
              )}
            >
              <Icon icon={selected ? CheckIcon : icon} />
              {labels[choice]}
            </button>
          </ControlTooltip>
        );
      })}
    </div>
  );
};

const Art = ({ art, hero = false }: { art: SummaryArt; hero?: boolean }) => (
  <div {...stylex.props(styles.band, washes[art.hue], hero && styles.heroBand)}>
    <img
      aria-hidden="true"
      alt=""
      draggable={false}
      src={workIcons[art.icon]}
      {...stylex.props(styles.emblem, hero && styles.heroEmblem)}
    />
  </div>
);

const NumberLabel = ({ number }: { number: number }) => (
  <span aria-hidden="true" {...stylex.props(styles.number)}>
    {String(number).padStart(2, "0")}
  </span>
);

const NoteCard = ({
  point: { id, text, art },
  number,
  summary,
  restored,
  onRemoved,
  onWriting,
  available,
}: {
  point: SummaryPoint;
  number: number;
  summary: SummaryState;
  restored: boolean;
  onRemoved: (how: Closed) => void;
  onWriting: (id: string | null) => void;
  available: number;
}) => {
  const { t } = useLingui();
  const [state, setState] = useState<"resting" | "writing" | "back">(
    restored ? "back" : "resting"
  );
  const research = useResearch();
  const own = summary.points !== null && !summary.agreed;
  const only = summary.points?.length === 1;
  const picks = summary.picks ?? [];
  const chosen = picks.find((pick) => pick.id === id)?.choice;
  const writing = own && state === "writing";
  return (
    <li
      {...stylex.props(
        styles.point,
        styles.overview,
        lineRow,
        writing && styles.writing
      )}
    >
      <Art art={art} />
      <NumberLabel number={number} />
      {writing ? (
        <PointEditor
          id={id}
          number={number}
          text={text}
          onClose={(how) => {
            setState(how === "keyboard" ? "back" : "resting");
            onWriting(null);
          }}
        />
      ) : (
        <div {...stylex.props(styles.body)}>
          <p id={`statement-${id}`} {...stylex.props(styles.copy)}>
            {text}
          </p>
          {own ? (
            <>
              <button
                aria-label={t`Edit point ${number}`}
                autoFocus={state === "back"}
                onClick={() => {
                  setState("writing");
                  onWriting(id);
                }}
                type="button"
                {...stylex.props(styles.open)}
              >
                <span {...stylex.props(choiceStyles.edit, styles.quiet)}>
                  <Icon icon={PencilIcon} />
                </span>
              </button>
              <span {...stylex.props(styles.bin, styles.quiet)}>
                <Button
                  aria-label={t`Remove point ${number}`}
                  disabled={only}
                  focusableWhenDisabled
                  onClick={(event) => {
                    onRemoved(event.detail === 0 ? "keyboard" : "pointer");
                    removeSummaryPoint(id);
                    announce(t`Removed.`);
                  }}
                  size="icon-sm"
                  tooltip={
                    only ? t`Your summary needs at least one point.` : t`Remove`
                  }
                  variant="ghost"
                >
                  <Icon icon={TrashIcon} />
                </Button>
              </span>
              {research === null ? (
                <Choices
                  id={id}
                  chosen={chosen}
                  available={available}
                  picks={picks}
                />
              ) : null}
            </>
          ) : null}
        </div>
      )}
    </li>
  );
};

interface WhileChanging {
  clock?: ReactNode;
  onPause?: (() => void) | undefined;
  children?: ReactNode;
}

const SpeechCloud = ({ message }: { message: string }) => {
  const cloud = useRef<HTMLOutputElement>(null);
  useLayoutEffect(() => {
    const card = cloud.current;
    const path = card?.querySelector("path");
    if (!card || !path) {
      return nothing;
    }
    const fit = () => {
      const width = card.offsetWidth;
      const height = card.offsetHeight;
      path.setAttribute("d", outline(height, width, "right").path);
      path.setAttribute("transform", `translate(${width} 0) rotate(90)`);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(card);
    return () => {
      observer.disconnect();
    };
  }, []);
  return (
    <output ref={cloud} {...stylex.props(styles.cloud)}>
      <svg aria-hidden="true" {...stylex.props(styles.outline)}>
        <path />
      </svg>
      <span {...stylex.props(styles.message)}>{message}</span>
    </output>
  );
};

const Introduction = ({
  count,
  summary,
  writing,
  speaking,
  clock,
  onPause,
}: {
  count: number;
  summary: SummaryState;
  writing: boolean;
  speaking: boolean;
} & WhileChanging) => {
  const { t } = useLingui();
  const research = useResearch();
  const latest =
    research || summary.changing || writing ? undefined : summary.reaction;
  let message =
    summary.update ??
    (research === null
      ? t`Nothing is shared until you’ve reviewed and approved it.`
      : t`Does this look right to you?`);
  if (latest === "drop") {
    message = t`Got it. We’ll look at taking that one off your plate first.`;
  } else if (latest === "keep") {
    message = t`Noted. We’ll leave that one to you.`;
  }
  return (
    <div {...stylex.props(styles.intro)}>
      <div {...stylex.props(styles.heading)}>
        <div {...stylex.props(styles.count)}>
          {clock ?? t`${plural(count, { one: "# point", other: "# points" })}`}
        </div>
        <h1
          id="interview-summary"
          {...stylex.props(styles.title)}
        >{t`Here’s what I wrote down`}</h1>
      </div>
      <div {...stylex.props(styles.speaker)}>
        <SpeechCloud message={message} />
        <OrbPress label={t`Pause`} onPress={onPause}>
          <StephenSpot
            id="summary"
            state={speaking ? "speaking" : "idle"}
            step="talk"
            style={styles.stephen}
          />
        </OrbPress>
      </div>
    </div>
  );
};

// Follow his voice while he reads. A manual step takes over the pace. For
// longer interviews give a taste, then leave the whole collection to read.
const Spotlight = ({
  points,
  spoken,
  onFinish,
}: {
  points: SummaryPoint[];
  spoken: number | null;
  onFinish: () => void;
}) => {
  const { t } = useLingui();
  const [at, setAt] = useState(0);
  const [paused, setPaused] = useState(false);
  const count = points.length;
  const finish = useEffectEvent(onFinish);
  const following = useRef(false);
  const voiced = spoken !== null && count <= 6;
  const current = Math.min(
    count - 1,
    paused || count > 6 ? at : Math.max(at, spoken ?? 0)
  );

  const [presented, setPresented] = useState(current);
  const leaving = presented === current ? undefined : points[presented];
  const point = points[current];
  const last = current === count - 1;
  useLayoutEffect(() => {
    if (paused || voiced) {
      following.current = voiced && !paused;
      return nothing;
    }
    if (following.current) {
      finish();
      return nothing;
    }
    const timer = window.setTimeout(() => {
      if (last || count > 6) {
        finish();
      } else {
        setAt(current + 1);
      }
    }, 2600);
    return () => {
      window.clearTimeout(timer);
    };
  }, [count, current, last, paused, voiced]);
  if (!point) {
    return null;
  }
  return (
    <div {...stylex.props(styles.showcase)}>
      <div {...stylex.props(styles.progress)}>
        {count <= 6
          ? points.map(({ id }, index) => (
              <span
                key={id}
                {...stylex.props(
                  styles.dot,
                  index === current && styles.active
                )}
              />
            ))
          : null}
        <span {...stylex.props(styles.fraction)}>
          {current + 1} / {count}
        </span>
      </div>
      <div aria-live="polite" {...stylex.props(styles.deck)}>
        {[2, 1].map((ahead) =>
          current + ahead < count ? (
            <div
              key={ahead}
              aria-hidden="true"
              {...stylex.props(styles.behind, ahead === 2 && styles.left)}
            >
              <div
                {...stylex.props(
                  styles.band,
                  styles.heroBand,
                  washes[points[current + ahead]?.art.hue ?? "amber"]
                )}
              />
            </div>
          ) : null
        )}
        {[point, leaving].map((card) => {
          if (!card) {
            return null;
          }
          const outgoing = card === leaving;
          return (
            <div
              key={card.id}
              aria-hidden={outgoing}
              onAnimationEnd={(event) => {
                if (outgoing && event.target === event.currentTarget) {
                  setPresented(current);
                }
              }}
              {...stylex.props(
                styles.point,
                styles.hero,
                current > 0 && styles.advance,
                outgoing && styles.retire
              )}
            >
              <Art art={card.art} hero />
              <div {...stylex.props(styles.heroBody)}>
                <NumberLabel number={(outgoing ? presented : current) + 1} />
                <p {...stylex.props(styles.heroCopy)}>{card.text}</p>
              </div>
            </div>
          );
        })}
      </div>
      <div {...stylex.props(styles.controls)}>
        <Button variant="ghost" onClick={onFinish}>{t`Show all`}</Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={paused ? t`Continue` : t`Pause`}
          onClick={() => {
            setAt(current);
            setPaused(!paused);
          }}
        >
          <Icon icon={paused ? PlayIcon : PauseIcon} />
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            if (last) {
              onFinish();
            } else {
              setAt(current + 1);
              setPaused(true);
            }
          }}
        >
          {last ? t`See overview` : t`Next`}
          <Icon icon={ArrowRightIcon} />
        </Button>
      </div>
    </div>
  );
};

const SummaryCards = ({
  summary,
  spoken,
  speaking,
  available,
  children,
  clock,
  onPause,
  actions,
}: {
  summary: SummaryState;
  spoken: number | null;
  speaking: boolean;
  available: number;
  actions: ReactNode;
} & WhileChanging) => {
  const { t } = useLingui();
  const reduced = useReducedMotion();
  const [overview, setOverview] = useState(
    reduced || summary.changing || summary.agreed || summary.update !== null
  );
  const [removedBy, setRemovedBy] = useState<Closed>("pointer");
  const [restored, setRestored] = useState<string | null>(null);
  const [writing, setWriting] = useState<string | null>(null);
  const { removed } = summary;
  const book = useRef<HTMLElement>(null);
  const setCanvas = use(FrameContext)?.setCanvas;
  useLayoutEffect(() => {
    setCanvas?.(true);
    return () => {
      setCanvas?.(false);
    };
  }, [setCanvas]);
  const points = summary.points ?? pointsOf(summary.line, summary.round);
  const composer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (summary.changing) {
      composer.current?.scrollIntoView({
        block: "end",
        behavior: reduced ? "instant" : "smooth",
      });
    }
  }, [summary.changing, reduced]);
  const showAll = () => {
    if (book.current?.contains(document.activeElement) === true) {
      book.current.focus();
    }
    if (book.current) {
      book.current.scrollTop = 0;
    }
    setOverview(true);
  };
  if (reduced && !overview) {
    setOverview(true);
  }
  const { line } = summary;
  const previous = useRef(line);
  useLayoutEffect(() => {
    if (book.current && previous.current !== line) {
      book.current.scrollTop = 0;
      previous.current = line;
    }
  }, [line]);
  return (
    <section
      ref={book}
      tabIndex={-1}
      data-stephen-room=""
      aria-labelledby="interview-summary"
      {...stylex.props(styles.book)}
    >
      <div {...stylex.props(styles.page)}>
        <Introduction
          count={points.length}
          summary={summary}
          writing={writing !== null}
          speaking={speaking || !overview}
          clock={clock}
          onPause={onPause}
        />
        {overview ? (
          <>
            <ol
              {...stylex.props(
                styles.points,
                (points.length === 2 || points.length === 4) && styles.pairs
              )}
            >
              {points.map((point, index) => (
                <NoteCard
                  key={point.id}
                  point={point}
                  number={index + 1}
                  restored={point.id === restored}
                  onRemoved={setRemovedBy}
                  onWriting={setWriting}
                  available={available}
                  summary={summary}
                />
              ))}
            </ol>
            {removed === null || summary.agreed ? null : (
              <div {...stylex.props(styles.undo)}>
                {t`Removed.`}
                <Button
                  autoFocus={removedBy === "keyboard"}
                  key={removed.point.id}
                  onClick={() => {
                    setRestored(removed.point.id);
                    restoreSummaryPoint();
                  }}
                  size="xs"
                  variant="ghost"
                >{t`Undo`}</Button>
              </div>
            )}
            <div {...stylex.props(styles.actions)}>{actions}</div>
            {summary.changing ? (
              <div ref={composer} {...stylex.props(styles.composer)}>
                {children}
              </div>
            ) : null}
          </>
        ) : (
          <Spotlight points={points} spoken={spoken} onFinish={showAll} />
        )}
      </div>
    </section>
  );
};

const spokenPoint = (line: string, offset: number) => {
  const { from, to } = summaryIn(line);
  const { points } = summaryPoints(line.slice(from, to).trim());
  return Math.max(
    0,
    points.findLastIndex((point) => point.start < offset - from)
  );
};

export const SpokenSummary = (changing: WhileChanging) => {
  const loop = useLoop();
  const { summary } = loop;
  const { facts } = useProgress();
  const { t } = useLingui();
  if (summary === null) {
    return null;
  }
  const saying = loop.line === summary.line && loop.doing === "speaking";
  const spoken = saying ? spokenPoint(summary.line, loop.from) : null;
  return (
    <SummaryCards
      {...changing}
      summary={summary}
      spoken={spoken}
      speaking={loop.doing === "speaking"}
      available={choiceSlots(facts)}
      actions={
        !summary.asked || saying ? null : (
          <>
            <Button
              onClick={() => {
                agreeToSummary();
              }}
              size="lg"
              status={summary.agreed ? "loading" : "idle"}
            >{t`Yes, that's right`}</Button>
            <Button
              disabled={summary.agreed}
              onClick={summary.changing ? closeSummaryChange : changeSummary}
              size="lg"
              variant="outline"
            >
              {summary.changing ? t`Back` : t`Change something`}
            </Button>
          </>
        )
      }
    />
  );
};
