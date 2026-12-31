import type { InterviewLine } from "@grasp-os/shared/interview-links";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@grasp-os/ui/components/message-scroller";
import { media } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { face } from "./face.stylex.ts";
import { usePointedAt } from "./guide-points.ts";
import { useGuideSaid } from "./guide-said.ts";
import { keepNow, update, useProgress } from "./kept.ts";
import { useLoop } from "./loop.ts";
import type { LoopState } from "./loop.ts";
import { withLineText, withoutLine } from "./progress.ts";
import { fits, pointed, room } from "./talk.stylex.ts";
import { TalkLine } from "./transcript-looks.tsx";
import type { Placed } from "./transcript-looks.tsx";
import { WorkingLine } from "./working-line.tsx";
import type { Work } from "./working-line.tsx";

// The talk as it stands written: a pane that belongs to the window, on its
// side and its foot, beside Stephen or, on a phone, under him. It is a chat
// as with any Soul (Damsko's MessageScroller): it starts at the top, the
// words come in as they are said, and once it is longer than its room its end
// stays in view until they scroll back. What they say comes in it as it is
// heard. Each line can be removed, by them alone, once confirmed (GRA-1897).
// Whose a line is stays as core keeps it (`from: "stephen" | "person"`).

const styles = stylex.create({
  pane: {
    position: "absolute",
    insetBlockEnd: 0,
    insetInlineEnd: 0,
    boxSizing: "border-box",
    width: { default: room.paneWide, [fits.narrow]: "100%" },
    height: { default: "100%", [fits.narrow]: `min(${room.paneHigh}, 100%)` },
    overflow: "clip",
    borderStartStartRadius: { default: "38px", [fits.narrow]: "32px" },
    borderStartEndRadius: { default: 0, [fits.narrow]: "32px" },
    backgroundColor: {
      default: face.glassFirm,
      [media.forcedColors]: "Canvas",
    },
    backdropFilter: face.blur,
    boxShadow:
      "inset 1px 1px 0 rgb(255 255 255 / 0.9), 0 0 90px -40px rgb(30 30 120 / 0.6)",
    transitionProperty: "opacity, box-shadow",
    transitionDuration: "600ms",
    animationName: {
      default: stylex.keyframes({
        from: { opacity: 0, transform: "translateY(26px) scale(0.97)" },
      }),
      [media.reducedMotion]: "none",
    },
    animationDuration: "700ms",
    animationTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  },
  resting: { opacity: 0.72 },
  log: {
    height: {
      default: "100%",
      [fits.narrow]: `calc(100% - ${room.behindBox})`,
    },
  },
  // Each row of the scroller has 16 px of its own round it: less of it between two messages.
  first: { marginBlockStart: "8px", marginBlockEnd: "-16px" },
  next: { marginBlockStart: "0px", marginBlockEnd: "-16px" },
  goesOn: { marginBlockStart: "-10px", marginBlockEnd: "-16px" },
  latest: { insetBlockEnd: { default: 0, [fits.narrow]: "38px" } },
});

