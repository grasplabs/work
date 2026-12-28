import { Heading } from "@grasp-os/ui/components/heading";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { useMinute } from "../hooks/use-minute.ts";
import { homeStyles } from "./home-styles.ts";

// Home's title, the greeting ("Good morning, Sanne"), in Damsko's serif at
// 32px. The time and the person are known before anything is read, so it
// stands as it is while Home waits (home-pending.tsx) and stays put as what
// waits comes in under it.

/** The part of the day it is, at `hour`, for the greeting. */
const partOfDay = (hour: number): "morning" | "afternoon" | "evening" => {
  if (hour < 12) {
    return "morning";
  }
  return hour < 18 ? "afternoon" : "evening";
};

/** The greeting, by the part of the day, and the person's first name. */
export const HomeHello = ({ name }: { name: string | undefined }) => {
  const { t } = useLingui();
  // Read as Home mounts and each minute, never while it renders.
  const part = partOfDay(useMinute().getHours());
  const words = {
    morning: t({
      message: "Good morning",
      context: "the day's greeting, before the name",
    }),
    afternoon: t({
      message: "Good afternoon",
      context: "the day's greeting, before the name",
    }),
    evening: t({
      message: "Good evening",
      context: "the day's greeting, before the name",
    }),
  }[part];
  const first = name?.trim().split(/\s+/u)[0] ?? "";
  return (
    <Heading level={1} size="lg">
      {words} <span {...stylex.props(homeStyles.name)}>{first}</span>
    </Heading>
  );
};
