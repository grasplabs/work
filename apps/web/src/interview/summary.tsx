import { interviewLimits } from "@grasp-os/shared/interview-links";
import { Button } from "@grasp-os/ui/components/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import {
  Icon,
  PencilIcon,
  TrashIcon,
  UndoIcon,
  ArrowRightIcon,
  CheckIcon,
} from "@grasp-os/ui/lib/icons";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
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
import { splitCardText } from "./card-text.ts";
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
import { inkWords, outline } from "./speech-cloud.ts";
import { StephenSpot } from "./stephen-spot.tsx";
import type { SummaryArt } from "./summary-art.ts";
import type { CanPick, Choice } from "./summary-picks.ts";
import { availableChoices, nextChoice } from "./summary-picks.ts";
import { pointsOf, summaryIn, summaryPoints } from "./summary-points.ts";
import type { SummaryPoint } from "./summary-points.ts";
import {
  Gloss,
  isAbout,
  isSnapping,
  SnappingHand,
  SnapSky,
  useSnap,
  useTurn,
} from "./summary-snap.tsx";
import type { Snapping } from "./summary-snap.tsx";
import { styles, washes, choiceStyles } from "./summary-styles.ts";
import { lineRow } from "./transcript-looks.stylex.ts";
import { WordsInCloud } from "./words-in-cloud.tsx";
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
  const body = useRef<HTMLDivElement>(null);
  // The card grows with what they write, up to the field's own height: Save stays in view.
  useLayoutEffect(() => {
    const card = body.current;
    if (!card) {
      return nothing;
    }
    const watch = new ResizeObserver(() => {
      card.scrollIntoView({ block: "nearest" });
    });
    watch.observe(card);
    return () => {
      watch.disconnect();
    };
  }, []);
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
      ref={body}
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

const Art = ({
  art,
  number,
  hero = false,
  lit = false,
}: {
  art: SummaryArt;
  number: number;
  hero?: boolean;
  lit?: boolean;
}) => (
  <div {...stylex.props(styles.band, washes[art.hue], hero && styles.heroBand)}>
    <span aria-hidden="true" {...stylex.props(styles.number)}>
      {String(number).padStart(2, "0")}
    </span>
    <img
      aria-hidden="true"
      alt=""
      draggable={false}
      src={workIcons[art.icon]}
      {...stylex.props(styles.emblem, hero && styles.heroEmblem)}
    />
    <Gloss on={lit} />
  </div>
);

/** What a card says: its headline, and what the sentence goes on to say. */
const Statement = ({
  id,
  text,
  hero = false,
}: {
  id?: string;
  text: string;
  hero?: boolean;
}) => {
  const { title, detail } = splitCardText(text);
  return (
    <div
      id={id}
      data-statement=""
      {...stylex.props(styles.statement, hero && styles.heroStatement)}
    >
      <h2 {...stylex.props(styles.headline, hero && styles.heroHeadline)}>
        {title}
      </h2>
      {detail === null ? null : (
        <>
          {" "}
          <p {...stylex.props(styles.detail, hero && styles.heroDetail)}>
            {detail}
          </p>
        </>
      )}
    </div>
  );
};

/** In the card that just changed, or is about to: it comes into view. */
const InView = ({ on }: { on: boolean }) => {
  const mark = useRef<HTMLSpanElement>(null);
  const reduced = useReducedMotion();
  const show = useEffectEvent(() => {
    mark.current?.parentElement?.scrollIntoView({
      block: "nearest",
      behavior: reduced ? "instant" : "smooth",
    });
  });
  useEffect(() => {
    if (on) {
      show();
    }
  }, [on]);
  return <span ref={mark} hidden />;
};