/** Removes a line of the transcript, once confirmed: it can't be undone. */
export const RemoveLine = ({
  at,
  after = false,
  onRemove,
}: {
  at: number | null;
  /** The talk is over: there is no summary to come. */
  after?: boolean;
  onRemove: (at: number | null) => void;
}) => {
  const { t } = useLingui();
  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (!open) {
          onRemove(null);
        }
      }}
      open={at !== null}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Remove this message?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {after
              ? t`The message is deleted now, and so is what I marked in it. What I wrote down from our talk stays as it is. This can’t be undone.`
              : t`The message is deleted now, and so is what I marked in it. If something from it is still in my summary at the end, tell me then and I’ll take it out. This can’t be undone.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t`Cancel`}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              onRemove(at);
            }}
            variant="destructive"
          >
            {t`Remove`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/** The part of `text` before what he hasn't begun to say yet. */
const begun = (text: string, unsaid: string): string =>
  text.slice(0, text.length - unsaid.length).trimEnd();

/**
 * The lines as they stand: a line of his that the session told ahead of his
 * voice isn't there until he begins it, and one he says that isn't written
 * down yet is. `comes`: he is saying the last of them.
 */
export const heardSoFar = (
  lines: InterviewLine[],
  loop: Pick<LoopState, "doing" | "line" | "from" | "ahead">
): { lines: InterviewLine[]; comes: boolean } => {
  const last = lines.at(-1);
  const his = last?.from === "stephen" && last.removed !== true ? last : null;
  const without = (unsaid: string) => {
    const text = begun(his?.text ?? "", unsaid);
    const before = lines.slice(0, -1);
    return {
      lines:
        his === null || text === "" ? before : [...before, { ...his, text }],
      comes: true,
    };
  };
  if (loop.ahead !== null && his?.text.endsWith(loop.ahead) === true) {
    return without(loop.ahead);
  }
  if (
    loop.doing !== "speaking" ||
    loop.line === "" ||
    loop.from >= loop.line.length
  ) {
    return { lines, comes: false };
  }
  const written = his?.text.endsWith(loop.line) === true;
  if (loop.from === 0) {
    return written ? without(loop.line) : { lines, comes: false };
  }
  return {
    lines: written ? lines : [...lines, { from: "stephen", text: loop.line }],
    comes: true,
  };
};

/** What they are saying now stands where it will stay: after the words of theirs it goes on from, or on a line of its own. */
export const withComing = (
  lines: InterviewLine[],
  coming: string
): InterviewLine[] => {
  if (coming === "") {
    return lines;
  }
  const last = lines.at(-1);
  const goesOn =
    last?.from === "person" && last.removed !== true && last.typed !== true;
  return goesOn
    ? [...lines.slice(0, -1), { ...last, text: `${last.text} ${coming}` }]
    : [...lines, { from: "person", text: coming }];
};

/** The place `line` is kept at; none for one that isn't kept yet, or stands there only in part. */
const placeOf = (
  kept: InterviewLine | undefined,
  line: InterviewLine,
  at: number
): number | null =>
  kept?.from === line.from &&
  (kept.text === line.text ||
    (line.from === "person" && line.text.startsWith(`${kept.text} `)))
    ? at
    : null;

/** Every line where it stands: his guide first, on this page only, then the conversation. */
const usePlaced = (): Placed[] => {
  const { lines } = useProgress();
  const loop = useLoop();
  const guide = useGuideSaid();
  const his = heardSoFar(lines, loop);
  const coming = loop.said?.waiting === true ? loop.said.text : "";
  const all = withComing(his.lines, coming);
  const newest = all.findLastIndex(
    ({ from, removed }) => from === "person" && removed !== true
  );
  const last = all.length - 1;
  // What stood there as the talk opened is no news; what comes after comes word by word.
  // oxlint-disable-next-line react/hook-use-state -- read once
  const [stood] = useState(guide.lines.length + all.length);
  return [
    ...guide.lines.map((text, at): Placed => ({
      line: { from: "stephen", text },
      place: null,
      saying: guide.saying && at === guide.lines.length - 1,
      fresh: at >= stood || (guide.saying && at === guide.lines.length - 1),
      newest: false,
    })),
    ...all.map((line, at): Placed => {
      const saying =
        at === last && (line.from === "stephen" ? his.comes : coming !== "");
      return {
        line,
        // Kept, also while more is added to it: then it can be put right.
        place: placeOf(lines[at], line, at),
        saying,
        fresh:
          line.typed !== true && (saying || guide.lines.length + at >= stood),
        newest: at === newest,
      };
    }),
  ];
};

/** He goes on from a line of his own: closer to it than to theirs. */
const goesOn = (placed: Placed[], at: number): boolean =>
  placed[at]?.line.from === "stephen" &&
  placed[at - 1]?.line.from === "stephen";

/** The talk, written, with the line Stephen works on under the last of it. */
export const Transcript = ({
  work,
  resting = false,
}: {
  work: Work | null;
  /** They paused: it stands back a little. */
  resting?: boolean;
}) => {
  const { t } = useLingui();
  const [removing, setRemoving] = useState<number | null>(null);
  const placed = usePlaced();
  const { lines } = useProgress();
  const shown = usePointedAt("transcript");
  return (
    <aside
      aria-label={t`Transcript`}
      {...stylex.props(
        styles.pane,
        resting && styles.resting,
        shown && pointed.at
      )}
    >
      <MessageScrollerProvider autoScroll>
        <MessageScroller style={styles.log}>
          <MessageScrollerViewport aria-label={t`Transcript`}>
            <MessageScrollerContent flows foot={<WorkingLine work={work} />}>
              {placed.map((one, at) => (
                // The conversation only grows: a line's place is what it is, and core removes it by it.
                <MessageScrollerItem
                  key={at}
                  messageId={String(at)}
                  scrollAnchor={one.line.from === "person"}
                  style={[
                    styles.next,
                    at === 0 && styles.first,
                    goesOn(placed, at) && styles.goesOn,
                  ]}
                >
                  <TalkLine
                    onEdit={(text) => {
                      const { place } = one;
                      if (place !== null) {
                        // Kept at once, as a removal is: their own words, put right. What
                        // they are saying now isn't in it yet: it is kept once it is said.
                        const { text: keptText = "" } = lines[place] ?? {};
                        const coming = one.line.text.length - keptText.length;
                        const said = text.slice(0, text.length - coming);
                        update((now) => withLineText(now, place, said));
                        keepNow();
                      }
                    }}
                    onRemove={() => {
                      setRemoving(one.place);
                    }}
                    placed={one}
                  />
                </MessageScrollerItem>
              ))}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton style={styles.latest} />
        </MessageScroller>
      </MessageScrollerProvider>
      <RemoveLine
        at={removing}
        onRemove={(at) => {
          setRemoving(null);
          if (at !== null) {
            // Kept at once: removing can't wait for the next save.
            update((now) => withoutLine(now, at));
            keepNow();
          }
        }}
      />
    </aside>
  );
};
