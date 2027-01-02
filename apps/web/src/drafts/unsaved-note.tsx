import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { PopoverClose } from "@grasp-os/ui/components/popover";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";

// What a builder typed that the draft doesn't hold yet. Publish
// (publish-popover.tsx) and a workflow's Test (workflows/test-draft.tsx)
// both take the draft as core has it, so neither goes while there is any:
// they would take what was there before, and nobody would know.

/** What isn't in the draft yet, as its page tells it. */
export interface Unsaved {
  /**
   * `saving`, on its way or to be saved by itself once it can; `typing`,
   * in a field nobody left yet; `stuck`, for its builder to save or throw
   * away.
   */
  state: "saving" | "typing" | "stuck";
  /** Shows where it was typed. */
  onShow: () => void;
}

/** That something typed isn't in the draft, and the way to it, closing what it stands in; nothing while it is on its way. */
export const UnsavedNote = ({
  unsaved,
  Close = PopoverClose,
}: {
  unsaved: Unsaved | undefined;
  /** Closes what it stands in as its button is pressed: DialogClose in a dialog. @default PopoverClose */
  Close?: (props: { asChild: true; children: ReactNode }) => ReactNode;
}) => {
  const { t } = useLingui();
  return unsaved === undefined || unsaved.state === "saving" ? null : (
    <Alert variant="warning">
      <AlertTitle>{t`Not saved yet`}</AlertTitle>
      <AlertDescription>
        {t`Your last change isn't in the draft. Save or discard it first.`}
      </AlertDescription>
      <AlertAction>
        <Close asChild>
          <Button
            onClick={() => {
              unsaved.onShow();
            }}
            size="xs"
            variant="outline"
          >
            {t`Show me`}
          </Button>
        </Close>
      </AlertAction>
    </Alert>
  );
};
