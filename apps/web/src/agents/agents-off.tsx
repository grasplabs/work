import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Icon, InfoIcon, XIcon } from "@grasp-os/ui/lib/icons";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { closeBanner, useBannerClosed } from "../frame/closed-banners.ts";
import { AgentLine } from "./agent-line.tsx";

const styles = stylex.create({
  note: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0,1fr) auto",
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

export const AgentsOff = ({ readOnly = false }: { readOnly?: boolean }) => {
  const { t } = useLingui();
  const closed = useBannerClosed("agents-off");
  if (closed) {
    return null;
  }
  return (
    <aside {...stylex.props(styles.note)}>
      <Icon icon={InfoIcon} />
      <AgentLine muted>
        {readOnly
          ? t`Agents don't answer in chats or Teams yet.`
          : t`You can set up and edit agents, but they don’t answer in chats or Teams yet.`}
      </AgentLine>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t`Dismiss`}
        onClick={() => {
          closeBanner("agents-off");
        }}
      >
        <Icon icon={XIcon} />
      </Button>
    </aside>
  );
};

/**
 * The note inside the first agent's Access dialog:
 * what is set there is what Grasp's assistant may do everywhere.
 */
export const AssistantSettingsNote = () => {
  const { t } = useLingui();
  return (
    <Alert variant="info">
      <AlertDescription>
        {t`What you set here is what Grasp's assistant may do in every chat and in Teams.`}
      </AlertDescription>
    </Alert>
  );
};
