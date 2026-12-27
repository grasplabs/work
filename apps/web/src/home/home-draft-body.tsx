import { withoutGaps } from "@grasp-os/shared/pasted-mail";
import type { Card } from "@grasp-os/shared/teammates";
import type { TeammateDraftItem } from "@grasp-os/shared/waiting";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { RefObject } from "react";

import { LoadingLines } from "../frame/page-states.tsx";
import { Folded } from "../teammates/collapsible-text.tsx";
import { DraftBody } from "../teammates/draft-body.tsx";
import { useWhoAsked } from "../teammates/draft-words.ts";
import { isGoing } from "../teammates/message.ts";
import { useDraft } from "../teammates/use-draft.ts";
import { AskingWorkflow } from "../teammates/work.tsx";
import { cardStyles } from "./home-card-styles.ts";
import { layout } from "./home-mail-styles.ts";
import { paneOf } from "./use-settled-scroll.ts";

const styles = stylex.create({
  asked: { gap: space["1"], paddingBlockEnd: space["3"] },
  words: { gap: space["2"], paddingBlockStart: space["2"] },
});

/** How far outside Home's pane a card counts as seen, so it is there as the person scrolls to it. */
const readAhead = "200px";

/** Whether `ref`'s element came near the view, from then on for good. */
const useSeen = (ref: RefObject<HTMLElement | null>): boolean => {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = ref.current;
    const watcher = new IntersectionObserver(
      (entries) => {
        if (entries.some(({ isIntersecting }) => isIntersecting)) {
          watcher.disconnect();
          setSeen(true);
        }
      },
      {
        // The margin counts only for the box that scrolls.
        root: element === null ? null : (paneOf(element) ?? null),
        rootMargin: readAhead,
      }
    );
    if (element !== null) {
      watcher.observe(element);
    }
    return () => {
      watcher.disconnect();
    };
  }, [ref]);
  return seen;
};

/** A teammate's draft on Home: whose it is to a backup, what was asked, and what its own page shows of it. */
export const HomeDraftBody = ({
  draft,
  you,
  onSettled,
  onGoing,
}: {
  draft: TeammateDraftItem["draft"];
  you: string;
  onSettled: (card: Card) => void;
  /** Its reply is on its way out, as far as `delivery` says; or, without it, isn't. */
  onGoing: (delivery: Card["delivery"]) => void;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  // Home may hold many: each is read once it is near the view, or while it
  // is on its way out, which only its own card says the end of.
  const top = useRef<HTMLDivElement>(null);
  const seen = useSeen(top);
  const read = useDraft(draft, onSettled, seen || isGoing(draft));
  const whoAsked = useWhoAsked();
  const { teammateId, draftId, name, reviewerRole, ownerName, requester } =
    draft;
  const { card, gone } = read;
  const { delivery } = card ?? draft;
  const going = !gone && isGoing({ delivery });
  const tellGoing = useEffectEvent((on: boolean) => {
    onGoing(on ? delivery : undefined);
  });
  useEffect(() => {
    tellGoing(going);
  }, [going]);
  const byWorkflow = card?.workflow !== undefined;
  const asker = requester?.name;
  const theirs =
    asker === undefined ? t`What they asked` : t`What ${asker} asked`;
  const whose = requester?.userId === you ? t`What you asked` : theirs;
  const desk = {
    to: "/teammates",
    search: { item: teammateId, draft: draftId },
  } as const;
  return (
    <>
      <div ref={top} {...stylex.props(layout.stack, layout.edge, styles.asked)}>
        {reviewerRole === "backup" ? (
          <Text as="p" color="muted" size="sm">
            {ownerName === null ? (
              <Trans>You’re the backup for {name}.</Trans>
            ) : (
              <Trans>
                You’re the backup for {name}, {ownerName}’s Soul.
              </Trans>
            )}
          </Text>
        ) : null}
        {card === undefined || gone ? null : (
          <Collapsible fitContent variant="plain">
            <CollapsibleTrigger weight="normal">
              {byWorkflow ? t`What a workflow asked` : whose}
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div {...stylex.props(layout.stack, styles.words)}>
                {byWorkflow ? (
                  <Text as="p" color="muted" size="sm">
                    {whoAsked(card, you)}
                    <AskingWorkflow workflow={card.workflow} />
                  </Text>
                ) : null}
                <Folded text={withoutGaps(card.task)} />
              </div>
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
      <DraftBody
        draftId={draftId}
        onAnew={() => {
          void navigate(desk);
        }}
        onSettled={onSettled}
        read={read}
        teammateId={teammateId}
        waiting={
          <div {...stylex.props(cardStyles.parts, layout.edge)}>
            <LoadingLines lines={4} />
          </div>
        }
        writer={{ name, look: draft }}
        you={you}
      />
      {gone ? null : (
        <div {...stylex.props(layout.foot)}>
          <Button asChild size="sm" variant="ghost">
            <Link {...desk}>
              <Trans>Open {name}</Trans>
            </Link>
          </Button>
        </div>
      )}
    </>
  );
};
