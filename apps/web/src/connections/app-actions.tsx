import { canConnect } from "@grasp-os/shared/connect";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { useState } from "react";
import type { ReactNode } from "react";

import type { AppActions } from "./app/parts.tsx";
import { ConnectDialog } from "./connect-dialog.tsx";
import type { Integration } from "./integrations.ts";

// What can be done to an app from its page, as its app parts offer it
// (`AppActions`, app/parts.tsx): connect it, connect another account, or
// enter the company's client again. Signing in again and disconnecting
// live on each account's row on the page. Core and connect check every
// one; this offers only what the person's role can do.
//
// Every app connects in the one connect dialog (connect-dialog.tsx), as
// onboarding does: a native connector (Microsoft, Google), or a connector
// made from a URL whose server signs in, asks an admin who uses it, then
// signs in; one made from a URL that takes a key asks for it.

/**
 * What the dialog is open for: connecting, or entering the company's
 * client again.
 */
type Open = { newClient?: true } | undefined;

/**
 * The actions an app's page offers this person, and the dialog they open,
 * to draw beside the part.
 */
export const useAppActions = ({
  integration,
  identity,
}: {
  integration: Integration;
  identity: Identity;
}): { actions: AppActions; dialogs: ReactNode } => {
  const [native, setNative] = useState<Open>();
  const connectable = canConnect(integration, identity);
  const none = integration.connections.length === 0;
  const actions: AppActions = {};
  // Connect opens the connect dialog for an app this person may connect
  // that isn't connected yet.
  if (connectable && none) {
    actions.onConnect = () => {
      setNative({});
    };
  }
  // The client the company registered at a built-in's vendor, entered
  // by an admin: again, when the vendor turned it down or it was rotated
  // there, or once a release moved its server while connections remain.
  // Not for an app the organization hid: core starts no sign-in to one.
  if (
    integration.offered &&
    integration.companyClient !== undefined &&
    isAdmin(identity.role)
  ) {
    actions.onNewClient = () => {
      setNative({ newClient: true });
    };
  }
  // A second account.
  if (connectable && !none) {
    actions.onConnectAnother = () => {
      setNative({});
    };
  }
  const dialogs = (
    <ConnectDialog
      identity={identity}
      integration={integration}
      onOpenChange={(open) => {
        if (!open) {
          setNative(undefined);
        }
      }}
      newClient={native?.newClient === true}
      open={native !== undefined}
    />
  );
  return { actions, dialogs };
};
