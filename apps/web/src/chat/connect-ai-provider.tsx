import { Button } from "@grasp-os/ui/components/button";
import { KeyIcon } from "@grasp-os/ui/lib/icons";
import { Trans } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";

import { useAdmin } from "../hooks/use-admin.ts";
import { ChatNote } from "./note.tsx";

// What an answer shows while the organization has no AI provider to call:
// every model call fails as `model.no_provider` until one of its admins
// connects a provider and chooses a model (Settings › AI providers).
// Never an error: a state with the way out. An admin gets the link;
// anyone else is told who can.

/** The way to the organization's AI providers and their keys, for its admins. */
export const ToAiProviders = () => (
  <Button asChild size="sm" variant="outline">
    <Link to="/settings/ai-providers">
      <Trans>Go to AI providers</Trans>
    </Link>
  </Button>
);

/** Connect an AI provider, under an answer that could not be given without one; `retry` asks again once one is. */
export const ConnectAiProvider = ({
  retry,
}: {
  retry?: (() => void) | undefined;
}) => {
  const canConnect = useAdmin();
  return (
    <ChatNote
      action={
        <>
          {retry === undefined ? null : (
            <Button onClick={retry} size="sm" variant="outline">
              <Trans>Try again</Trans>
            </Button>
          )}
          {canConnect ? <ToAiProviders /> : null}
        </>
      }
      icon={KeyIcon}
    >
      {canConnect ? (
        <Trans>Connect an AI provider</Trans>
      ) : (
        <Trans>Ask your IT team to connect an AI provider.</Trans>
      )}
    </ChatNote>
  );
};
