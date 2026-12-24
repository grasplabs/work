import type { ChatAsked } from "@grasp-os/shared/chat";
import { MessageAfter } from "@grasp-os/ui/components/message";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { lazy, Suspense, useEffectEvent, useLayoutEffect, useRef } from "react";
import type { ReactNode, RefObject } from "react";

import { isOpenQuestion, wordsOfItem } from "./asked-questions-data.ts";

// What a Soul asks the person is part of what it says: in its bubble, after
// its words, with the choices as rows there, while the box stays under the
// thread for an answer in other words. Once answered, only what it asked is
// left; the answer is the person's own message.

// Load the form controls only when the agent asks for answers.
const AskedQuestions = lazy(async () => {
  const { AskedQuestions: questions } =
    await import("./asked-questions-card.tsx");
  return { default: questions };
});

const styles = stylex.create({
  says: { outline: "none" },
  part: { display: "grid", gridTemplateColumns: "minmax(0, 1fr)" },
  under: { paddingBlockStart: space["3"] },
  // The form has no width of its own to give the bubble: this room for its
  // rows does, where there is as much, and under wider words they fill it.
  room: { width: "24rem", maxWidth: "100%" },
  lines: { rowGap: space["2"] },
  line: { margin: 0, overflowWrap: "anywhere" },
});

/** The questions that wait for the person, and what sends their answers. */
export interface SoulAsking {
  asked: ChatAsked;
  /** The Soul that asks, once it is known. */
  name: string | undefined;
  canSend: boolean;
  /** Sends the answers: true once core took them, false when it did not. */
  onSend: (text: string, bubble: HTMLElement | null) => Promise<boolean>;
}

/**
 * What stands under the words now. The bubble glides to the height it gives
 * it: from the part it takes the place of (`left`), or from the words alone
 * where it came with a new answer.
 */
const Part = ({
  left,
  style,
  children,
}: {
  left: RefObject<number | undefined>;
  style: stylex.StyleXStyles;
  children: ReactNode;
}) => {
  const own = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const comes = useEffectEvent((says: HTMLElement, part: HTMLElement) => {
    // One under way holds its height.
    for (const glide of says.getAnimations()) {
      glide.cancel();
    }
    const height = says.offsetHeight;
    const from =
      left.current ??
      (part.closest("[data-new]") === null
        ? height
        : height - part.offsetHeight);
    if (from !== height && !reduced) {
      says.animate(
        [
          { height: `${from}px`, overflowY: "clip" },
          { height: `${height}px`, overflowY: "clip" },
        ],
        { duration: durations.ui, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
      );
    }
  });
  useLayoutEffect(() => {
    const part = own.current;
    const says = part?.closest<HTMLElement>("[data-slot=soul-says]");
    if (part && says) {
      comes(says, part);
    }
    return () => {
      left.current = says?.offsetHeight;
      // The form goes with its answer (or one from another tab): keep focus on
      // the Soul's words when it was inside the form, never lost to the page.
      if (part?.contains(document.activeElement) === true) {
        says?.focus({ preventScroll: true });
      }
    };
  }, [left]);
  return (
    <div ref={own} {...stylex.props(styles.part, style)}>
      {children}
    </div>
  );
};

/**
 * What a Soul says: its `words`, and under them what it `asked`, to answer
 * while it waits (`asking`), then as plain lines; never a question its words
 * (`text`) say already.
 */
export const SoulSays = ({
  text,
  words,
  asked,
  asking,
}: {
  text: string;
  words: ReactNode;
  asked: ChatAsked | undefined;
  asking: SoulAsking | undefined;
}) => {
  const { t } = useLingui();
  const left = useRef<number>(undefined);
  const says = useRef<HTMLDivElement>(null);
  const name = asking?.name;
  const untold = (asked?.questions ?? [])
    .map(wordsOfItem)
    .filter((question) => !text.includes(question));
  const under = text !== "" && styles.under;
  const lines = untold.map((question) => (
    <p key={question} {...stylex.props(styles.line)}>
      {question}
    </p>
  ));
  return (
    <div
      data-slot="soul-says"
      ref={says}
      tabIndex={-1}
      {...stylex.props(styles.says)}
    >
      {words}
      <MessageAfter>
        {asked !== undefined &&
        asking?.asked.callId === asked.callId &&
        !isOpenQuestion(asked) ? (
          <Suspense
            fallback={
              <Part left={left} style={under}>
                {lines[0]}
              </Part>
            }
          >
            <Part left={left} style={under}>
              <div {...stylex.props(styles.room)} />
              <AskedQuestions
                asked={asked}
                canSend={asking.canSend}
                inBubble
                name={name === undefined ? t`Grasp asks` : t`${name} asks`}
                onSend={async (answers) =>
                  await asking.onSend(answers, says.current)
                }
                told={asked.questions.length === 1 && untold.length === 0}
              />
            </Part>
          </Suspense>
        ) : (
          <Part
            key="lines"
            left={left}
            style={lines.length > 0 && [styles.lines, under]}
          >
            {lines}
          </Part>
        )}
      </MessageAfter>
    </div>
  );
};
