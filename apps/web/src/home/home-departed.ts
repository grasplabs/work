import type { Card } from "@grasp-os/shared/teammates";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { WaitingRead } from "../inbox/read-waiting.ts";
import type { CardOutcome } from "./home-card.tsx";
import { homeItemsOf, homeOrder } from "./home-items.ts";
import type { HomeItem } from "./home-items.ts";
import type { HomeRow } from "./home-list.tsx";
import type { SentReply } from "./home-send-grace.ts";

// What Home shows of what it read: what waits now, and each item that
// left this visit (settled, put off, marked done or left out). When an
// item leaves, its row on the left stays in place and draws a line
// through its title (`striking`), then after a beat (`DEPART_BEAT_MS`)
// its card on the right settles into its done form (`done`) for
// `DEPART_HOLD_MS` (pausing while the pointer rests on the done card or
// focus is inside it), and then both fade out together (`leaving`,
// `DEPART_LEAVE_MS`). A card read open again since it left (put back
// elsewhere, or a due reminder) is open again here. A reply on its way
// left too, but stays as it is for as long as core hasn't answered: the
// reads that come meanwhile still list its mail as open. A Soul's reply on
// its way out is followed by its own card (home-draft-body.tsx): once core
// lists it no more, it stays open here for as long as that card says so.
// Its row stays in its place too, until Home is opened again: otherwise the
// next press could land on another mail.

/** Beat between the left row's strike-through and the right card settling. */
export const DEPART_BEAT_MS = durations.mark;

/** How long a settled/done row and card stay before fading out together. */
export const DEPART_HOLD_MS = 15_000;

/** Fade-out and collapse duration, matching Damsko's `leave` token. */
export const DEPART_LEAVE_MS = durations.leave;

/** Lifecycle stage of an item that left what waits this visit. */
export type DepartStage = "striking" | "done" | "leaving";

/** A card that left what waits this visit, kept in place until it fades out. */
interface Departed {
  item: HomeItem;
  outcome: CardOutcome;
  /** The read it left in: a later read that lists it open again wins. */
  readAt: string;
  stage: DepartStage;
  /** Remaining ms of `DEPART_HOLD_MS` before fade-out. */
  remainingMs: number;
  /** Clock ms when the active stage countdown started, or null when paused in `done`. */
  startedAt: number | null;
  /** True while pointer is over the done card, focus is inside it, or Undo is busy/errored. */
  paused: boolean;
}

