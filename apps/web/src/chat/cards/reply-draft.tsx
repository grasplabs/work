import type { Card, Public } from "@grasp-os/shared/teammates";
import type { Look } from "@grasp-os/souls/design";
import { Badge } from "@grasp-os/ui/components/badge";
import { nothing } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";

import { LoadingLines } from "../../frame/page-states.tsx";
import { layout, surface } from "../../home/home-mail-styles.ts";
import { DraftBody } from "../../teammates/draft-body.tsx";
import { useStands } from "../../teammates/draft-words.ts";
import { isLocked } from "../../teammates/message.ts";
import { useDraft } from "../../teammates/use-draft.ts";
import { Head } from "../../teammates/work.tsx";

/** A Soul's draft in its chat, as on its desk: read, changed, sent, copied or put away right there. */
export const ReplyDraft = ({
  soul,
  draftId,
  subject,
  to,
  asked,
  writes,
}: {
  soul: Pick<Public, "name" | "teammateId"> &
    Partial<Pick<Public, "state">> &
    Look;
  draftId: Card["draftId"];
  subject: string;
  to: string | null;
  asked: boolean;
  /** What stands for it until it is written, in place of its own box: given what it is written from. */
  writes: ((reading?: readonly string[]) => ReactNode) | undefined;
}): ReactNode => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const { identity } = useRouteContext({ from: "/_shell" });
  const stands = useStands();
  const { teammateId, name, state } = soul;
  const read = useDraft({ teammateId, draftId });
  const { card, failed, gone } = read;
  const block = useRef<HTMLElement>(null);
  // As tall as it was until what it says now stands there: short for a moment, it lets the browser
  // scroll the talk up, on Send and on Undo.
  const put = (next: Card) => {
    block.current?.style.setProperty(
      "min-height",
      `${block.current.offsetHeight}px`
    );
    read.put(next);
  };
  useLayoutEffect(() => {
    block.current?.style.removeProperty("min-height");
  });
  const whom = card?.to ?? to ?? subject;
  const { words, variant } = stands(
    card ?? { state: "writing", failure: null }
  );
  const wordless =
    card === undefined || (card.state === "writing" && card.body === null);
  // Held up, or out of reach: the box says why. Written again: it has what it said.
  const held = (card === undefined ? failed : card.failureCode) ?? null;
  if (writes !== undefined && wordless && held === null && !gone) {
    return writes(card?.reading);
  }
  return (
    <article
      aria-label={t`Reply to ${whom}`}
      ref={block}
      {...stylex.props(surface.block, surface.raised)}
    >
      {/* While it is written, the line that says so has the Soul's head already. */}
      {gone || wordless ? null : (
        <Head
          contact={card.to}
          end={
            // That it is to check, the chat says already: on a phone it only takes the subject's room.
            card.state === "review" &&
            !isLocked(card) &&
            (card.failure !== null || card.delivery !== undefined) ? (
              <Badge dot variant={variant}>
                {words}
              </Badge>
            ) : null
          }
          outside={card.outside}
          soul={soul}
          subject={card.subject}
        />
      )}
      <DraftBody
        asked={asked}
        draftId={draftId}
        onAnew={() => {
          void navigate({
            to: "/teammates",
            search: { item: teammateId, draft: draftId },
          });
        }}
        onSettled={nothing}
        read={{ ...read, put }}
        teammateId={teammateId}
        waiting={
          <div {...stylex.props(layout.edge)}>
            <LoadingLines lines={4} />
          </div>
        }
        writer={{ name, look: soul, paused: state === "paused" }}
        you={identity.userId}
      />
    </article>
  );
};
