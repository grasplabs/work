import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";

import { face } from "./face.stylex.ts";
import { standPanel } from "./stage/glass-panel.ts";
import { useSeat } from "./stage/stage.tsx";
import { stephen } from "./stage/stephen.ts";
import type { Seat } from "./stage/stephen.ts";

// A calm screen of the interview link, as every one but the conversation
// stands: a pane of glass at the foot of the room with Stephen over it, on
// one centred axis the serif title and one line of the body's words under
// it, then what there is to do.

const comes = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(16px)" },
});
const narrow = "@container interview (width < 40rem)";
const low = "@container interview (height < 40rem)";

const styles = stylex.create({
  page: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "flex-end",
    flexGrow: 1,
    minHeight: 0,
    boxSizing: "border-box",
    paddingInline: space["3"],
    paddingBlockEnd: {
      default: "5cqh",
      [narrow]: `max(${space["3"]}, env(safe-area-inset-bottom))`,
      [low]: space["3"],
    },
  },
  // As high as its words, and never higher than its room: what is more scrolls in it.
  panel: {
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "35rem",
    maxHeight: "100%",
    overflow: "hidden",
    borderRadius: { default: "38px", [narrow]: "32px" },
    backgroundColor: { default: face.glass, [media.forcedColors]: "Canvas" },
    boxShadow: `${face.edge}, ${face.lift}`,
    backdropFilter: face.blur,
    fontFamily: font.sans,
  },
  wide: { maxWidth: "40rem" },
  // A list to read asks for a calmer ground than the start's few words.
  firm: { backgroundColor: face.glassFirm },
  column: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["5"],
    boxSizing: "border-box",
    minHeight: 0,
    overflowY: "auto",
    paddingInline: { default: "34px", [narrow]: space["5"] },
    paddingBlock: { default: space["8"], [narrow]: space["6"] },
    textAlign: "center",
  },
  later: {
    flexGrow: 1,
    justifyContent: "center",
    animationName: { default: comes, [media.reducedMotion]: "none" },
    animationDuration: "300ms",
    animationDelay: "700ms",
    animationFillMode: "backwards",
  },
  // One after the other, a breath apart.
  part: {
    flexShrink: 0,
    width: "100%",
    animationName: {
      default: comes,
      [media.reducedMotion]: "none",
    },
    animationDuration: "600ms",
    animationTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)",
    animationDelay: {
      default: "120ms",
      ":nth-child(2)": "180ms",
      ":nth-child(n + 3)": "240ms",
    },
    animationFillMode: "backwards",
  },
  words: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["3"],
    textWrap: "balance",
  },
  // What there is to do is as large as it is plain: Damsko's buttons, a size up.
  actions: {
    "--damsko-control-lg": "3.5rem",
    "--damsko-text-sm": "1.0625rem",
    "--damsko-text-sm-line": "1.5rem",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["2"],
  },
  quiet: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: space["2"],
  },
});

/** What he is like on a screen: he waits for them, with a wave first or not, he thanks them, or he stands quietly. */
type Mood = "greets" | "waits" | "thanks" | "still";

const takesMood = (mood: Mood): void => {
  if (mood === "still") {
    stephen.feels("calm", true);
  } else if (mood === "thanks") {
    stephen.day(1);
    stephen.feels("happy");
    stephen.soon([
      0.7,
      () => {
        stephen.acts("thanks");
      },
    ]);
  } else {
    stephen.waits(mood === "greets");
  }
};

/** A screen of its own: a pane of glass before him; `wide` for one that holds a list to read. */
export const Page = ({
  wide = false,
  mood = "still",
  seat = "behind",
  waiting = false,
  children,
}: {
  wide?: boolean;
  mood?: Mood;
  /** Where he is: behind the glass, unless they talked. */
  seat?: Extract<Seat, "behind" | "cheer" | "end">;
  /** Nothing to read yet: the panel stays as the last screen left it, and says so only once it takes a while. */
  waiting?: boolean;
  children: ReactNode;
}) => {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(
    () =>
      panel.current === null ? undefined : standPanel(panel.current, waiting),
    [waiting]
  );
  useSeat(seat);
  useEffect(() => {
    takesMood(mood);
  }, [mood]);
  return (
    <div {...stylex.props(styles.page)}>
      <div
        ref={panel}
        {...stylex.props(
          styles.panel,
          wide && styles.wide,
          wide && styles.firm
        )}
      >
        <div {...stylex.props(styles.column, waiting && styles.later)}>
          {children}
        </div>
      </div>
    </div>
  );
};

/** Reads `words`, if any, out to a screen reader as they come and as they change, in place of those before still waiting. */
const useReadOut = (words: string | undefined, part: string): void => {
  useEffect(() => {
    if (words !== undefined) {
      announce(words, "polite", `calm screen: ${part}`);
    }
  }, [words, part]);
};

/**
 * A screen's title, and a line under it. `live` when the screen answers
 * something just done: then both are read out to a screen reader too.
 */
export const Words = ({
  title,
  line,
  live = false,
}: {
  title: string;
} & ({ live: true; line?: string } | { live?: false; line?: ReactNode })) => {
  useReadOut(live ? title : undefined, "title");
  useReadOut(live && typeof line === "string" ? line : undefined, "line");
  return (
    <div {...stylex.props(styles.part, styles.words)}>
      <Heading level={1} size="xl">
        {title}
      </Heading>
      {line === undefined ? null : <Text size="lg">{line}</Text>}
    </div>
  );
};

/** One part of a screen beside its words and its buttons: it comes in with them. */
export const Part = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.part)}>{children}</div>
);

/** What there is to do on a screen: its one button, and what stands with it. */
export const Actions = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.part, styles.actions)}>{children}</div>
);

/** The quiet ways to do something else: link buttons, side by side, centred. */
export const Quiet = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.part, styles.quiet)}>{children}</div>
);