const NoteCard = ({
  point: { id, text, art },
  number,
  summary,
  restored,
  changed,
  snap,
  onRemoved,
  choice,
  onPick,
}: {
  point: SummaryPoint;
  number: number;
  summary: SummaryState;
  restored: boolean;
  /** It is the one that changed last: they see it do so. */
  changed: boolean;
  /** He is changing cards with a snap of his fingers, this one among them or not. */
  snap: Snapping | null;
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
  const { card, turning, landed, unseen } = useTurn(id, snap);
  return (
    <li
      ref={card}
      data-turning={turning}
      {...stylex.props(
        styles.point,
        styles.overview,
        lineRow,
        pick && styles.invite,
        writing && styles.writing,
        unseen && styles.unseen
      )}
    >
      <Art art={art} lit={landed} number={number} />
      <InView key={text} on={changed} />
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
          <Statement id={`statement-${id}`} text={text} />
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
                {...stylex.props(styles.cover, pick && styles.clickable)}
              />
              <span {...stylex.props(styles.corner, styles.quiet)}>
                <Button
                  aria-label={t`Edit point ${number}`}
                  autoFocus={state === "back"}
                  onClick={edit}
                  size="icon-sm"
                  variant="ghost"
                >
                  <Icon icon={PencilIcon} />
                </Button>
                <Button
                  aria-label={t`Remove point ${number}`}
                  disabled={only}
                  focusableWhenDisabled
                  onClick={(event) => {
                    onRemoved(event.detail === 0 ? "keyboard" : "pointer");
                    removeSummaryPoint(id);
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
  /** What they answer him with, in his cloud. */
  children?: ReactNode;
}

/** What he says now, let out word by word; `onStreaming` hears whether the words still come. */
const Said = ({
  message,
  begun,
  onStreaming,
}: {
  message: string;
  begun: boolean;
  onStreaming: (streaming: boolean) => void;
}) => {
  const words = useRef<HTMLSpanElement>(null);
  const reduced = useReducedMotion();
  useLayoutEffect(() => {
    const said = words.current;
    if (!begun || reduced || !said) {
      return nothing;
    }
    const { animations, until } = inkWords(said, 160);
    onStreaming(true);
    const timer = window.setTimeout(() => {
      onStreaming(false);
    }, until);
    return () => {
      window.clearTimeout(timer);
      onStreaming(false);
      // Cut off, what is left of it stands at once.
      for (const animation of animations) {
        animation.finish();
      }
    };
  }, [begun, reduced, onStreaming]);
  return (
    <span ref={words}>
      <WordsInCloud text={message} />
    </span>
  );
};

const SpeechCloud = ({
  message,
  saying,
  begun,
  onStreaming,
  children,
}: {
  message: string;
  /** Another one is said anew. */
  saying: string;
  /** He is there and talks; until then the cloud only keeps its place. */
  begun: boolean;
  onStreaming: (streaming: boolean) => void;
  children: ReactNode;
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
      // He stands at the cloud's foot, so it grows upwards and he stays where he is.
      const him = card.nextElementSibling?.clientHeight ?? 0;
      const beside = Math.max(height / 2, height - him / 2);
      path.setAttribute("d", outline(height, width, { beside }).path);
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
    <div
      ref={cloud}
      {...stylex.props(styles.cloud, begun ? styles.open : styles.unsaid)}
    >
      <svg aria-hidden="true" {...stylex.props(styles.outline)}>
        <path />
      </svg>
      <output {...stylex.props(styles.message)}>
        <Said
          key={saying}
          begun={begun}
          message={message}
          onStreaming={onStreaming}
        />
      </output>
      {children}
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

/** Long enough to read a card, in ms: its words, within reason. */
const readingMs = (text: string) =>
  Math.min(4000, Math.max(2600, 1500 + text.length * 20));

const clearingMs = 220;

// One card after the other, with his voice while he reads them out, else at
// the pace of reading; Next goes on sooner. For longer interviews give a
// taste, then leave the whole collection to read.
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
  const count = points.length;
  const showcase = useRef<HTMLDivElement>(null);
  const clearing = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (clearing.current !== null) {
        window.clearTimeout(clearing.current);
      }
    },
    []
  );
  // The deck clears before the cards are dealt out below.
  const finish = () => {
    if (clearing.current !== null) {
      return;
    }
    showcase.current?.animate(
      [
        { opacity: 1, transform: "none" },
        { opacity: 0, transform: "scale(.97)" },
      ],
      { duration: clearingMs, easing: "ease-in", fill: "forwards" }
    );
    clearing.current = window.setTimeout(onFinish, clearingMs);
  };
  const finished = useEffectEvent(finish);
  const following = useRef(false);
  const voiced = spoken !== null && count <= 6;
  const current = Math.min(
    count - 1,
    count > 6 ? at : Math.max(at, spoken ?? 0)
  );

  const [presented, setPresented] = useState(current);
  const leaving = presented === current ? undefined : points[presented];
  const point = points[current];
  const last = current === count - 1;
  const reading = readingMs(point?.text ?? "");
  useLayoutEffect(() => {
    if (voiced) {
      following.current = true;
      return nothing;
    }
    if (following.current) {
      finished();
      return nothing;
    }
    const timer = window.setTimeout(() => {
      if (last || count > 6) {
        finished();
      } else {
        setAt(current + 1);
      }
    }, reading);
    return () => {
      window.clearTimeout(timer);
    };
  }, [count, current, last, reading, voiced]);
  if (!point) {
    return null;
  }
  return (
    <div ref={showcase} {...stylex.props(styles.showcase)}>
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
              <Art
                art={card.art}
                hero
                number={(outgoing ? presented : current) + 1}
              />
              <div {...stylex.props(styles.heroBody)}>
                <Statement hero text={card.text} />
              </div>
            </div>
          );
        })}
      </div>
      <div {...stylex.props(styles.controls)}>
        <Button
          variant="outline"
          onClick={() => {
            if (last) {
              finish();
            } else {
              setAt(current + 1);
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

/**
 * The summary comes in three beats, each once the one before it has landed (in ms): he glides to
 * his corner and begins to talk, the title comes in, and the cards are dealt.
 */
const beats = { talks: 1280, titled: 2000, dealt: 2700 };

const useEntrance = (skipped: boolean) => {
  const [at, setAt] = useState<keyof typeof beats | null>(null);
  useEffect(() => {
    if (skipped) {
      return nothing;
    }
    const timers = (["talks", "titled", "dealt"] as const).map((beat) =>
      window.setTimeout(() => {
        setAt(beat);
      }, beats[beat])
    );
    return () => {
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
    };
  }, [skipped]);
  return {
    talks: skipped || at !== null,
    titled: skipped || at === "titled" || at === "dealt",
    dealt: skipped || at === "dealt",
  };
};

/** How long "Removed." stands before he goes on; Undo stays beside what he says next. */
const removedMs = 5000;

/** The point they took out last, to put back, and whether he still says so. */
const useRemoved = (summary: SummaryState) => {
  const removed = summary.agreed ? null : summary.removed;
  const id = removed?.point.id ?? null;
  const [heard, setHeard] = useState<string | null>(null);
  if (id === null && heard !== null) {
    setHeard(null);
  }
  const saying = id !== null && heard !== id;
  useEffect(() => {
    if (!saying) {
      return nothing;
    }
    const timer = window.setTimeout(() => {
      setHeard(id);
    }, removedMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [id, saying]);
  return {
    removed,
    saying,
    goOn: () => {
      setHeard(id);
    },
  };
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
        size="xs"
        variant="outline"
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

/** The first point of `points` that the `others` lack, or say otherwise. */
const firstOther = (points: SummaryPoint[], others: SummaryPoint[]) => {
  const at = points.findIndex(
    ({ id, text }) => others.find((point) => point.id === id)?.text !== text
  );
  const id = points[at]?.id;
  return id === undefined ? null : { at, id };
};

/** The first point that is new, or says something else than it did; else the first that went. */
const changedIn = (was: SummaryPoint[] | null, now: SummaryPoint[] | null) =>
  was && now ? (firstOther(now, was) ?? firstOther(was, now)) : null;

const useSummaryPage = (summary: SummaryState, snap: Snapping | null) => {
  const [chosenPage, setChosenPage] = useState(0);
  // A point that changes comes into view, also as he changes it for them: its page, then its card.
  const [known, setKnown] = useState(summary.points);
  const [changed, setChanged] = useState<string | null>(null);
  if (known !== summary.points) {
    setKnown(summary.points);
    const first = changedIn(known, summary.points);
    if (first !== null) {
      setChosenPage(Math.floor(first.at / pageSize));
    }
    setChanged(first?.id ?? null);
  }
  const points =
    snap?.shown ?? summary.points ?? pointsOf(summary.line, summary.round);
  const book = useRef<HTMLDivElement>(null);
  const goTo = (index: number) => {
    if (book.current?.contains(document.activeElement) === true) {
      book.current.focus();
    }
    if (book.current) {
      book.current.scrollTop = 0;
    }
    setChosenPage(index);
  };
  const { line } = summary;
  const [previous, setPrevious] = useState(line);
  const pages = Math.ceil(points.length / pageSize);
  const page = Math.max(0, Math.min(chosenPage, pages - 1));
  if (previous !== line) {
    setPrevious(line);
    setChosenPage(0);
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
  return { page, pages, goTo, changed, book, points, start, visible };
};

const Pages = ({
  page,
  pages,
  goTo,
}: {
  page: number;
  pages: number;
  goTo: (index: number) => void;
}) => {
  const { t } = useLingui();
  return pages > 1 ? (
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
  ) : null;
};

/**
 * What they can answer him in his cloud, under his words. As he says that a point is removed, only
 * to put it back; once he goes on, what he asks comes first and Undo waits, small, at the end.
 */
const Replies = ({
  removed,
  removing,
  focused,
  onUndo,
  children,
}: {
  removed: SummaryState["removed"];
  /** He still says that it is removed. */
  removing: boolean;
  /** It was taken out with the keyboard, which goes on here. */
  focused: boolean;
  onUndo: () => void;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  return removed !== null || children !== null ? (
    <div {...stylex.props(styles.replies)}>
      {removing ? null : children}
      {removed ? (
        // One button all along, so it takes the keyboard once and keeps it as it draws in: its own
        // `tooltip` would make it anew as that comes.
        <Tooltip key={removed.point.id} disabled={removing}>
          <TooltipTrigger asChild>
            <Button
              aria-label={t`Undo`}
              autoFocus={focused}
              onClick={onUndo}
              size={removing ? "xs" : "icon-xs"}
              style={!removing && styles.undo}
              variant={removing ? "outline" : "ghost"}
            >
              <Icon icon={UndoIcon} />
              {removing ? t`Undo` : null}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t`Put back what you removed`}</TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  ) : null;
};

/** What he says as he is about to snap his fingers. */
const useSnapLine = (snap: Snapping | null) => {
  const { t } = useLingui();
  if (snap === null) {
    return null;
  }
  const { changed, gone } = snap;
  const added = snap.added.length;
  if (changed === 0 && added > 0) {
    return t`${plural(added, {
      one: "Right, I’ll add a card.",
      other: "Right, I’ll add the cards.",
    })}`;
  }
  return changed === 0
    ? t`${plural(gone, {
        one: "Right, I’ll take that card out.",
        other: "Right, I’ll take those cards out.",
      })}`
    : t`${plural(changed, {
        one: "Right, I’ll change the card.",
        other: "Right, I’ll change the cards.",
      })}`;
};

/** He himself, beside his cloud: pressing him pauses. While they change things, his hand is near. */
const Stephen = ({
  changing,
  snap,
  talking,
  thinking,
  onPause,
}: {
  changing: boolean;
  snap: Snapping | null;
  talking: boolean;
  thinking: boolean;
  onPause: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const reduced = useReducedMotion();
  const snapping = isSnapping(snap);
  const state = talking ? "speaking" : "idle";
  return (
    <OrbPress label={t`Pause`} onPress={onPause}>
      {changing && !reduced ? <SnappingHand up={snapping} /> : null}
      <StephenSpot
        id={snapping ? "snap" : "summary"}
        state={thinking && snap === null ? "thinking" : state}
        step="talk"
        style={styles.stephen}
      />
    </OrbPress>
  );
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

/** Their yes, and the way to tell him what to change. */
const Answers = ({
  summary,
  answerable,
  snapping,
}: {
  summary: SummaryState;
  /** He has asked whether it is right. */
  answerable: boolean;
  /** The cards are on their way to other words: nobody agrees to what they haven't seen. */
  snapping: boolean;
}) => {
  const { t } = useLingui();
  return answerable ? (
    <>
      <Button
        disabled={snapping}
        focusableWhenDisabled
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
  ) : null;
};

const SummaryCards = ({
  summary,
  spoken,
  speaking,
  thinking,
  available,
  children,
  clock,
  onPause,
  answerable,
}: {
  summary: SummaryState;
  spoken: number | null;
  speaking: boolean;
  /** He is working out what they want changed. */
  thinking: boolean;
  available: CanPick;
  answerable: boolean;
} & WhileChanging) => {
  const { t } = useLingui();
  const reduced = useReducedMotion();
  const [overview, setOverview] = useState(
    reduced || summary.changing || summary.agreed || summary.update !== null
  );
  const [removedBy, setRemovedBy] = useState<Closed>("pointer");
  const [restored, setRestored] = useState<string | null>(null);
  const entrance = useEntrance(overview);
  const setCanvas = use(FrameContext)?.setCanvas;
  useLayoutEffect(() => {
    setCanvas?.(true);
    return () => {
      setCanvas?.(false);
    };
  }, [setCanvas]);
  if (reduced && !overview) {
    setOverview(true);
  }
  const snap = useSnap(
    summary.points,
    summary.rewritten,
    overview && !summary.agreed
  );
  const snapLine = useSnapLine(snap);
  const { page, pages, goTo, changed, book, points, start, visible } =
    useSummaryPage(summary, snap);
  const count = visible.length;
  const {
    choice,
    message: prompt,
    action,
    onPick,
  } = useRanking(summary, overview, available);
  const { removed, saying: removing, goOn } = useRemoved(summary);
  // What he answers to a change waits until he has made it.
  const message = snapLine ?? (removing ? t`Removed.` : prompt);
  // Two points taken out one after the other are each said so.
  const saying = removing ? `removed ${removed?.point.id}` : message;
  const [streaming, setStreaming] = useState(false);
  return (
    <section
      data-stephen-room=""
      aria-labelledby="interview-summary"
      {...stylex.props(styles.canvas)}
    >
      <div
        ref={book}
        tabIndex={-1}
        {...stylex.props(styles.book, pages > 1 && styles.paged)}
      >
        <div {...stylex.props(styles.page, count >= 7 && styles.wide)}>
          <div {...stylex.props(styles.intro)}>
            <h1
              id="interview-summary"
              {...stylex.props(
                styles.title,
                !entrance.titled && styles.untitled
              )}
            >{t`Here’s what I wrote down`}</h1>
            {clock}
          </div>
          {overview ? (
            <>
              <ol
                // A press here as he changes one would be to words that are about to go.
                inert={isAbout(snap)}
                start={start + 1}
                {...stylex.props(styles.points, columns(count))}
              >
                {visible.map((point, index) => (
                  <NoteCard
                    key={point.id}
                    point={point}
                    number={start + index + 1}
                    restored={point.id === restored}
                    changed={point.id === changed}
                    snap={snap}
                    onRemoved={setRemovedBy}
                    choice={choice}
                    onPick={(id, value) => {
                      goOn();
                      onPick(id, value);
                    }}
                    summary={summary}
                  />
                ))}
              </ol>
              <div {...stylex.props(styles.foot)}>
                <Pages goTo={goTo} page={page} pages={pages} />
                <div {...stylex.props(styles.actions)}>
                  <Answers
                    answerable={answerable}
                    snapping={snap !== null}
                    summary={summary}
                  />
                </div>
              </div>
            </>
          ) : null}
          {!overview && entrance.dealt ? (
            <Spotlight
              points={points}
              spoken={spoken}
              onFinish={() => {
                goTo(0);
                setOverview(true);
              }}
            />
          ) : null}
        </div>
      </div>
      <div {...stylex.props(styles.speaker)}>
        <SpeechCloud
          begun={entrance.talks}
          message={message}
          onStreaming={setStreaming}
          saying={saying}
        >
          <Replies
            focused={removedBy === "keyboard"}
            onUndo={() => {
              setRestored(removed?.point.id ?? null);
              restoreSummaryPoint();
            }}
            removed={removed}
            removing={removing}
          >
            {action}
          </Replies>
          {summary.changing ? children : null}
        </SpeechCloud>
        <Stephen
          changing={summary.changing}
          onPause={onPause}
          snap={snap}
          talking={speaking || streaming}
          thinking={thinking}
        />
      </div>
      <SnapSky on={isSnapping(snap)} />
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
      thinking={summary.changing && loop.doing === "thinking"}
      available={availableChoices(
        facts,
        summary.points ?? [],
        summary.picks ?? []
      )}
      answerable={summary.asked && !saying}
    />
  );
};
