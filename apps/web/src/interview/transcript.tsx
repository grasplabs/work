import type { InterviewLine } from "@grasp-os/shared/interview-links";
import { interviewerNames } from "@grasp-os/shared/onboarding";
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
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { useGuideSaid } from "./guide-said.ts";
import { useInterviewer } from "./kept.ts";
import { useLoop } from "./loop.ts";
import type { LoopState } from "./loop.ts";
import { spokenLines } from "./progress.ts";
import { ChatLine } from "./transcript-looks.tsx";
import type { Placed } from "./transcript-looks.tsx";

// The transcript (prototype `interview-view.tsx`, `Transcript`), on screen
// all the while they talk, on a phone once they open it: a normal chat,
// Damsko's MessageScroller of Messages, the interviewer at the start and
// them at the end, with what he marked in their words. It fills its block
// beside the stage, or under it, and follows the newest line. It scrolls in
// itself; the page around it never does.
// Each line can be removed, by them alone, once confirmed (GRA-1897): only
// they read what was said, so only they can say which words should go.
// Whose a line is stays as core keeps it (`from: "stephen" | "person"`);
// only its side of the chat is read from it here.

export const transcriptId = "interview-transcript";

const styles = stylex.create({
  aside: {
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    height: "100%",
  },

  thread: { display: "flex", flexGrow: 1, minHeight: 0 },
  // A new turn stands apart from the one before; lines of one turn keep the scroller's own rhythm.
  turn: { paddingBlockStart: space["2"] },
});

