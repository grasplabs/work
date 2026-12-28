import { Button } from "@grasp-os/ui/components/button";
import { CircleAlertIcon } from "@grasp-os/ui/lib/icons";
import { Trans } from "@lingui/react/macro";

import { ChatNote } from "../note.tsx";

/**
 * An answer cut off short of its end: why, where core said it in words a
 * person can act on (`why`), else that it was cut off; with Continue
 * beside it, which picks the turn up where it stopped
 * (`ChatsApi.continueTurn`): under the answer it cut off, or after the
 * thread when it cut off before one.
 */
export const CutOff = ({
  onContinue,
  why,
}: {
  onContinue: () => void;
  why?: string | undefined;
}) => (
  <ChatNote
    action={
      <Button onClick={onContinue} size="sm" variant="outline">
        <Trans context="pick up an answer cut off">Continue</Trans>
      </Button>
    }
    icon={CircleAlertIcon}
    problem
  >
    {why ?? <Trans>The answer was cut off.</Trans>}
  </ChatNote>
);
