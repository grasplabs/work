import { durations } from "@grasp-os/ui/lib/tokens.values";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import type { WaitingRead } from "../inbox/read-waiting.ts";
import type { CardOutcome } from "./home-card.tsx";
import { homeItemsOf, homeOrder } from "./home-items.ts";
import type { HomeItem } from "./home-items.ts";
import type { HomeRow } from "./home-list.tsx";

// What Home shows of what it read: what waits now, and each item that
// left this visit (settled, put off, marked done or left out). When an
// item leaves, its row on the left stays in place and draws a line
// through its title (`striking`), then after a beat (`DEPART_BEAT_MS`)
// its card on the right settles into its done form (`done`) for
// `DEPART_HOLD_MS` (pausing while the pointer rests on the done card or
// focus is inside it), and then both fade out together (`leaving`,
// `DEPART_LEAVE_MS`). A card read open again since it left (put back
// elsewhere, or a due reminder) is open again here.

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
  bundled: boolean;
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
  clock: () => number = Date.now
) => {
  const { t } = useLingui();
  const router = useRouter();
  const still = useReducedMotion();
  const [departed, setDeparted] = useState<Departed[]>([]);
  // What Home said last, and how often it spoke: the same words said again are a new saying.
  const [said, setSaid] = useState({ words: "", count: 0 });
  const say = (words: string) => {
    setSaid(({ count }) => ({ words, count: count + 1 }));
  };
  const { openItems, snoozedItems, dismissedItems } = homeItemsOf(read);
  const openIds = new Set(openItems.map(({ id }) => id));
  const setAside = new Map(
    [...snoozedItems, ...dismissedItems].map((item) => [item.id, item.state])
  );
  const kept = departed.filter(
    ({ item, readAt }) => !(openIds.has(item.id) && readAt !== read.feed.readAt)
  );
  const keptIds = new Set(kept.map(({ item }) => item.id));
  const outcomeOf = ({ outcome, item }: Departed): CardOutcome => {
    const state = setAside.get(item.id);
    return outcome.kind === "setAside" && state !== undefined
      ? { kind: "setAside", state }
      : outcome;
  };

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

  const cards = [
    ...openItems.filter(({ id }) => !keptIds.has(id)),
    ...kept.map(({ item }) => item),
  ].toSorted(homeOrder);
  const outcomes = new Map(kept.map((left) => [left.item.id, outcomeOf(left)]));
  const stages = new Map(kept.map((left) => [left.item.id, left.stage]));
  // Only a bundle's own departures omit a struck row. Undo and expiry
  // remove this fact with the receipt it belongs to.
  const bundledIds = new Set(
    kept.filter((each) => each.bundled).map((each) => each.item.id)
  );
  const rows: HomeRow[] = cards
    .filter((item) => !bundledIds.has(item.id))
    .map((item) => ({
      item,
      outcome: outcomes.get(item.id),
      stage: stages.get(item.id),
    }));
  const readAgain = async () => {
    // `sync` waits for the read: the sidebar's frame read follows it.
    await router.invalidate({ sync: true });
  };
  /** A card left what waits (or stays, `undefined`), saying `words`. */
  const onOutcome = async (
    item: HomeItem,
    outcome: CardOutcome | undefined,
    words: string,
    bundled = false
  ): Promise<void> => {
    const { readAt } = read.feed;
    const now = clock();
    setDeparted((was) => [
      ...was.filter((left) => left.item.id !== item.id),
      ...(outcome === undefined
        ? []
        : [
            {
              item,
              bundled,
              outcome,
              readAt,
              stage: still ? ("done" as const) : ("striking" as const),
              remainingMs: DEPART_HOLD_MS,
              startedAt: now,
              paused: false,
            },
          ]),
    ]);
    await readAgain();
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
    said,
    say,
  };
};
