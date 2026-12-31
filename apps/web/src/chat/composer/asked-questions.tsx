import type { ChatAsked } from "@grasp-os/shared/chat-asks";
import { Button } from "@grasp-os/ui/components/button";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { ComponentProps } from "react";

import { groundToBox, ownGround } from "../over-log.tsx";
import { AskOfferSaid } from "./ask-offer.tsx";
import type { AskOffer } from "./ask-offer.tsx";
import type { AskAnswer } from "./asked-questions-data.ts";
import { boxOff, Composer } from "./composer.tsx";
import { ModelsUnavailableNotice } from "./models-unavailable.tsx";

export { answersText, askedOf, pendingAsk } from "./asked-questions-data.ts";
export type { AskAnswer } from "./asked-questions-data.ts";

// Load the form controls only when the agent asks for answers.
const AskedQuestionsCard = lazy(async () => {
  const { AskedQuestionsCard: card } =
    await import("./asked-questions-card.tsx");
  return { default: card };
});

const styles = stylex.create({
  // Only a hold for where focus goes: no box of its own in the layout.
  room: { display: "contents" },
  // What the chat is about, over what stands in the place of the box and
  // its band: as the band has it.
  scope: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    minWidth: 0,
    paddingBlock: space["1"],
    paddingInline: space["3"],
  },
});

/** Where focus goes as the questions and the box change places. */
type FocusTo = "box" | "questions";

/**
 * The box's text, or the question shown and its first answer, in `room`.
 * A box that is off (no AI provider) has no text: its link to the AI
 * providers (an admin's), else the way back to the questions.
 */
const focusIn = (room: HTMLElement, to: FocusTo): void => {
  if (to === "box") {
    (
      room.querySelector<HTMLElement>('[role="textbox"]') ??
      room.querySelector<HTMLElement>('a[data-slot="no-provider-box"]') ??
      room.querySelector<HTMLElement>('[data-slot="back-to-questions"]')
    )?.focus();
    return;
  }
  const answers = room.querySelectorAll<HTMLElement>(
    "[role=radio], [role=checkbox], textarea, input:not([type=hidden]), [role=combobox], [role=switch]"
  );
  [...answers].find((answer) => answer.closest("[hidden]") === null)?.focus();
};

/** The box's text in `room`, focused with the cursor after its last word. */
const focusEnd = (room: HTMLElement): void => {
  const box = room.querySelector<HTMLElement>('[role="textbox"]');
  if (box === null) {
    return;
  }
  box.focus();
  const selection = getSelection();
  selection?.selectAllChildren(box);
  selection?.collapseToEnd();
};

/** The way back to the questions, in the box at its end, once the person chose to type instead. */
const BackToQuestions = ({
  asked,
  onBack,
}: {
  asked: ChatAsked;
  onBack: () => void;
}) => {
  const { t } = useLingui();
  const count = asked.questions.length;
  return (
    <Button
      aria-label={t`${plural(count, { one: "Back to the question", other: "Back to the # questions" })}`}
      data-slot="back-to-questions"
      onClick={onBack}
      size="sm"
      type="button"
      variant="secondary"
    >
      {t({
        message: plural(count, { one: "# question", other: "# questions" }),
        comment:
          "The small button in the chat's box that goes back to the questions Grasp asked, once the person chose to type instead.",
      })}
    </Button>
  );
};

/** How long the person has written nothing before questions take the box's place, as in T3 Code. */
const writtenMs = 1500;

/**
 * Whether the person is writing in the box now, typed or dictated: from
 * its words changing until they stand still for `writtenMs`, or are sent
 * or cleared. `wrote` hears each change.
 */
const useWriting = (): { writing: boolean; wrote: (text: string) => void } => {
  const [writing, setWriting] = useState(false);
  const idle = useRef(0);
  useEffect(
    () => () => {
      window.clearTimeout(idle.current);
    },
    []
  );
  return {
    writing,
    wrote: (text) => {
      window.clearTimeout(idle.current);
      setWriting(text.trim() !== "");
      idle.current = window.setTimeout(() => {
        setWriting(false);
      }, writtenMs);
    },
  };
};

/**
 * The box to ask in, or, while questions wait for the person (`asking`:
 * the agent's, or a page's own opening), those questions in its place,
 * until they answer or choose to type instead; then a way back to them
 * in it. Questions that come while the person is writing wait until
 * they pause: the box never goes from under their hands.
 */
