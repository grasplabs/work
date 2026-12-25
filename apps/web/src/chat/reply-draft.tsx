import type { Card, Public } from "@grasp-os/shared/teammates";
import type { Look } from "@grasp-os/souls/design";
import { Badge } from "@grasp-os/ui/components/badge";
import { nothing } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { useEffectEvent, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";

import { LoadingLines } from "../frame/page-states.tsx";
import { layout, surface } from "../home/home-mail-styles.ts";
import { DraftBody } from "../teammates/draft-body.tsx";
import { useStands } from "../teammates/draft-words.ts";
import { ofTeammate, useKept } from "../teammates/kept.ts";
import { useDraft } from "../teammates/use-draft.ts";
import { Head } from "../teammates/work.tsx";

/**
 * The draft, and the box it stands in. As it goes under the answer that changes it, it says at
 * once what it said last: it stood there empty until it was read. And the box stays as tall as it
 * was until what it says next stands there: short for a moment, it lets the browser scroll the
 * talk up, on Send, on Undo and where the mail couldn't be sent.
 */
const useRead = (teammateId: Card["teammateId"], draftId: Card["draftId"]) => {
  const read = useDraft({ teammateId, draftId });
  const [card, keep] = useKept<Card>(ofTeammate(teammateId, `read ${draftId}`));
  const block = useRef<HTMLElement>(null);
  const show = useEffectEvent((next: Card | undefined) => {
    block.current?.style.setProperty(
      "min-height",
      `${block.current.offsetHeight}px`
    );
    keep(next, true);
  });
  useLayoutEffect(() => {
    block.current?.style.removeProperty("min-height");
  });
  useLayoutEffect(() => {
    // Once it isn't theirs any more, this tab keeps none of its words either.
    if (read.card !== undefined || read.gone) {
      show(read.gone ? undefined : read.card);
    }
  }, [read.card, read.gone]);
  return { read: { ...read, card }, block };
};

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
  const { read, block } = useRead(teammateId, draftId);
  const { card, failed, gone } = read;
  const whom = card?.to ?? to ?? subject;
  const { words, variant } = stands(
    card ?? { state: "writing", failure: null }
  );
  const wordless =
    card === undefined || (card.state === "writing" && card.body === null);
  // Held up, or out of reach: the box says why. Written again: it has what it said.
  const held = (card === undefined ? failed : card.failureCode) ?? null;
  if (wordless && held === null && !gone) {
    if (writes !== undefined) {
      return writes(card?.reading);
    }
    // The talk says already that its Soul is at what was just asked.
    if (asked) {
      return null;
    }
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
            // That it is to check, the chat says already, and that it wasn't sent, a line under this: on a phone it only takes the subject's room.
            card.state === "review" &&
            card.delivery === undefined &&
            card.failure !== null ? (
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
        read={read}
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
