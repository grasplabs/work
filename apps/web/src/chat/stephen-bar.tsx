import { Button } from "@grasp-os/ui/components/button";
import { ArrowLeftIcon, Icon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { PillHead } from "../souls/pill-head.tsx";
import { ChatBar, chatPill } from "./chat-bar.tsx";

// The bar over a chat with Stephen, as over one with any Soul (soul-bar.tsx):
// the way back to the Souls, and in the middle his head and his name.

const styles = stylex.create({
  // Nothing is behind it, so it is no button.
  pill: { cursor: "default" },
});

/** The way back from a chat to all Souls. */
export const BackToSouls = () => {
  const { t } = useLingui();
  const label = t`Back to Souls`;
  return (
    <Button aria-label={label} asChild size="icon" variant="ghost">
      <Link aria-label={label} to="/teammates">
        <Icon icon={ArrowLeftIcon} />
      </Link>
    </Button>
  );
};

export const StephenBar = ({ menu }: { menu?: ReactNode }) => (
  <ChatBar back={<BackToSouls />} menu={menu}>
    <div {...stylex.props(chatPill, styles.pill)}>
      <PillHead look="stephen" mood="watching" />
      <span>Stephen</span>
    </div>
  </ChatBar>
);
