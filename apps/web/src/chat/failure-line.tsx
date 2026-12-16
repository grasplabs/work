import { Button } from "@grasp-os/ui/components/button";
import { CircleAlertIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";

import { ChatNote } from "./note.tsx";

/**
 * Why something in the chat failed, in core's words, where it failed: the
 * chat's one note (note.tsx), said once as it appears; nothing when it
 * didn't. `onDismiss`: the person may dismiss it, where nothing else is
 * left to do, out of use while the chat's answers pause (`pausedBy`, the
 * line that says so).
 */
export const FailureLine = ({
  children,
  onDismiss,
  pausedBy,
}: {
  children?: string;
  onDismiss?: () => void;
  pausedBy?: string | undefined;
}) => {
  const { t } = useLingui();
  const paused = pausedBy !== undefined;
  return children === undefined ? null : (
    <ChatNote
      action={
        onDismiss === undefined ? undefined : (
          <Button
            aria-describedby={pausedBy}
            disabled={paused}
            focusableWhenDisabled={paused}
            onClick={() => {
              if (!paused) {
                onDismiss();
              }
            }}
            size="xs"
            variant="ghost"
          >
            {t({ message: "Dismiss", context: "close a notice" })}
          </Button>
        )
      }
      icon={CircleAlertIcon}
      problem
    >
      {children}
    </ChatNote>
  );
};
