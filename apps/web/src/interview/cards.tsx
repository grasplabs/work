import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { Card } from "./deck-card.tsx";
import {
  cardSize,
  layOf,
  liesFlat,
  pressY,
  settingIn,
  stackTop,
} from "./deck-lay.ts";
import type { Span } from "./deck-lay.ts";
import { DeckWords, wordsMarked } from "./deck-words.tsx";
import { keepCard, keepPick, makeDeck, pickCard, useDeck } from "./deck.ts";
import type { Deck, DeckCard } from "./deck.ts";
import { FootPress } from "./foot.tsx";
import { useProgress } from "./kept.ts";
import { agreeToSummary, useLoop } from "./loop.ts";
import { Noted } from "./noted.tsx";
import { useSeat } from "./stage/stage.tsx";
import { NARROW, stephen } from "./stage/stephen.ts";
import { fits } from "./talk.stylex.ts";

// The end of the talk: while Stephen sums up, what they said comes back to
// them on cards (deck.ts). The words that mattered hang beside him and are
// drawn into them; they go through the cards one by one, each right as it
// is, put right or left out; then all of them lie there and they say which
// one annoys them most. With that they agree, and he says goodbye.

const comes = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(16px)" },
});

const styles = stylex.create({
  room: { position: "absolute", inset: 0, overflow: "clip", zIndex: 2 },
  title: {
    position: "absolute",
    insetBlockStart: { default: "2px", [fits.low]: "-6px" },
    insetInline: "20px",
    textAlign: "center",
    textWrap: "balance",
    outline: "none",
    animationName: { default: comes, [media.reducedMotion]: "none" },
    animationDuration: "600ms",
    animationDelay: "250ms",
    animationFillMode: "backwards",
  },
  press: {
    position: "absolute",
    insetInline: space["4"],
    zIndex: 10,
    display: "flex",
    justifyContent: "center",
    pointerEvents: "none",
  },
  pressAt: (top: number) => ({ insetBlockStart: top }),
  presses: {
    "--damsko-text-sm": { default: "1.0625rem", [fits.narrow]: "1rem" },
    "--damsko-text-sm-line": "1.5rem",
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    columnGap: { default: space["2"], [fits.narrow]: 0 },
    pointerEvents: "auto",
    animationName: { default: comes, [media.reducedMotion]: "none" },
    animationDuration: "600ms",
    animationTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  },
  // Said once it takes a while: he speaks meanwhile.
  waits: {
    position: "absolute",
    insetBlockEnd: { default: "34px", [fits.narrow]: "24px" },
    insetInline: space["4"],
    textAlign: "center",
    animationName: { default: comes, [media.reducedMotion]: "none" },
    animationDuration: "600ms",
    animationDelay: "3s",
    animationFillMode: "backwards",
  },
});

/** How large the room is they lie in. */
const useSpan = () => {
  const room = useRef<HTMLDivElement>(null);
  const [span, setSpan] = useState<Span>({ width: 1, height: 1 });
  useLayoutEffect(() => {
    const fit = () => {
      const { clientWidth: width = 1, clientHeight: height = 1 } =
        room.current ?? {};
      setSpan({ width, height });
    };
    const sized = new ResizeObserver(fit);
    if (room.current !== null) {
      fit();
      sized.observe(room.current);
    }
    return () => {
      sized.disconnect();
    };
  }, []);
  return { room, span };
};

/** How much higher a card must be for all of `said`, about: a bubble each, beside its name and its edges. */
const tallerFor = (said: string[], span: Span): number => {
  const { width, height } = cardSize(span);
  const perLine = (width - 84) / 7.4;
  const high = said.reduce(
    (sum, sentence) => sum + 28 + 21 * Math.ceil(sentence.length / perLine),
    7
  );
  return Math.max(0, high - (height - 142));
};

