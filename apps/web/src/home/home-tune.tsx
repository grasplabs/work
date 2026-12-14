import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { Icon, PencilIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { useChatToggles } from "../chat/global-chat.tsx";
import { homeStyles } from "./home-styles.ts";

// Tuning Home: the quiet button at the card's end, beside the chat's,
// that opens its preferences (home-preferences-dialog.tsx), and, over
// the cards, that they were just saved, with the way back to them.

const styles = stylex.create({
  // What was saved, and its button, wrapping where narrow.
  status: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["1"],
    rowGap: space["2"],
  },
  grow: { flexGrow: 1, minWidth: 0 },
});

/**
 * Home's button for its preferences: at the page bar's height, just before
 * the chat's button where the card has one (frame/app-frame.tsx), else in
 * its place.
 */
export const TuneButton = ({ onOpen }: { onOpen: () => void }) => {
  const { t } = useLingui();
  const toggles = useChatToggles();
  const label = t({
    message: "Tune Home",
    context: "opens Home's preferences",
  });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          aria-haspopup="dialog"
          aria-label={label}
          onClick={onOpen}
          size="icon-xs"
          style={[homeStyles.tune, toggles && homeStyles.tuneBesideChat]}
          variant="ghost"
        >
          <Icon icon={PencilIcon} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
};

/** Over the cards, that Home's preferences were just saved, and Open preferences. */
export const TuneSaved = ({ onOpen }: { onOpen: () => void }) => {
  const { t } = useLingui();
  return (
    <output {...stylex.props(styles.status)}>
      <span {...stylex.props(styles.grow)}>
        <Text as="span" color="muted" size="sm">
          {t`Your Home preferences are saved.`}
        </Text>
      </span>
      <Button onClick={onOpen} size="sm" variant="ghost">
        {t`Open preferences`}
      </Button>
    </output>
  );
};