export const AskOrCompose = ({
  asking,
  onAnswer,
  offer,
  reveal = 0,
  ...composer
}: ComponentProps<typeof Composer> & {
  asking: ChatAsked | undefined;
  onAnswer: (text: string, given: readonly AskAnswer[]) => Promise<boolean>;
  /** A question asked from the page over a draft, offered above the box (ask-offer.tsx). */
  offer?: AskOffer;
  /**
   * Counts the page's asks in the chat: each shows the box, over questions
   * that wait too, as Type instead does, keeping their answers.
   */
  reveal?: number;
}) => {
  const [typing, setTyping] = useState<string>();
  const [revealed, setRevealed] = useState(reveal);
  if (revealed !== reveal) {
    setRevealed(reveal);
    if (asking !== undefined) {
      setTyping(asking.callId);
    }
  }
  // No AI provider: the box says so, and nothing is offered over it.
  const noProvider = boxOff(composer.models, composer.model);
  const { onRetry } = composer;
  const { writing, wrote } = useWriting();
  const asked =
    composer.personalUnavailable !== true &&
    asking !== undefined &&
    typing !== asking.callId &&
    !writing;
  // What the chat is about never goes: where the band over the box has no
  // place for it, it stands on its own.
  const { subject } = composer;
  const hideOffer = asked || noProvider;
  const bandless = hideOffer || offer !== undefined;
  // Type instead (or Escape) takes focus to the box; Back to the question,
  // to the question; once each is drawn.
  const room = useRef<HTMLDivElement>(null);
  const focusTo = useRef<FocusTo | null>(null);
  useEffect(() => {
    if (!asked && focusTo.current === "box" && room.current !== null) {
      focusTo.current = null;
      focusIn(room.current, "box");
    }
  }, [asked]);
  // The card can still be loading when the box disappears. Move its
  // cursor only once the answers are on screen.
  const inBox = useRef(false);
  const onShow = () => {
    if (
      (inBox.current || focusTo.current === "questions") &&
      room.current !== null
    ) {
      focusTo.current = null;
      inBox.current = false;
      focusIn(room.current, "questions");
    }
  };
  // Once the offer is gone: the cursor at the end of the box's text, after
  // the question `added`; else in the box as it was.
  const onOfferDone = (added: boolean) => {
    requestAnimationFrame(() => {
      if (room.current !== null) {
        if (added) {
          focusEnd(room.current);
        } else {
          focusIn(room.current, "box");
        }
      }
    });
  };
  return (
    <div
      onBlur={() => {
        inBox.current = false;
      }}
      onFocus={() => {
        inBox.current = !asked;
      }}
      ref={room}
      {...stylex.props(styles.room)}
    >
      <AskOfferSaid offer={hideOffer ? undefined : offer} />
      {bandless && subject?.scoped === true ? (
        <div {...stylex.props(styles.scope, ownGround, groundToBox)}>
          {subject.line}
          {subject.more}
        </div>
      ) : null}
      {asking === undefined ? null : (
        <Suspense fallback={null}>
          <AskedQuestionsCard
            asked={asking}
            busy={composer.busy}
            failure={composer.failure}
            hidden={!asked}
            key={asking.callId}
            model={composer.model}
            models={composer.models}
            onSend={onAnswer}
            onShow={onShow}
            onType={() => {
              setTyping(asking.callId);
              focusTo.current = "box";
            }}
          >
            {asked ? composer.children : null}
          </AskedQuestionsCard>
        </Suspense>
      )}
      {asked ? (
        <ModelsUnavailableNotice
          onRetry={onRetry}
          text={composer.unavailable}
        />
      ) : (
        <Composer
          {...composer}
          {...(offer === undefined || noProvider
            ? {}
            : {
                offer: {
                  ...offer,
                  onAdd: () => {
                    offer.onAdd();
                    onOfferDone(true);
                  },
                  onDismiss: () => {
                    offer.onDismiss();
                    onOfferDone(false);
                  },
                },
              })}
          before={
            asking === undefined || typing !== asking.callId ? undefined : (
              <BackToQuestions
                asked={asking}
                onBack={() => {
                  setTyping(undefined);
                  focusTo.current = "questions";
                }}
              />
            )
          }
          onText={(text) => {
            wrote(text);
            composer.onText(text);
          }}
        />
      )}
    </div>
  );
};
