import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { useLingui } from "@lingui/react/macro";

/**
 * Why something in the chat failed, in core's words, where it failed:
 * Damsko's quiet Alert, said once as it appears; nothing when it didn't.
 * `onDismiss`: the person may dismiss it, where nothing else is left to
 * do, with an action of its own (the Alert's own close can't wait), out of
 * use while the chat's answers pause (`pausedBy`, the line that says so).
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
    <Alert appearance="subtle" variant="destructive">
      <AlertDescription>{children}</AlertDescription>
      {onDismiss === undefined ? null : (
        <AlertAction>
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
        </AlertAction>
      )}
    </Alert>
  );
};
