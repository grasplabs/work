import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";

/**
 * Why something in the chat failed, in core's words, where it failed:
 * Damsko's quiet Alert, said once as it appears; nothing when it didn't.
 * `onClose`: the person may dismiss it, where nothing else is left to do.
 */
export const FailureLine = ({
  children,
  onClose,
}: {
  children?: string;
  onClose?: () => void;
}) =>
  children === undefined ? null : (
    <Alert appearance="subtle" onClose={onClose} variant="destructive">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
