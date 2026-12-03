import { useLingui } from "@lingui/react/macro";

import type { DayView, Horizon } from "./day.ts";

// The day's own words, shared by the page and the sidebar's Inbox view, so
// the two name each part of the day and each layout alike.

/** Each part of the day's name. */
export const useHorizonWords = (): Record<Horizon, string> => {
  const { t } = useLingui();
  return {
    now: t({ message: "Now", context: "inbox: what needs the person first" }),
    today: t({ message: "Later today", context: "inbox: part of the day" }),
    week: t({ message: "This week", context: "inbox: part of the day" }),
  };
};

/** Each way to lay the day out, by its name. */
export const useLayoutWords = (): Record<DayView, string> => {
  const { t } = useLingui();
  return {
    day: t({
      message: "The day",
      context: "inbox layout: the greeting, the list and the cards",
    }),
    quiet: t({ message: "By time", context: "inbox layout" }),
    who: t({ message: "By who", context: "inbox layout" }),
    focus: t({ message: "One at a time", context: "inbox layout" }),
    lab: t({
      message: "Directions",
      context: "inbox layout: looks for the cards to choose from",
    }),
    basis: t({
      message: "Foundations",
      context: "inbox layout: the board that tests the cards' foundation",
    }),
  };
};
