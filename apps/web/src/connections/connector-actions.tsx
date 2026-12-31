import type { ListedConnection } from "@grasp-os/shared/connections";
import { canConnect } from "@grasp-os/shared/connector-catalog";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { useState } from "react";
import type { ReactNode } from "react";

import { ConnectDialog, signInAgainTarget } from "./connect-dialog.tsx";
import type { ConnectorActions } from "./connector-page/parts.tsx";
import type { Connector } from "./connectors.ts";
import { mayRemove, RemoveConnectorDialog } from "./remove-connector.tsx";

// What can be done to an app from its page, as its app parts offer it
// (`ConnectorActions`, connections/connector-page/parts.tsx): connect it, sign in
// again, connect another account, enter the company's client again, or remove
// one an admin added by its address (remove-connector.tsx). Each account's row
// in the settings offers signing in again to it too, and disconnecting.
// Core and connect check every one; this offers only what the person's
// role can do.
//
// Every app connects in the one connect dialog (connect-dialog.tsx), as
// onboarding does: a native connector (Microsoft, Google), or a connector
// made from a URL whose server signs in, asks an admin who uses it, then
// signs in; one made from a URL that takes a key asks for it.

/**
 * What the dialog is open for: connecting, signing in again to an account,
 * or entering the company's client again.
 */
type Open = { again?: ListedConnection; newClient?: true } | undefined;

/**
 * The actions an app's page offers this person, and the dialogs they open,
 * to draw beside the part.
 */
export const useConnectorActions = ({
  connector,
  identity,
}: {
  connector: Connector;
  identity: Identity;
}): { actions: ConnectorActions; dialogs: ReactNode } => {
  const [native, setNative] = useState<Open>();
  const [removing, setRemoving] = useState(false);
  const removable = mayRemove(connector, identity);
  const connectable = canConnect(connector, identity);
  const none = connector.connections.length === 0;
  const again = signInAgainTarget(connector, identity);
  const actions: ConnectorActions = {};
  // Connect opens the connect dialog for an app this person may connect
  // that isn't connected yet.
  if (connectable && none) {
    actions.onConnect = () => {
      setNative({});
    };
  }
  // The first account whose access ran out that this person may sign in to.
  if (again !== undefined) {
    actions.onSignIn = () => {
      setNative({ again });
    };
  }
  // The client the company registered at a built-in's vendor, entered
  // by an admin: again, when the vendor turned it down or it was rotated
  // there, or once a release moved its server while connections remain.
  // Not for an app the organization hid: core starts no sign-in to one.
  if (
    connector.offered &&
    connector.companyClient !== undefined &&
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
  if (removable) {
    actions.onRemove = () => {
      setRemoving(true);
    };
  }
  const dialogs = (
    <>
      <ConnectDialog
        {...(native?.again === undefined ? {} : { again: native.again })}
        identity={identity}
        connector={connector}
        onOpenChange={(open) => {
          if (!open) {
            setNative(undefined);
          }
        }}
        newClient={native?.newClient === true}
        open={native !== undefined}
      />
      {removable ? (
        <RemoveConnectorDialog
          connector={connector}
          onOpenChange={setRemoving}
          open={removing}
        />
      ) : null}
    </>
  );
  return { actions, dialogs };
};
