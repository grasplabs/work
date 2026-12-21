import { canConnect } from "@grasp-os/shared/connect";
import type { ListedConnection } from "@grasp-os/shared/connect";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { toast } from "@grasp-os/ui/components/toast";
import { useState } from "react";
import type { ReactNode } from "react";

import type { AppActions } from "./app/parts.tsx";
import { ConnectDialog, signInAgainTarget } from "./connect-dialog.tsx";
import type { Integration } from "./integrations.ts";
import { mayRemove, RemoveConnectorDialog } from "./remove-connector.tsx";
import { maySuggest, SuggestConnectorDialog } from "./suggest-connector.tsx";
import type { Suggestable } from "./suggest-connector.tsx";
import { useChange } from "./use-change.ts";

// What can be done to an app from its page, as its app parts offer it
// (`AppActions`, app/parts.tsx): connect it, sign in again, connect
// another account, enter the company's client again, and for one an
// admin added by its address, suggest it to Grasp's catalog or stop
// (suggest-connector.tsx), or remove it (remove-connector.tsx). Each account's row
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
export const useAppActions = ({
  integration,
  identity,
}: {
  integration: Integration;
  identity: Identity;
}): { actions: AppActions; dialogs: ReactNode } => {
  const [native, setNative] = useState<Open>();
  const [removing, setRemoving] = useState(false);
  // The connector as Suggest opened its question, kept once it closes, so
  // the question still says why core refused after the page behind no
  // longer offers it, and its content stays drawn as it goes.
  const [suggesting, setSuggesting] = useState<{
    integration: Suggestable;
    open: boolean;
  }>();
  const { busy, change } = useChange();
  const removable = mayRemove(integration, identity);
  const connectable = canConnect(integration, identity);
  const none = integration.connections.length === 0;
  const again = signInAgainTarget(integration, identity);
  const actions: AppActions = {};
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
  // Suggesting asks first; stopping sends nothing, so it is done at once,
  // the menu showing it working until it is done.
  if (maySuggest(integration, identity)) {
    if (integration.suggestion.suggestedAt === null) {
      actions.onSuggest = () => {
        setSuggesting({ integration, open: true });
      };
    } else {
      actions.onStopSuggesting = async () => {
        if (busy) {
          return;
        }
        await change(
          async (session) => {
            await session.connections.setSuggested(integration.id, false);
          },
          (reason) => {
            toast.error(reason);
          }
        );
      };
    }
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
        integration={integration}
        onOpenChange={(open) => {
          if (!open) {
            setNative(undefined);
          }
        }}
        newClient={native?.newClient === true}
        open={native !== undefined}
      />
      {suggesting === undefined ? null : (
        <SuggestConnectorDialog
          integration={suggesting.integration}
          onOpenChange={(open) => {
            setSuggesting({ ...suggesting, open });
          }}
          open={suggesting.open}
        />
      )}
      {removable ? (
        <RemoveConnectorDialog
          integration={integration}
          onOpenChange={setRemoving}
          open={removing}
        />
      ) : null}
    </>
  );
  return { actions, dialogs };
};
