import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";

// What the agents pages say first: agents don't answer anywhere yet. Every
// chat and every Teams conversation runs as Grasp's own assistant (core's
// agent-scope.ts, `chatAgentId`), whatever is set here, so these pages
// keep agents as settings until agents work again.

/** The note across the top of the agents pages that agents don't answer yet. */
export const AgentsOff = ({ style }: { style?: LayoutStyle }) => {
  const { t } = useLingui();
  return (
    <Alert
      appearance="banner"
      variant="info"
      {...(style === undefined ? {} : { style })}
    >
      <AlertTitle>{t`Agents don't answer yet`}</AlertTitle>
      <AlertDescription>
        {t`They don't answer in chats or Teams for now. You can still set them up and change them here.`}
      </AlertDescription>
    </Alert>
  );
};
