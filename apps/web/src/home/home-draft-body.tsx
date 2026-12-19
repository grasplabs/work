import type { Card } from "@grasp-os/shared/teammates";
import type { TeammateDraftItem } from "@grasp-os/shared/waiting";
import * as stylex from "@stylexjs/stylex";

import { LoadingLines } from "../frame/page-states.tsx";
import { DraftBody } from "../teammates/draft-body.tsx";
import { useDraft } from "../teammates/use-draft.ts";
import { cardStyles } from "./home-card-styles.ts";
import { layout } from "./home-mail-styles.ts";

/** A teammate's draft on Home: what its own page shows of it, in the card. */
export const HomeDraftBody = ({
  draft,
  you,
  onSettled,
}: {
  draft: TeammateDraftItem["draft"];
  you: string;
  onSettled: (card: Card) => void;
}) => {
  const read = useDraft(draft);
  return (
    <DraftBody
      draftId={draft.draftId}
      onSettled={onSettled}
      read={read}
      waiting={
        <div {...stylex.props(cardStyles.parts, layout.edge)}>
          <LoadingLines lines={4} />
        </div>
      }
      writer={{ name: draft.name, look: draft }}
      you={you}
    />
  );
};
