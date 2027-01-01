import type { RosterTeam } from "@grasp-os/shared/onboarding";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import type { Picks } from "./people-picks.ts";

// A team opened out of the list of teams, as the company step and the
// leads step both do: who is in it, and back to the row it was opened by.

/** From this many people on is a search, and a box for everyone at once. */
export const manyPeople = 30;

/** The team looked into (`team`), the one whose people show (with one team alone, that one's at once, unless there are so many that they are searched), and the one closed last. */
export const useOpenTeam = (
  picks: Picks
): {
  team: RosterTeam | undefined;
  shown: string | null;
  cameFrom: string | null;
  open: (team: string) => void;
  close: () => void;
} => {
  const [opened, setOpened] = useState<string | null>(null);
  const [cameFrom, setCameFrom] = useState<string | null>(null);
  const peopled = new Set(picks.people.map(({ team }) => team));
  const withPeople = picks.teams.filter(({ id }) => peopled.has(id));
  const only =
    withPeople.length === 1 && picks.people.length < manyPeople
      ? (withPeople[0]?.id ?? null)
      : null;
  const team = withPeople.find(({ id }) => id === opened);
  return {
    team,
    shown: team?.id ?? only,
    cameFrom,
    open: setOpened,
    close: () => {
      setCameFrom(opened);
      setOpened(null);
    },
  };
};

/** The list of teams, in which the keyboard goes on from the row of the team closed just now. */
export const useBackToRow = (
  cameFrom: string | null
): RefObject<HTMLUListElement | null> => {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (cameFrom !== null) {
      list.current
        ?.querySelector<HTMLElement>(`[data-team="${CSS.escape(cameFrom)}"]`)
        ?.focus();
    }
  }, [cameFrom]);
  return list;
};

/** The list of an opened team's people, in which the keyboard goes on when a press opened it. */
export const useFocusedList = (
  focused: boolean
): RefObject<HTMLUListElement | null> => {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (focused) {
      list.current?.focus({ preventScroll: true });
    }
  }, [focused]);
  return list;
};
