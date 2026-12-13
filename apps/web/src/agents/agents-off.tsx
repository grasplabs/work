import { AlertDescription, AlertTitle } from "@grasp-os/ui/components/alert";
import { useLingui } from "@lingui/react/macro";

import { PageBanner } from "../frame/page-banner.tsx";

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
    <PageBanner cause="agents-off" shows variant="info">
      <AlertTitle>{t`Agents don't answer yet`}</AlertTitle>
      <AlertDescription>
        {t`They don't answer in chats or Teams for now.`}
        {readOnly ? null : (
          <> {t`You can still set them up and change them here.`}</>
        )}
      </AlertDescription>
    </PageBanner>
  );
};

/**
 * The note over the first agent's Access part, in place of `AgentsOff`:
 * what is set there is what Grasp's assistant may do everywhere.
 */
export const AssistantSettingsNote = () => {
  const { t } = useLingui();
  return (
    <PageBanner cause="assistant-settings" shows variant="info">
      <AlertDescription>
        {t`What you set here is what Grasp's assistant may do in every chat and in Teams.`}
      </AlertDescription>
    </PageBanner>
  );
};
