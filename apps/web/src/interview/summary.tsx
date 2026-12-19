import { interviewLimits } from "@grasp-os/shared/interview-links";
import { Button } from "@grasp-os/ui/components/button";
import {
  Icon,
  PencilIcon,
  TrashIcon,
  ArrowRightIcon,
  CheckIcon,
  PauseIcon,
  PlayIcon,
} from "@grasp-os/ui/lib/icons";
import { announce, nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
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
import type { CanPick, Choice } from "./summary-picks.ts";
import { availableChoices, nextChoice } from "./summary-picks.ts";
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
  choice,
  onPick,
}: {
  point: SummaryPoint;
  number: number;
  summary: SummaryState;
  restored: boolean;
  onRemoved: (how: Closed) => void;
  choice: Choice | undefined;
  onPick: (id: string, choice: Choice) => void;
}) => {
  const { t } = useLingui();
  const [state, setState] = useState<"resting" | "writing" | "back">(
    restored ? "back" : "resting"
  );
  const research = useResearch();
  const own = summary.points !== null && !summary.agreed;
  const only = summary.points?.length === 1;
  const labels = useChoiceLabels();
  const chosen =
    research === null
      ? summary.picks?.find((pick) => pick.id === id)?.choice
      : undefined;
  const writing = own && state === "writing";
  const edit = () => {
    setState("writing");
  };
  const overlay = useRef<HTMLButtonElement>(null);
  const pick = choice && (chosen ?? choice);
  return (
    <li
      {...stylex.props(
        styles.point,
        styles.overview,
        lineRow,
        pick && styles.invite,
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
                ref={overlay}
                aria-label={pick ? labels[pick] : t`Edit`}
                aria-describedby={`statement-${id}`}
                onClick={
                  pick
                    ? () => {
                        onPick(id, pick);
                      }
                    : edit
                }
                type="button"
                {...stylex.props(styles.open, pick && styles.clickable)}
              />
              <span
                {...stylex.props(styles.corner, styles.pencil, styles.quiet)}
              >
                <Button
                  aria-label={t`Edit point ${number}`}
                  autoFocus={state === "back"}
                  onClick={edit}
                  size="icon-sm"
                  variant="ghost"
                >
                  <Icon icon={PencilIcon} />
                </Button>
              </span>
              <span {...stylex.props(styles.corner, styles.bin, styles.quiet)}>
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
              {chosen ? (
                <button
                  type="button"
                  aria-pressed="true"
                  aria-describedby={`statement-${id}`}
                  onClick={(event) => {
                    if (event.detail === 0) {
                      overlay.current?.focus();
                    }
                    onPick(id, chosen);
                  }}
                  {...stylex.props(choiceStyles.badge)}
                >
                  <Icon icon={CheckIcon} />
                  {labels[chosen]}
                </button>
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

const SpeechCloud = ({
  message,
  action,
}: {
  message: string;
  action: ReactNode;
}) => {
  const cloud = useRef<HTMLDivElement>(null);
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
    <div ref={cloud} {...stylex.props(styles.cloud)}>
      <svg aria-hidden="true" {...stylex.props(styles.outline)}>
        <path />
      </svg>
      <output {...stylex.props(styles.message)}>
        <span key={message} {...stylex.props(styles.reply)}>
          {message}
        </span>
      </output>
      {action}
    </div>
  );
};

type Step = "present" | "review" | "full" | Choice;

const usePrompt = (summary: SummaryState, step: Step, seenRound: number) => {
  const { t } = useLingui();
  const research = useResearch();
  if (summary.agreed) {
    return t`Got it.`;
  }
  if (summary.changing) {
    return summary.update ?? t`What would you like to change?`;
  }
  if (summary.update !== null && summary.round !== seenRound) {
    return summary.update;
  }
  if (research !== null) {
    return t`Does this look right to you?`;
  }
  return {
    present: t`Here’s what I wrote down. Nothing is shared until you approve it.`,
    drop: t`Click the card that frustrates you most — we’ll tackle that first.`,
    keep: t`Got it. Now click the card that’s least relevant — or skip straight to approve.`,
    full: t`Your interview is full. You can still edit the cards or approve the summary.`,
    review: t`All set. Click any card to tweak the wording, or approve when it looks right.`,
  }[step];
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
    <div {...stylex.props(styles.showcase, current === 0 && styles.firstCard)}>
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

const pageSize = 8;

const useRanking = (
  summary: SummaryState,
  overview: boolean,
  available: CanPick
) => {
  const { t } = useLingui();
  const research = useResearch();
  const [skipped, setSkipped] = useState(false);
  const points = summary.points ?? [];
  const ranking =
    research === null &&
    !summary.agreed &&
    !summary.changing &&
    points.length > 1;
  const next =
    ranking && !skipped
      ? nextChoice(points, summary.picks ?? [], available)
      : "review";
  const step = !overview || !summary.points ? "present" : next;
  const choice = step === "drop" || step === "keep" ? step : undefined;
  // Back leaves a reply they already saw behind. A later reply has its own round.
  const [seenRound, setSeenRound] = useState(0);
  if (summary.changing && seenRound !== summary.round) {
    setSeenRound(summary.round);
  }
  const message = usePrompt(summary, step, seenRound);
  const action =
    choice || (ranking && skipped && step === "review") ? (
      <Button
        style={styles.skip}
        size="xs"
        variant="ghost"
        onClick={() => {
          setSeenRound(summary.round);
          setSkipped(!skipped);
        }}
      >
        {skipped ? t`Change picks` : t`Skip`}
      </Button>
    ) : null;
  const onPick = (id: string, value: Choice) => {
    setSeenRound(summary.round);
    setSkipped(false);
    pickSummaryPoint({ id, choice: value });
  };
  return { choice, message, action, onPick };
};

const useSummaryPage = (summary: SummaryState) => {
  const [page, setPage] = useState(0);
  const points = summary.points ?? pointsOf(summary.line, summary.round);
  const book = useRef<HTMLDivElement>(null);
  const goTo = (index: number) => {
    if (book.current?.contains(document.activeElement) === true) {
      book.current.focus();
    }
    if (book.current) {
      book.current.scrollTop = 0;
    }
    setPage(index);
  };
  const { line } = summary;
  const [previous, setPrevious] = useState(line);
  const pages = Math.ceil(points.length / pageSize);
  if (previous !== line) {
    setPrevious(line);
    setPage(0);
  } else if (page > 0 && page >= pages) {
    setPage(page - 1);
  }
  const shown = useRef({ line, page });
  useLayoutEffect(() => {
    if (
      book.current &&
      (shown.current.line !== line || shown.current.page !== page)
    ) {
      book.current.scrollTop = 0;
      shown.current = { line, page };
    }
  }, [line, page]);
  const start = page * pageSize;
  const visible = points.slice(start, start + pageSize);
  return { page, pages, goTo, setPage, book, points, start, visible };
};

const columns = (count: number) => {
  if (count === 1) {
    return styles.single;
  }
  if (count === 2 || count === 4) {
    return styles.pairs;
  }
  return count >= 7 && styles.quads;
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
  available: CanPick;
  actions: ReactNode;
} & WhileChanging) => {
  const { t } = useLingui();
  const reduced = useReducedMotion();
  const [overview, setOverview] = useState(
    reduced || summary.changing || summary.agreed || summary.update !== null
  );
  const [removedBy, setRemovedBy] = useState<Closed>("pointer");
  const [restored, setRestored] = useState<string | null>(null);

  const { removed } = summary;
  const setCanvas = use(FrameContext)?.setCanvas;
  useLayoutEffect(() => {
    setCanvas?.(true);
    return () => {
      setCanvas?.(false);
    };
  }, [setCanvas]);
  const composer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (summary.changing) {
      composer.current?.scrollIntoView({
        block: "end",
        behavior: reduced ? "instant" : "smooth",
      });
    }
  }, [summary.changing, reduced]);
  if (reduced && !overview) {
    setOverview(true);
  }
  const { page, pages, goTo, setPage, book, points, start, visible } =
    useSummaryPage(summary);
  const count = visible.length;
  const { choice, message, action, onPick } = useRanking(
    summary,
    overview,
    available
  );
  return (
    <section
      data-stephen-room=""
      aria-labelledby="interview-summary"
      {...stylex.props(styles.canvas)}
    >
      <div ref={book} tabIndex={-1} {...stylex.props(styles.book)}>
        <div {...stylex.props(styles.page, count >= 7 && styles.wide)}>
          <div {...stylex.props(styles.intro)}>
            <h1
              id="interview-summary"
              {...stylex.props(styles.title)}
            >{t`Here’s what I wrote down`}</h1>
            {clock}
            {removed === null || summary.agreed ? null : (
              <div {...stylex.props(styles.undo)}>
                {t`Removed.`}
                <Button
                  autoFocus={removedBy === "keyboard"}
                  key={removed.point.id}
                  onClick={() => {
                    setPage(Math.floor(removed.at / pageSize));
                    setRestored(removed.point.id);
                    restoreSummaryPoint();
                  }}
                  size="xs"
                  variant="ghost"
                >{t`Undo`}</Button>
              </div>
            )}
          </div>
          {overview ? (
            <>
              <ol
                start={start + 1}
                {...stylex.props(styles.points, columns(count))}
              >
                {visible.map((point, index) => (
                  <NoteCard
                    key={point.id}
                    point={point}
                    number={start + index + 1}
                    restored={point.id === restored}
                    onRemoved={setRemovedBy}
                    choice={choice}
                    onPick={onPick}
                    summary={summary}
                  />
                ))}
              </ol>
              {pages > 1 ? (
                <div {...stylex.props(styles.pagination)}>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={page === 0}
                    focusableWhenDisabled
                    onClick={() => {
                      goTo(page - 1);
                    }}
                  >{t`Previous`}</Button>
                  <span aria-live="polite">
                    {page + 1} / {pages}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={page === pages - 1}
                    focusableWhenDisabled
                    onClick={() => {
                      goTo(page + 1);
                    }}
                  >{t`Next`}</Button>
                </div>
              ) : null}
              <div {...stylex.props(styles.actions)}>{actions}</div>
              {summary.changing ? (
                <div ref={composer} {...stylex.props(styles.composer)}>
                  {children}
                </div>
              ) : null}
            </>
          ) : (
            <Spotlight
              points={points}
              spoken={spoken}
              onFinish={() => {
                goTo(0);
                setOverview(true);
              }}
            />
          )}
        </div>
      </div>
      <div {...stylex.props(styles.speaker)}>
        <SpeechCloud message={message} action={action} />
        <OrbPress label={t`Pause`} onPress={onPause}>
          <StephenSpot
            id="summary"
            state={speaking || !overview ? "speaking" : "idle"}
            step="talk"
            style={styles.stephen}
          />
        </OrbPress>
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
      available={availableChoices(
        facts,
        summary.points ?? [],
        summary.picks ?? []
      )}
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