/** How he takes each card as it comes, and what they do with it. */
const useHisLook = (deck: Deck | null, all: boolean): void => {
  const at = deck?.cards.findIndex(({ place }) => place === "now") ?? -1;
  const feels = deck?.cards[at]?.feels;
  const kept = deck?.cards[at - 1]?.place === "kept";
  useEffect(() => {
    stephen.day(0.86);
  }, []);
  useEffect(() => {
    if (feels === undefined) {
      return;
    }
    const takes = () => {
      stephen.feels(feels);
      stephen.acts(at === 1 ? "shrug" : "show");
    };
    if (at === 0) {
      takes();
      return;
    }
    // First what they did with the last one, then this one.
    stephen.feels(kept ? "happy" : "calm");
    if (kept) {
      stephen.acts("nod");
    }
    stephen.soon([0.6, takes]);
  }, [at, feels, kept]);
  const mine = deck?.mine ?? null;
  useEffect(() => {
    if (!all) {
      return;
    }
    if (mine === null) {
      stephen.feels("curious");
    } else {
      stephen.feels(mine === "none" ? "happy" : "sad");
      stephen.acts(mine === "none" ? "giggle" : "nod");
    }
  }, [all, mine]);
  useEffect(
    () => () => {
      stephen.watches(null);
    },
    []
  );
};

/** The card whose every sentence stands on it, by its place; a press beside it, or Escape, folds it. */
const useOpened = (now: number) => {
  const [open, setOpen] = useState<number | null>(null);
  const opened = open === now ? open : null;
  const isOpen = opened !== null;
  useEffect(() => {
    const elsewhere = (event: MouseEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("article, button") === null
      ) {
        setOpen(null);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(null);
      }
    };
    if (isOpen) {
      document.addEventListener("click", elsewhere);
      document.addEventListener("keydown", escape);
    }
    return () => {
      document.removeEventListener("click", elsewhere);
      document.removeEventListener("keydown", escape);
    };
  }, [isOpen]);
  return [opened, setOpen] as const;
};

/** Each card is said to a screen reader as it comes before them. */
const useReadOut = (card: DeckCard | undefined): void => {
  const heard =
    card === undefined ? "" : [card.title, card.said[0] ?? ""].join(". ");
  useEffect(() => {
    if (heard !== "") {
      announce(heard);
    }
  }, [heard]);
};

