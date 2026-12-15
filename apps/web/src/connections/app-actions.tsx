import { canConnect } from "@grasp-os/shared/connect";
import type { ListedConnection } from "@grasp-os/shared/connect";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { ConnectionWorkflows } from "@grasp-os/shared/workflows";
import { useState } from "react";
import type { ReactNode } from "react";

import type { AppActions } from "./app/parts.tsx";
import { ConnectDialog } from "./connect-dialog.tsx";
import { fixOf } from "./fix.ts";
import type { Integration } from "./integrations.ts";
import { reliedOnLapsed } from "./integrations.ts";

// What can be done to an app from its page, as its app parts offer it
// (`AppActions`, app/parts.tsx): connect it, connect another account, or
// enter the company's client again. Signing in again and disconnecting
// live on each account's row on the page. Core and connect check every
// one; this offers only what the person's role can do.
//
// Every app connects in the one connect dialog (connect-dialog.tsx), as
// onboarding does: a native connector (Microsoft, Google), or a connector
// made from a URL whose server signs in, asks an admin who uses it, then
// signs in; one made from a URL that takes a key asks for it; a Composio
// toolkit asks what Grasp may do, with the consent word for word. One that
// stopped working is connected again the same way: a new connection beside
// the stopped one, starting from what the stopped one allowed and nothing
// more, which stays until someone disconnects it (its row on the app's page
// says it can go once one of the same account works, connection-list.tsx).
// Only a toolkit that takes a key replaces its stopped key as the new one
// is added: connect keeps one key connection of a toolkit.

/**
 * A toolkit's connections that stopped working, which an admin connects
 * again beside (a key toolkit's, replaced by the new key); none while one
 * the company relies on still works, or for anyone else. One a workflow
 * uses is relied on, as the app's state says (`primaryOf`, app-of.tsx).
 */
const stoppedOf = (
  integration: Integration,
  identity: Identity,
  uses: readonly ConnectionWorkflows[] | undefined
): ListedConnection[] =>
  integration.source === "composio" &&
  fixOf(integration, identity) === "reconnect" &&
  reliedOnLapsed(integration, uses)
    ? integration.connections.filter(
        ({ status, scope }) => status === "needs_reauth" && scope === "shared"
      )
    : [];

/**
 * Whether this person's Connect opens the connect dialog: for an app they
 * may connect that isn't connected yet, or a toolkit that stopped working.
 */
const connectsNow = (
  integration: Integration,
  identity: Identity,
  stopped: readonly ListedConnection[]
): boolean =>
  canConnect(integration, identity) &&
  (integration.connections.length === 0 ||
    (integration.source === "composio" && stopped.length > 0));

/**
 * What the dialog is open for: connecting (again, beside `from`), or
 * entering the company's client again.
 */
type Open =
  | {
      from?: ListedConnection;
      newClient?: true;
    }
  | undefined;

/**
 * The actions an app's page offers this person, and the dialog they open,
 * to draw beside the part.
 */
export const useAppActions = ({
  integration,
  identity,
  uses,
}: {
  integration: Integration;
  identity: Identity;
  /** Which workflows use each connection, once read: one they use is relied on. */
  uses: readonly ConnectionWorkflows[] | undefined;
}): { actions: AppActions; dialogs: ReactNode } => {
  const [native, setNative] = useState<Open>();
  const connectable = canConnect(integration, identity);
  const none = integration.connections.length === 0;
  const actions: AppActions = {};
  const stopped = stoppedOf(integration, identity, uses);
  if (connectsNow(integration, identity, stopped)) {
    const [from] = stopped;
    actions.onConnect = () => {
      setNative(from === undefined ? {} : { from });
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
  // A second account: a native connector's, or a toolkit's that signs in
  // (an admin's, beside one that works: a stopped one is connected again
  // instead). A key stays the toolkit's one.
  if (
    connectable &&
    !none &&
    (integration.source !== "composio" ||
      (integration.auth === "managed" && stopped.length === 0))
  ) {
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
      // Only a stopped key goes as the new one comes: connect keeps one.
      replacing={integration.auth === "key" ? stopped : []}
      {...(native?.from === undefined ? {} : { startFrom: native.from })}
    />
  );
  return { actions, dialogs };
};
