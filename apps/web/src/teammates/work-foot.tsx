import type { Profile as OpenTeammate } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent } from "react";
import type { ReactNode } from "react";

import { canBeAsked, useChatWith } from "../chat/chat-soul.ts";
import { usePagePanelShown } from "../frame/page-panel.tsx";
import { look } from "./look-styles.ts";
import { page as pageStyles } from "./page-styles.ts";
import { Running } from "./pause-toggle.tsx";

// The foot of a teammate's work: the way to its chat, where it is given more,
// or why it can't be given any now.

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
  chat: { alignSelf: "center" },
  foot: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    paddingInline: space["4"],
    paddingBlockEnd: space["4"],
  },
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

/** Something new is asked in its own chat, as any message is. */
const InItsChat = ({ teammate }: { teammate: OpenTeammate }) => {
  const { busy, chatWith } = useChatWith();
  const { name } = teammate;
  return (
    <Button
      disabled={busy}
      focusableWhenDisabled
      onClick={() => {
        void chatWith(teammate);
      }}
      style={styles.chat}
      variant="outline"
    >
      <Trans>Chat with {name}</Trans>
    </Button>
  );
};

export const Foot = ({
  teammate,
  children,
}: {
  teammate: OpenTeammate;
  children?: ReactNode;
}) => (
  <div {...stylex.props(pageStyles.column, styles.foot)}>
    {canBeAsked(teammate) ? (
      <InItsChat teammate={teammate} />
    ) : (
      <div {...stylex.props(look.row, look.small, look.muted, styles.bar)}>
        <AtRest teammate={teammate} />
      </div>
    )}
    {children}
  </div>
);

/** Where nothing was asked of it yet there is nothing to see: its chat opens in the place of this page. */
export const NothingYet = ({ teammate }: { teammate: OpenTeammate }) => {
  const { chatWith } = useChatWith();
  const asked = canBeAsked(teammate);
  const go = useEffectEvent(() => {
    void chatWith(teammate, { replace: true });
  });
  useEffect(() => {
    if (asked) {
      go();
    }
  }, [asked]);
  return null;
};
