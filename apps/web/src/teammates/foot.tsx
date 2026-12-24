import type { Profile as OpenTeammate } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { useMessageScroller } from "@grasp-os/ui/components/message-scroller";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { RefObject } from "react";

import { usePagePanelShown } from "../frame/page-panel.tsx";
import { Composer } from "./composer.tsx";
import type { Thread } from "./draft-words.ts";
import { look } from "./look-styles.ts";
import { page as pageStyles } from "./page-styles.ts";
import { Running } from "./running.tsx";

// The foot of a teammate's page: the box to give it work, or why it can't
// be given any now.

const styles = stylex.create({
  bar: {
    justifyContent: "space-between",
    flexWrap: "wrap",
    paddingBlock: space["2"],
    paddingInline: space["4"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    backgroundColor: colors.muted,
  },
  foot: { paddingInline: space["4"], paddingBlockEnd: space["4"] },
});

/** Why it can't be given work now, and for whoever may the way out of that. */
const AtRest = ({ teammate }: { teammate: OpenTeammate }) => {
  const { show } = usePagePanelShown();
  const { name, state, ownerId, rights } = teammate;
  const manages = rights.includes("update");
  if (ownerId === null) {
    return (
      <>
        <span>
          <Trans>{name} has no owner. Nothing runs.</Trans>
        </span>
        {manages ? (
          <Button
            onClick={() => {
              show(true);
            }}
            size="sm"
            variant="outline"
          >
            <Trans>Choose an owner</Trans>
          </Button>
        ) : null}
      </>
    );
  }
  return (
    <>
      <span>
        {state === "paused" ? (
          <Trans>{name} is paused. Nothing runs.</Trans>
        ) : (
          <Trans>{name} can’t take work now.</Trans>
        )}
      </span>
      {state === "paused" && manages ? <Running teammate={teammate} /> : null}
    </>
  );
};

export const Foot = ({
  teammate,
  threads,
  onOpen,
  onSent,
  box,
}: {
  teammate: OpenTeammate;
  threads: readonly Thread[];
  onOpen: (draftId: string) => void;
  onSent?: () => void;
  /** Where its words are written. */
  box: RefObject<HTMLDivElement | null>;
}) => {
  const { scrollToEnd } = useMessageScroller();
  const { show } = usePagePanelShown();
  return (
    <div {...stylex.props(pageStyles.column, styles.foot)}>
      {teammate.rights.includes("assign") ? (
        <Composer
          box={box}
          onCalendars={() => {
            show(true);
          }}
          onOpen={onOpen}
          onSent={() => {
            onSent?.();
            scrollToEnd();
          }}
          teammate={teammate}
          threads={threads}
        />
      ) : (
        <div {...stylex.props(look.row, look.small, look.muted, styles.bar)}>
          <AtRest teammate={teammate} />
        </div>
      )}
    </div>
  );
};