/** Removes a line of the transcript, once confirmed: it can't be undone. */
const RemoveLine = ({
  at,
  onRemove,
}: {
  at: number | null;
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
            {t`The message is deleted now, and so is what I marked in it. If something from it is still in my summary at the end, tell me then and I’ll take it out. This can’t be undone.`}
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

/**
 * The lines where they stand, each told whether it starts a turn; `saying` is the place of his line
 * as he says it. For whoever types, his newest one is what there is to answer.
 */
const placedOf = (
  lines: InterviewLine[],
  saying: number | null,
  replying: boolean,
  guided: number,
  typing: boolean
): Placed[] =>
  lines.map((line, place) => ({
    line,
    place,
    starts: place === 0 || lines[place - 1]?.from !== line.from,
    saying: place === saying || (replying && place === lines.length - 1),
    guide: place < guided,
    asks: typing && place === lines.length - 1 && line.from === "stephen",
  }));

/** Which line he is saying now, guide first: the last of his guide while it comes in, else his line after it. */
const sayingAt = (
  his: number | null,
  guided: number,
  guiding: boolean
): number | null => {
  if (his !== null) {
    return his + guided;
  }
  return guiding && guided > 0 ? guided - 1 : null;
};

/** As much of a line as is said, `count` characters, to the end of its last whole word. */
const saidOf = (text: string, count: number): string => {
  if (count >= text.length) {
    return text;
  }
  const cut = text.lastIndexOf(" ", count);
  return cut <= 0 ? "" : text.slice(0, cut);
};

/**
 * The transcript as far as he has said it: his line comes in word by word
 * with his voice, as on the stage. One the session told ahead of his voice
 * isn't there until he begins it; one he says that isn't written down yet
 * is there as far as he got.
 */
const saidSoFar = (
  lines: InterviewLine[],
  loop: Pick<LoopState, "doing" | "line" | "from" | "ahead">
): { lines: InterviewLine[]; saying: number | null } => {
  const last = lines.at(-1);
  const his = last?.from === "stephen" && last.removed !== true ? last : null;
  if (
    loop.ahead !== null &&
    loop.ahead !== "" &&
    his?.text.endsWith(loop.ahead) === true
  ) {
    const said = saidOf(his.text, his.text.length - loop.ahead.length);
    return said === ""
      ? { lines: lines.slice(0, -1), saying: null }
      : {
          lines: [...lines.slice(0, -1), { ...his, text: said }],
          saying: lines.length - 1,
        };
  }
  if (
    loop.doing !== "speaking" ||
    loop.line === "" ||
    loop.from >= loop.line.length
  ) {
    return { lines, saying: null };
  }
  if (his?.text.endsWith(loop.line) === true) {
    const said = saidOf(
      his.text,
      his.text.length - loop.line.length + loop.from
    );
    return said === ""
      ? { lines: lines.slice(0, -1), saying: null }
      : {
          lines: [...lines.slice(0, -1), { ...his, text: said }],
          saying: lines.length - 1,
        };
  }
  const said = saidOf(loop.line, loop.from);
  if (said === "") {
    return { lines, saying: null };
  }
  return {
    lines: [...lines, { from: "stephen", text: said }],
    saying: lines.length,
  };
};

/** The rows of the transcript, each scrolled to as it comes. */
const Rows = ({
  lines,
  saying,
  replying,
  guided,
  typing,
  onRemove,
  onEdit,
}: {
  lines: InterviewLine[];
  saying: number | null;
  replying: boolean;
  /** How many lines at the top are his guide's: they can't be removed. */
  guided: number;
  typing: boolean;
  onRemove: (place: number) => void;
  onEdit: (place: number, text: string) => void;
}) => {
  const who = interviewerNames[useInterviewer()];
  const placed = placedOf(lines, saying, replying, guided, typing);
  return placed.map((one) => (
    // The conversation only grows: a line's place is what it is, and core removes it by it.
    <MessageScrollerItem key={one.place} messageId={String(one.place)}>
      <div
        data-line-from={one.line.from}
        {...stylex.props(one.place > 0 && one.starts && styles.turn)}
      >
        <ChatLine
          onEdit={(text) => {
            onEdit(one.place, text);
          }}
          onRemove={() => {
            onRemove(one.place);
          }}
          placed={one}
          who={who}
        />
      </div>
    </MessageScrollerItem>
  ));
};

/** What the transcript shows: his guide first, then the conversation, as far as he has said it. */
const useShown = (lines: InterviewLine[]) => {
  const loop = useLoop();
  const guide = useGuideSaid();
  const said = saidSoFar(lines, loop);
  // Preview the same merge that will be kept. The scroller and the bubble
  // keep their identity when a tentative segment becomes a saved answer.
  const visible =
    loop.said === null
      ? said.lines
      : spokenLines(said.lines, { from: "person", text: loop.said });
  // His guide stands first, on this page only: the conversation's places start after it.
  const before = guide.lines.length;
  return {
    lines: [
      ...guide.lines.map((text): InterviewLine => ({ from: "stephen", text })),
      ...visible,
    ],
    saying: sayingAt(said.saying, before, guide.saying),
    replying: visible !== said.lines,
    guided: before,
  };
};

export const Transcript = ({
  typing,
  lines,
  onRemove,
  onEdit,
}: {
  /** They type: his newest line is read here, and stands out. */
  typing: boolean;
  lines: InterviewLine[];
  /** Removes the line at its place, for good. */
  onRemove: (at: number) => void;
  /** Puts their own line at its place right, in their words. */
  onEdit: (at: number, text: string) => void;
}) => {
  const { t } = useLingui();
  const [removing, setRemoving] = useState<number | null>(null);
  const shown = useShown(lines);
  return (
    <aside
      aria-label={t`Transcript`}
      id={transcriptId}
      {...stylex.props(styles.aside)}
    >
      {/* Nothing said yet: empty, as the first words are about to roll in (Ruben). */}
      {shown.lines.length === 0 ? null : (
        <div {...stylex.props(styles.thread)}>
          <MessageScrollerProvider autoScroll>
            <MessageScroller>
              <MessageScrollerViewport aria-label={t`Transcript`}>
                <MessageScrollerContent>
                  <Rows
                    guided={shown.guided}
                    lines={shown.lines}
                    onEdit={(place, text) => {
                      onEdit(place - shown.guided, text);
                    }}
                    onRemove={(place) => {
                      setRemoving(place - shown.guided);
                    }}
                    replying={shown.replying}
                    saying={shown.saying}
                    typing={typing}
                  />
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton />
            </MessageScroller>
          </MessageScrollerProvider>
        </div>
      )}
      <RemoveLine
        at={removing}
        onRemove={(at) => {
          setRemoving(null);
          if (at !== null) {
            onRemove(at);
          }
        }}
      />
    </aside>
  );
};
