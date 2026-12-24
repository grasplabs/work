import type { Entrance, SoulDesign } from "@grasp-os/souls/draw";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { RefObject } from "react";

import { keptWord } from "../chat/kept-word.ts";
import { usePlain } from "../souls/drawing.ts";
import { nextHug, watchForHug } from "./hug-moments.ts";
import type { Chance } from "./hug-moments.ts";
import type { Hug } from "./hug.ts";

// Stephen hugs the person's Souls now and then, by himself (hug-moments.ts),
// while nothing else goes on: never over a menu, under the pointer or away
// from the middle of things. The code of it is loaded then.

const loadHug = async () => {
  try {
    return await import("./hug.ts");
  } catch {
    // They stand there as they do without.
    return null;
  }
};

type Code = NonNullable<Awaited<ReturnType<typeof loadHug>>>;

/** The next moment, in ms, for each person who signs in here. */
const moment = keptWord("grasp.souls.hug", "");

const chance: Chance = {
  now: () => Date.now(),
  random: () => Math.random(),
};

/** Whether a menu or a dialog is open anywhere on the page. */
const opened = (): boolean =>
  [
    ...document.querySelectorAll(
      '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
    ),
  ].some((each) => each.checkVisibility());

/** Whether `box` is in view from its top to its foot, with nothing over it. */
const inSight = (box: HTMLElement): boolean => {
  const { left, top, width, height } = box.getBoundingClientRect();
  return [0.1, 0.9].every((share) =>
    box.contains(
      document.elementFromPoint(left + width / 2, top + height * share)
    )
  );
};

/** What each figure of the line in `scroller` takes part with, by its place, while they hug. */
export const useHug = (
  scroller: RefObject<HTMLElement | null>,
  {
    you,
    souls,
    stephen,
    pointed,
  }: {
    /** Whose line it is. */
    you: string;
    /** Those who may take part, Stephen too. */
    souls: readonly { id: string; design: SoulDesign }[];
    stephen: string;
    /** One of them is pointed at. */
    pointed: boolean;
  },
  by: Chance = chance
): ReadonlyMap<string, Entrance> | undefined => {
  const [entrances, setEntrances] = useState<ReadonlyMap<string, Entrance>>();
  const plain = usePlain();
  const still = useReducedMotion() || plain;
  const next = moment.useWord(you);
  const kept = useEffectEvent(() => {
    const at = Number(next);
    return next === "" || Number.isNaN(at) ? undefined : at;
  });
  const keep = useEffectEvent((at: number) => {
    moment.keep(you, `${at}`);
  });
  const hug = useRef<Hug>(null);
  const quiet = useEffectEvent((): boolean => {
    const box = scroller.current;
    return (
      box !== null &&
      !pointed &&
      hug.current === null &&
      document.visibilityState === "visible" &&
      !opened() &&
      inSight(box)
    );
  });
  const begin = useEffectEvent(({ startHug }: Code) => {
    const box = scroller.current;
    if (box === null || !quiet()) {
      return;
    }
    // Where it can't begin yet his moment stays, and he tries again the next time it is quiet.
    hug.current = startHug(box, {
      souls: new Map(souls.map(({ id, design }) => [id, design.soul])),
      stephen,
      ended: () => {
        hug.current = null;
        setEntrances(undefined);
      },
    });
    if (hug.current !== null) {
      setEntrances(hug.current.entrances);
      keep(nextHug(by));
    }
  });
  const nobody = souls.length < 2;
  useEffect(() => {
    if (still || nobody) {
      return () => {
        // Nothing is watched.
      };
    }
    let gone = false;
    let loading = false;
    const play = async () => {
      if (loading) {
        return;
      }
      loading = true;
      const code = await loadHug();
      loading = false;
      if (gone) {
        return;
      }
      if (code === null) {
        // Not asked for again until his next moment.
        keep(nextHug(by));
      } else {
        begin(code);
      }
    };
    const unwatch = watchForHug(by, {
      kept: () => kept(),
      keep: (at) => {
        keep(at);
      },
      quiet: () => quiet(),
      play: () => {
        void play();
      },
    });
    return () => {
      gone = true;
      unwatch();
      hug.current?.stop();
    };
  }, [by, still, nobody]);
  return entrances;
};
