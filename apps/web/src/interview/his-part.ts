import type { InterviewProgress } from "@grasp-os/shared/interview-links";
import type { Doing, Feeling, Trick } from "@grasp-os/souls/draw";
import { useEffect, useRef } from "react";

import { useProgress } from "./kept.ts";
import { liveLevels, useLoop } from "./loop.ts";
import type { LoopState } from "./loop.ts";
import { micLevel } from "./mic.ts";
import { budgetMinutes, minutesAt } from "./progress.ts";
import { useSaying, voiceLevel } from "./speech.ts";
import { stephen } from "./stage/stephen.ts";

// Stephen's own part in the talk: he listens, thinks and speaks as the
// conversation does, his mouth goes with his voice, and what he feels
// follows what is said.

/**
 * How loud he is, 0 to 1: as his voice is heard, or, where nobody can hear
 * him, a voice's rise and fall at the pace of speech.
 */
const loud = (heard: number, at: number): number => {
  if (heard > 0.01) {
    return Math.min(1, heard * 2.2);
  }
  // Syllables, about five a second, in phrases that rise and fall, with a breath now and then.
  const syllable = Math.abs(Math.sin(at / 100)) ** 0.6;
  const phrase = 0.5 + 0.5 * Math.sin(at / 900);
  const breath = Math.sin(at / 2300) > 0.85 ? 0.3 : 1;
  return (0.25 + 0.75 * syllable * phrase) * breath;
};

/** What each sign of the conversation (core, words.ts) makes of him. */
const signs: Partial<
  Record<NonNullable<LoopState["sign"]>, readonly [Feeling, Trick | null]>
> = {
  pen: ["curious", "nod"],
  check: ["happy", "nod"],
  heart: ["proud", null],
  aha: ["surprised", null],
  smile: ["happy", null],
};

/** What kind of thing they told last, as he wrote it down, and how he takes it. */
const taken: Partial<
  Record<InterviewProgress["facts"][number]["tag"], Feeling>
> = {
  wait: "unsure",
  exception: "surprised",
  workaround: "surprised",
  wish: "happy",
  done: "proud",
};

/** What he feels as he begins to say `line`, with what he `noted` last. */
export const feelingIn = (
  line: string,
  noted: InterviewProgress["facts"][number]["tag"] | undefined
): Feeling => {
  const felt = noted === undefined ? undefined : taken[noted];
  if (felt !== undefined) {
    return felt;
  }
  if (line.includes("!")) {
    return "happy";
  }
  return line.trimEnd().endsWith("?") ? "curious" : "calm";
};

/** How far the light goes from the first question to the last. */
const dayOf = (minutes: number): number =>
  0.12 + 0.66 * Math.min(1, minutes / budgetMinutes);

/**
 * Stephen in the talk, for as long as it stands. `guiding`: he shows round
 * (guide.tsx says what he feels then); `resting`: they paused.
 */
export const useHisPart = ({
  guiding,
  resting,
}: {
  guiding: boolean;
  resting: boolean;
}): Doing => {
  const loop = useLoop();
  const saying = useSaying();
  const progress = useProgress();
  const guideDoes = saying === null ? "idle" : "speaking";
  const talkDoes = guiding ? guideDoes : loop.doing;
  const doing: Doing = resting ? "sleeping" : talkDoes;

  useEffect(() => {
    stephen.does(doing);
    stephen.leans(doing === "listening");
    stephen.hears({
      his: () =>
        doing === "speaking"
          ? loud(Math.max(liveLevels().his, voiceLevel()), performance.now())
          : 0,
      theirs: () => (doing === "listening" ? micLevel() : 0),
    });
    if (doing === "listening") {
      stephen.feels("curious", true);
    }
  }, [doing]);

  useEffect(() => {
    stephen.rests(resting);
    return () => {
      stephen.rests(false);
    };
  }, [resting]);

  useEffect(
    () => () => {
      stephen.does("idle");
      stephen.leans(false);
      stephen.watches(null);
      stephen.hears({ his: () => 0, theirs: () => 0 });
    },
    []
  );

  // Each line of his begins with how he takes what they told before it.
  const noted = progress.facts.at(-1);
  const took = useRef({ line: loop.saying, note: noted?.id });
  const { line, saying: which } = loop;
  useEffect(() => {
    if (guiding || resting || line === "" || took.current.line === which) {
      return;
    }
    const news = noted !== undefined && noted.id !== took.current.note;
    took.current = { line: which, note: noted?.id };
    stephen.feels(feelingIn(line, news ? noted.tag : undefined));
  }, [which, line, noted, guiding, resting]);

  const { sign } = loop;
  useEffect(() => {
    const does = sign === null || guiding || resting ? undefined : signs[sign];
    if (does !== undefined) {
      const [feels, acts] = does;
      stephen.feels(feels);
      if (acts !== null) {
        stephen.acts(acts);
      }
    }
  }, [sign, guiding, resting]);

  const day = guiding ? 0.12 : dayOf(minutesAt(progress, progress.seenAt ?? 0));
  useEffect(() => {
    stephen.day(day);
  }, [day]);
  return doing;
};
