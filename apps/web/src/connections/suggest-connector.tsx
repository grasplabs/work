import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { useLingui } from "@lingui/react/macro";
import { useId } from "react";

import type { Integration } from "./integrations.ts";
import { useChange } from "./use-change.ts";

// Suggesting a server the company added by its address to Grasp's catalog,
// from its page's Manage menu, once confirmed (GRA-2641). Opt-in: only then
// do its name and address, exactly as the question shows them, leave the
// deployment, for Grasp's staff to read while the company lets them in.
// Nothing can tell a secret in an address from a path, so the question
// shows the address and asks the admin to look. Stopping sends nothing and
// asks nothing first. Core and connect check the role, the deployment and
// the server again; the page offers it only where the catalog says it may.

/** What the page needs to offer it: the catalog's word that it may be suggested here. */
export type Suggestable = Integration & {
  suggestion: NonNullable<Integration["suggestion"]>;
};

/** Whether `identity` may suggest `integration`: an admin, where the catalog says it may be. */
export const maySuggest = (
  integration: Integration,
  identity: Pick<Identity, "role">
): integration is Suggestable =>
  isAdmin(identity.role) && integration.suggestion !== undefined;

/**
 * The question Suggest to Grasp's catalog asks, opened by the page's Manage
 * menu, for the connector as it was when it opened: a refusal can take
 * the catalog's word that it may be suggested away from the page behind,
 * and the question stays to say why. Damsko's Dialog, as the decision's
 * confirmation builds one: the name and address in its body, which alone
 * scrolls however long the address, Cancel and Suggest always in view, and
 * focus starting on Cancel. While core is asked, nothing closes it, so its
 * answer is read; what it says of a failure goes as it closes.
 */
export const SuggestConnectorDialog = ({
  integration,
  open,
  onOpenChange,
}: {
  integration: Suggestable;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const { busy, failure, change, clear } = useChange();
  const { t } = useLingui();
  const cancelId = useId();
  return (
    <Dialog
      dismissible={!busy}
      onOpenChange={(next) => {
        if (!next) {
          clear();
        }
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent
        initialFocus={`#${CSS.escape(cancelId)}`}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{t`Suggest this app to Grasp?`}</DialogTitle>
          <DialogDescription>
            {t`Grasp sees its name and address exactly as shown here, and may add it to the catalog for every company. Grasp never sees its keys, sign-ins or what people do with it, and sees suggestions only while Grasp support access is on.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <KeyValueList
            items={[
              { id: "name", label: t`Name`, value: integration.name },
              {
                id: "address",
                label: t`Address`,
                value: integration.suggestion.address,
                mono: true,
              },
            ]}
          />
          <Alert live="off" variant="warning">
            <AlertTitle>{t`Don't suggest it if the address contains a key or your account's name.`}</AlertTitle>
          </Alert>
          {failure === undefined ? null : (
            <Alert variant="destructive">
              <AlertTitle>{failure}</AlertTitle>
            </Alert>
          )}
        </DialogBody>
        <DialogFooter>
          <DialogClose disabled={busy} id={cancelId}>{t`Cancel`}</DialogClose>
          {/* Work that runs before it closes: the question stays open, with core's reason, when it fails. */}
          <Button
            errorText={t`Not suggested`}
            onClick={async () => {
              const made = await change(async (session) => {
                await session.connections.setSuggested(integration.id, true);
              });
              if (!made) {
                throw new Error("Not suggested");
              }
              onOpenChange(false);
            }}
          >
            {t({ message: "Suggest", context: "suggest an app to Grasp" })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
