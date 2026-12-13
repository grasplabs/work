import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, InfoIcon, XIcon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { closeBanner, useBannerClosed } from "../frame/closed-banners.ts";

const styles = stylex.create({
  note: {
    [iconVars.size]: size.iconSm,
    display: "grid",
    gridTemplateColumns: "auto minmax(0,1fr) auto",
    alignItems: "center",
    gap: space[2],
    minWidth: 0,
    color: colors.mutedForeground,
  },
  inlineNote: {
    [iconVars.size]: size.iconSm,
    display: "grid",
    gridTemplateColumns: "auto minmax(0,1fr)",
    alignItems: "center",
    gap: space[2],
    minWidth: 0,
    color: colors.mutedForeground,
  },
});

// What the agents pages say first: agents don't answer anywhere yet. Every
// chat and every Teams conversation runs as Grasp's own assistant (core's
// agent-scope.ts, `chatAgentId`), and no agent's record, file, documents or
// model reach it, so these pages keep agents as settings until agents work
// again. The one exception is the first agent's Access part, which holds
// Grasp's own settings (Settings › Stephen): what it says there instead is
// `AssistantSettingsNote`.

export const AgentsOff = () => {
  const { t } = useLingui();
  const closed = useBannerClosed("agents-off");
  if (closed) {
    return null;
  }
  return (
    <div role="note" {...stylex.props(styles.note)}>
      <Icon icon={InfoIcon} />
      <Text size="xs" color="muted" truncate>
        {t`Agents don't answer in chats or Teams yet.`}
      </Text>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={t`Dismiss`}
        onClick={() => {
          closeBanner("agents-off");
        }}
      >
        <Icon icon={XIcon} />
      </Button>
    </div>
  );
};

/**
 * The quiet one-line note inside the first agent's Access dialog:
 * what is set there is what Grasp's assistant may do everywhere.
 */
export const AssistantSettingsNote = () => {
  const { t } = useLingui();
  return (
    <div role="note" {...stylex.props(styles.inlineNote)}>
      <Icon icon={InfoIcon} />
      <Text size="xs" color="muted" truncate>
        {t`Applies to Grasp in every chat and Teams.`}
      </Text>
    </div>
  );
};
