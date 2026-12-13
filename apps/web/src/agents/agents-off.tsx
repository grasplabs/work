import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { useLingui } from "@lingui/react/macro";

// What the agents pages say first: agents don't answer anywhere yet. Every
// chat and every Teams conversation runs as Grasp's own assistant (core's
// agent-scope.ts, `chatAgentId`), and no agent's record, file, documents or
// model reach it, so these pages keep agents as settings until agents work
// again. The one exception is the first agent's Access part, which holds
// Grasp's own settings (Settings › Stephen): what it says there instead is
// `AssistantSettingsNote`.

/** The note across the top of the agents pages that agents don't answer yet. */
export const AgentsOff = ({ readOnly = false }: { readOnly?: boolean }) => {
  const { t } = useLingui();
  return (
    <Alert appearance="banner" variant="info">
      <AlertTitle>{t`Agents don't answer yet`}</AlertTitle>
      <AlertDescription>
        {readOnly
          ? t`They don't answer in chats or Teams for now.`
          : t`They don't answer in chats or Teams for now. You can still set them up and change them here.`}
      </AlertDescription>
    </Alert>
  );
};

/**
 * The note over the first agent's Access part, in place of `AgentsOff`:
 * what is set there is what Grasp's assistant may do everywhere.
 */
export const AssistantSettingsNote = () => {
  const { t } = useLingui();
  return (
    <Alert appearance="banner" variant="info">
      <AlertDescription>
        {t`What you set here is what Grasp's assistant may do in every chat and in Teams.`}
      </AlertDescription>
    </Alert>
  );
};
