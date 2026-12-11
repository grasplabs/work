import type { HomeBriefCard } from "@grasp-os/shared/home-brief";
import { homeBriefLimits } from "@grasp-os/shared/home-brief";
import { Button } from "@grasp-os/ui/components/button";
import { MessageAction } from "@grasp-os/ui/components/message";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverDescription,
  PopoverFooter,
  PopoverHeader,
  PopoverTitle,
} from "@grasp-os/ui/components/popover";
import {
  ArrowUpRightIcon,
  EyeOffIcon,
  Icon,
  ThumbsDownFilledIcon,
  ThumbsDownIcon,
  ThumbsUpFilledIcon,
  ThumbsUpIcon,
} from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { useCoreAction } from "../use-core-action.ts";
import { cardStyles } from "./home-card-styles.ts";
import { useHomeTune } from "./home-tune.tsx";

// Whether a notice of the brief was useful, as Damsko's message actions
// rate an answer: a quiet icon button with its tooltip, a rating given
// stays pressed (its icon filled) until it is pressed again, and up and
// down exclude each other (`home.setFeedback`). Not useful: right there,
// a way to see less like it, a rule added to what the brief leaves out.
// Then the way to the thing itself, where the notice names one.

/** The rule "Leave out similar" adds: the notice's title and its source, within a rule's length. */
const useSimilarRule = (card: HomeBriefCard): string => {
  const { t } = useLingui();
  const { title } = card;
  const tool = card.source.name;
  return t`Things like “${title}” from ${tool}`.slice(
    0,
    homeBriefLimits.maxRuleLength
  );
};

/** The thumbs on a notice's head, and the way to its source. */
export const Thumbs = ({ card }: { card: HomeBriefCard }) => {
  const { t } = useLingui();
  const tune = useHomeTune();
  const { run } = useCoreAction();
  const [feedback, setFeedback] = useState(card.feedback);
  const [asking, setAsking] = useState(false);
  const rule = useSimilarRule(card);
  const tool = card.source.name;
  const rate = async (rating: "up" | "down") => {
    const next = feedback === rating ? null : rating;
    const was = feedback;
    setFeedback(next);
    setAsking(next === "down");
    const given = await run(
      async (session) =>
        await session.home.setFeedback({ cardId: card.id, feedback: next }),
      tune.failed
    );
    if (given === undefined) {
      setFeedback(was);
    }
  };
  const leaveOut = async () => {
    setAsking(false);
    const given = await run(
      async (session) =>
        await session.home.setFeedback({
          cardId: card.id,
          feedback: "down",
          muteRule: rule,
        }),
      tune.failed
    );
    if (given !== undefined) {
      tune.muted(rule, given.preferences);
    }
  };
  return (
    <span
      {...stylex.props(
        cardStyles.thumbs,
        feedback !== null && cardStyles.shown
      )}
    >
      <MessageAction
        aria-label={t({ message: "Useful", context: "rates a card" })}
        onClick={() => {
          void rate("up");
        }}
        pressed={feedback === "up"}
      >
        <Icon icon={feedback === "up" ? ThumbsUpFilledIcon : ThumbsUpIcon} />
      </MessageAction>
      <Popover onOpenChange={setAsking} open={asking}>
        <PopoverAnchor asChild>
          <span {...stylex.props(cardStyles.anchor)}>
            <MessageAction
              aria-label={t({ message: "Not useful", context: "rates a card" })}
              onClick={() => {
                void rate("down");
              }}
              pressed={feedback === "down"}
            >
              <Icon
                icon={
                  feedback === "down" ? ThumbsDownFilledIcon : ThumbsDownIcon
                }
              />
            </MessageAction>
          </span>
        </PopoverAnchor>
        <PopoverContent align="end">
          <PopoverHeader>
            <PopoverTitle>{t`Less like this?`}</PopoverTitle>
            <PopoverDescription>
              {t`Grasp can leave cards like this one from ${tool} off Home.`}
            </PopoverDescription>
          </PopoverHeader>
          <PopoverFooter>
            <Button
              onClick={() => {
                setAsking(false);
                tune.open();
              }}
              size="sm"
              variant="ghost"
            >
              {t`Open preferences`}
            </Button>
            <Button
              onClick={() => {
                void leaveOut();
              }}
              size="sm"
            >
              <Icon icon={EyeOffIcon} />
              {t`Leave out similar from ${tool}`}
            </Button>
          </PopoverFooter>
        </PopoverContent>
      </Popover>
      {card.sourceUrl === null ? null : (
        <Button
          aria-label={t`Open in ${tool}`}
          asChild
          size="icon-sm"
          variant="ghost"
        >
          <a href={card.sourceUrl} rel="noopener noreferrer" target="_blank">
            <Icon icon={ArrowUpRightIcon} />
          </a>
        </Button>
      )}
    </span>
  );
};