/** What is asked over all of them; until then only a screen reader is told where they are. */
const Question = ({
  all,
  kept,
  stack,
  children,
}: {
  all: boolean;
  kept: number;
  /** How far from the top the cards under it begin. */
  stack: number;
  /** What else there is to look through before they answer. */
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const title = useRef<HTMLDivElement>(null);
  // The press they came from is gone: the question is where they are now.
  useEffect(() => {
    if (all) {
      title.current?.focus({ preventScroll: true });
    }
  }, [all]);
  // Stephen's head has what room there is between it and the cards.
  useEffect(() => {
    const sized = new ResizeObserver(() => {
      const {
        offsetParent,
        offsetTop = 0,
        offsetHeight = 0,
      } = title.current ?? {};
      const top = offsetParent?.getBoundingClientRect().top ?? 0;
      stephen.between({
        top: top + offsetTop + offsetHeight,
        bottom: top + stack,
      });
    });
    if (all && title.current !== null) {
      sized.observe(title.current);
    }
    return () => {
      sized.disconnect();
    };
  }, [all, stack]);
  const asks =
    kept > 1 ? t`Which one annoys you most?` : t`Is that everything?`;
  return (
    <div
      ref={title}
      tabIndex={-1}
      {...stylex.props(all ? styles.title : visuallyHidden)}
    >
      <Heading id="cards" level={1} size="xl">
        {all ? asks : t`What came out of our talk`}
      </Heading>
      {children}
    </div>
  );
};

/** What there is to do once they went through all of them. */
const Choosing = ({
  mine,
  choice,
  busy,
  slim,
  onChange,
}: {
  mine: Deck["mine"];
  /** There is more than one to choose between. */
  choice: boolean;
  /** They agreed: he says goodbye. */
  busy: boolean;
  /** There is little room for it. */
  slim: boolean;
  onChange: () => void;
}) => {
  const { t } = useLingui();
  if (!choice || mine !== null) {
    return (
      <>
        <FootPress
          busy={busy}
          // "None of these" went as they pressed it: the keyboard goes on here.
          focused={mine === "none"}
          onPress={() => {
            keepPick((title) => t`Annoys me most: ${title}`);
            agreeToSummary();
          }}
          slim={slim}
        >{t`Finish`}</FootPress>
        {busy ? null : (
          <Button onClick={onChange} size="lg" variant="link">
            {t`Something’s missing`}
          </Button>
        )}
      </>
    );
  }
  return (
    <>
      <Button
        onClick={() => {
          pickCard("none");
        }}
        size="lg"
        variant="link"
      >
        {t`None of these`}
      </Button>
      <Button onClick={onChange} size="lg" variant="link">
        {t`Something’s missing`}
      </Button>
    </>
  );
};

/** The one press under the card before them. */
const Right = () => {
  const { t } = useLingui();
  // A second press on its way to the next card isn't meant for that one.
  const pressedAt = useRef(0);
  return (
    <FootPress
      onPress={() => {
        const at = performance.now();
        if (at - pressedAt.current > 450) {
          pressedAt.current = at;
          keepCard();
        }
      }}
    >{t`That’s right`}</FootPress>
  );
};

/** The deck, from the first word that hangs there to the last press. */
export const Cards = ({
  onChange,
}: {
  /** Something isn't there: they tell him, in the talk. */
  onChange: () => void;
}) => {
  const { t } = useLingui();
  const deck = useDeck();
  const { summary } = useLoop();
  const { lines } = useProgress();
  const { room, span } = useSpan();
  const narrow = span.width < NARROW;
  const cards = deck?.cards ?? [];
  const now = cards.findIndex(({ place }) => place === "now");
  const all = deck !== null && now === -1;
  const mine = deck?.mine ?? null;
  const kept = cards.filter(({ place }) => place === "kept").length;
  const flat = liesFlat(span, kept);
  useSeat(all ? "cards" : "card");
  useHisLook(deck, all);
  // Made anew for each summary he gives; what is there stays when nothing was said since.
  const round = summary?.round;
  useEffect(() => {
    if (round !== undefined) {
      void makeDeck();
    }
  }, [round]);

  const [opened, setOpen] = useOpened(now);
  useReadOut(cards[now]);
  const spots = layOf(
    cards.map(({ place, said }, at) => ({
      place,
      taller: opened === at ? tallerFor(said, span) : 0,
    })),
    span,
    { all, mine }
  );
  const lying = cards.findIndex(({ place }) => place === "kept");
  const setting = settingIn(spots[lying] ?? cardSize(span), {
    flat,
    longest: Math.max(
      0,
      ...cards.map(({ place, title }) => (place === "kept" ? title.length : 0))
    ),
  });
  const words = wordsMarked(lines, narrow ? 6 : 10);
  return (
    <section aria-labelledby="cards" ref={room} {...stylex.props(styles.room)}>
      <Question all={all} kept={kept} stack={stackTop(span, kept)}>
        {all && summary?.agreed !== true ? <Noted cards={cards} /> : null}
      </Question>
      {span.width === 1 ? null : (
        <DeckWords
          cards={cards}
          his={Math.min(span.height * 0.84, span.width * 0.57)}
          span={span}
          words={words}
        />
      )}
      {deck === null ? (
        <p {...stylex.props(styles.waits)}>
          <Text as="span">{t`One moment, I’m putting together what you said.`}</Text>
        </p>
      ) : null}
      {cards.map((card, at) => {
        const spot = spots[at];
        return spot === undefined ? null : (
          <Card
            all={all}
            card={card}
            flat={flat}
            key={at}
            middle={span.width / 2}
            mine={typeof mine === "number" ? mine === at : null}
            onLook={(on) => {
              stephen.watches(
                on
                  ? { x: (spot.x / span.width) * 1.7, y: 0.75, on: 0.42 }
                  : null
              );
            }}
            onOpen={(opens) => {
              setOpen(opens ? at : null);
            }}
            onPick={() => {
              if (summary?.agreed !== true && kept > 1) {
                pickCard(at);
              }
            }}
            opened={opened === at}
            setting={setting}
            spot={spot}
          />
        );
      })}
      {deck === null ? null : (
        <div
          {...stylex.props(
            styles.press,
            styles.pressAt(pressY(span, all ? kept : null))
          )}
        >
          <div
            key={all ? `all ${mine === null}` : "one"}
            {...stylex.props(styles.presses)}
          >
            {all ? (
              <Choosing
                busy={summary?.agreed === true}
                choice={kept > 1}
                mine={mine}
                onChange={onChange}
                slim={flat}
              />
            ) : (
              <Right />
            )}
          </div>
        </div>
      )}
    </section>
  );
};