/** Home's cards and rows from what it read, and what left this visit. */
export const useDeparted = (
  read: WaitingRead,
  /** The replies on their way as Home opens: sent before it was last left. */
  underWay: () => readonly Pick<SentReply, "item" | "to">[] = () => [],
  clock: () => number = Date.now
) => {
  const { t } = useLingui();
  const router = useRouter();
  const still = useReducedMotion();
  const [departed, setDeparted] = useState<Departed[]>(() =>
    underWay().map(({ item, to }) => ({
      item,
      outcome: { kind: "sending", to },
      readAt: read.feed.readAt,
      stage: "done",
      remainingMs: DEPART_HOLD_MS,
      startedAt: clock(),
      paused: false,
    }))
  );
  // What Home said last, and how often it spoke: the same words said again are a new saying.
  const [said, setSaid] = useState({ words: "", count: 0 });
  const say = (words: string) => {
    setSaid(({ count }) => ({ words, count: count + 1 }));
  };
  const { readAt: thisRead } = read.feed;
  // What an act started before the last read finishes after it, in this one.
  const latestRead = useRef(thisRead);
  useLayoutEffect(() => {
    latestRead.current = thisRead;
  }, [thisRead]);
  // The Souls' replies on their way out, as their cards say.
  const [going, setGoing] = useState<HomeItem[]>([]);
  // Each Soul's reply as Home first listed it. Its time and its urgency
  // change as it is sent or written anew, but it keeps its place.
  const [firstListed, setFirstListed] = useState<ReadonlyMap<string, HomeItem>>(
    () => new Map()
  );
  const [wasStill, setWasStill] = useState(still);
  // Switching to reduced motion mid-flight skips any striking beat or leaving slide.
  if (wasStill !== still) {
    setWasStill(still);
    if (still && departed.some(({ stage }) => stage !== "done")) {
      const now = clock();
      setDeparted((was) =>
        was.flatMap((each): Departed[] => {
          if (each.stage === "leaving") {
            return [];
          }
          if (each.stage === "striking") {
            return [
              {
                ...each,
                stage: "done",
                startedAt: each.paused ? null : now,
              },
            ];
          }
          return [each];
        })
      );
    }
  }

  // What is shown, with no hook from here until it is made: the compiler
  // couldn't keep it then, and all of Home would be drawn anew on every key.
  const { openItems, snoozedItems, dismissedItems } = homeItemsOf(read);
  const newReplies = openItems.filter(
    ({ id, subject }) =>
      subject.kind === "teammateDraft" && !firstListed.has(id)
  );
  if (newReplies.length > 0) {
    setFirstListed(
      new Map([
        ...firstListed,
        ...newReplies.map((item) => [item.id, item] as const),
      ])
    );
  }
  const placed = (item: HomeItem) => firstListed.get(item.id) ?? item;
  const openIds = new Set(openItems.map(({ id }) => id));
  const setAside = new Map(
    [...snoozedItems, ...dismissedItems].map((item) => [item.id, item.state])
  );
  const kept = departed.filter(
    ({ item, outcome, readAt }) =>
      outcome.kind === "sending" ||
      !(openIds.has(item.id) && readAt !== thisRead)
  );
  const keptIds = new Set(kept.map(({ item }) => item.id));
  const outcomeOf = ({ outcome, item }: Departed): CardOutcome => {
    const state = setAside.get(item.id);
    return outcome.kind === "setAside" && state !== undefined
      ? { ...outcome, state }
      : outcome;
  };
  const listed = new Set(read.feed.items.map(({ id }) => id));
  const cards = [
    ...openItems.filter(({ id }) => !keptIds.has(id)),
    ...going.filter(({ id }) => !listed.has(id) && !keptIds.has(id)),
    ...kept.map(({ item }) => item),
  ].toSorted((a, b) => homeOrder(placed(a), placed(b)));
  const outcomes = new Map(kept.map((left) => [left.item.id, outcomeOf(left)]));
  const stages = new Map(kept.map((left) => [left.item.id, left.stage]));
  const rows: HomeRow[] = cards.map((item) => ({
    item,
    outcome: outcomes.get(item.id),
    stage: stages.get(item.id),
  }));

  // Advance striking → done → leaving → gone on deterministic timers.
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (const entry of kept) {
      const { id } = entry.item;
      if (entry.stage === "striking") {
        const elapsed =
          entry.startedAt === null ? 0 : Math.max(0, clock() - entry.startedAt);
        const wait = Math.max(0, DEPART_BEAT_MS - elapsed);
        timers.push(
          setTimeout(() => {
            const now = clock();
            setDeparted((was) =>
              was.map((each) =>
                each.item.id === id && each.stage === "striking"
                  ? {
                      ...each,
                      stage: "done",
                      startedAt: each.paused ? null : now,
                    }
                  : each
              )
            );
          }, wait)
        );
      } else if (
        entry.stage === "done" &&
        entry.outcome.kind !== "sending" &&
        !entry.paused &&
        entry.startedAt !== null
      ) {
        const elapsed = Math.max(0, clock() - entry.startedAt);
        const wait = Math.max(0, entry.remainingMs - elapsed);
        timers.push(
          setTimeout(() => {
            const now = clock();
            setDeparted((was) =>
              still
                ? was.filter(
                    (each) =>
                      !(
                        each.item.id === id &&
                        each.stage === "done" &&
                        !each.paused
                      )
                  )
                : was.map((each) =>
                    each.item.id === id && each.stage === "done" && !each.paused
                      ? {
                          ...each,
                          stage: "leaving",
                          remainingMs: 0,
                          startedAt: now,
                        }
                      : each
                  )
            );
          }, wait)
        );
      } else if (entry.stage === "leaving") {
        const elapsed =
          entry.startedAt === null ? 0 : Math.max(0, clock() - entry.startedAt);
        const wait = Math.max(0, DEPART_LEAVE_MS - elapsed);
        timers.push(
          setTimeout(() => {
            setDeparted((was) => was.filter((each) => each.item.id !== id));
          }, wait)
        );
      }
    }
    return () => {
      for (const timer of timers) {
        clearTimeout(timer);
      }
    };
  }, [kept, still, clock]);

  /** The reply of `item` is on its way out, as far as `delivery` says; or, without it, isn't any more. */
  const onGoing = (item: HomeItem, delivery?: Card["delivery"]) => {
    const { subject } = item;
    setGoing((was) => {
      const others = was.filter(({ id }) => id !== item.id);
      if (delivery === undefined || subject.kind !== "teammateDraft") {
        return others.length === was.length ? was : others;
      }
      const draft = { ...subject.draft, delivery };
      return [...others, { ...item, subject: { ...subject, draft } }];
    });
  };
  const readAgain = async () => {
    // `sync` waits for the read: the sidebar's frame read follows it.
    await router.invalidate({ sync: true });
  };
  /**
   * A card left what waits (or stays, `undefined`), saying `words`.
   * `quiet`: nothing changed in core yet, so nothing is read again.
   */
  const onOutcome = async (
    item: HomeItem,
    outcome: CardOutcome | undefined,
    words: string,
    { quiet = false } = {}
  ): Promise<void> => {
    const now = clock();
    if (outcome !== undefined) {
      onGoing(item);
      setDeparted((was) => {
        const before = was.find((left) => left.item.id === item.id);
        return [
          ...was.filter((left) => left !== before),
          {
            item,
            outcome,
            readAt: latestRead.current,
            stage: still ? "done" : "striking",
            remainingMs: DEPART_HOLD_MS,
            startedAt: now,
            paused: before?.paused ?? false,
          },
        ];
      });
    }
    if (!quiet) {
      await readAgain();
    }
    if (outcome === undefined) {
      // Back only once it is read as open, so it is never gone in between.
      setDeparted((was) => was.filter((left) => left.item.id !== item.id));
    }
    say(words);
  };
  /** One put off was brought back from under the list. */
  const onBack = async (item: HomeItem) => {
    setDeparted((was) => was.filter((left) => left.item.id !== item.id));
    await readAgain();
    const { title } = item;
    say(t`Back on Home: ${title}`);
  };
  /** Pauses or resumes the 15 s hold timer for a departed card. */
  const onHold = (id: string, held: boolean) => {
    const now = clock();
    setDeparted((was) => {
      let changed = false;
      const next = was.map((each) => {
        if (each.item.id !== id || each.paused === held) {
          return each;
        }
        changed = true;
        if (held) {
          if (each.stage !== "done") {
            return { ...each, paused: true };
          }
          const elapsed =
            each.startedAt === null ? 0 : Math.max(0, now - each.startedAt);
          return {
            ...each,
            paused: true,
            remainingMs: Math.max(0, each.remainingMs - elapsed),
            startedAt: null,
          };
        }
        return {
          ...each,
          paused: false,
          startedAt: each.stage === "done" ? now : each.startedAt,
        };
      });
      return changed ? next : was;
    });
  };
  return {
    cards,
    rows,
    outcomes,
    stages,
    later: snoozedItems,
    onOutcome,
    onBack,
    onHold,
    onGoing,
    said,
    say,
  };
};
