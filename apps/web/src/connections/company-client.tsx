import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import { useLingui } from "@lingui/react/macro";

import type { Integration } from "./integrations.ts";
import { useChange } from "./use-change.ts";

// Going back from the client the company registered at a built-in's vendor
// to Grasp's own app there, from its page's Manage menu, once confirmed:
// the company's client is deleted, and everyone connected through it signs
// in again. Connect checks the role and that the connector can again; the
// page offers it only where both fit.

/** Whether `identity` may have `integration` sign in with Grasp's app: an admin, where it can. */
export const mayUseGraspApp = (
  integration: Pick<Integration, "graspAppReady">,
  identity: Pick<Identity, "role">
): boolean => isAdmin(identity.role) && integration.graspAppReady === true;

/** The question: drawn anew each time it opens, so what it says of a failure is this time's. */
const GraspAppQuestion = ({
  integration: { id, name },
  onDone,
}: {
  integration: Integration;
  /** Closes the question once it is switched. */
  onDone: () => void;
}) => {
  const { failure, change } = useChange();
  const { t } = useLingui();
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{t`Switch ${name} to Grasp's app?`}</AlertDialogTitle>
        <AlertDialogDescription>
          {t`Everyone connected to ${name} has to sign in again, and Apps, agents and workflows can't use it until they do. Actions waiting on it are dropped, and what its tools may do is reset.`}{" "}
          {t`The client ID and secret your company entered are deleted from Grasp. Access given through your company's app stays valid at ${name} until that app or its secret is turned off there.`}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {failure === undefined ? null : (
        <Alert variant="destructive">
          <AlertTitle>{failure}</AlertTitle>
        </Alert>
      )}
      <AlertDialogFooter>
        <AlertDialogCancel>{t`Close`}</AlertDialogCancel>
        {/* Work that runs before it closes: the question stays open, with core's reason, when it fails. */}
        <Button
          errorText={t`Couldn't switch`}
          onClick={async () => {
            const switched = await change(async (session) => {
              await session.connections.dropCompanyClient(id);
            });
            if (!switched) {
              throw new Error("Not switched");
            }
            onDone();
          }}
          variant="destructive"
        >
          {t`Switch to Grasp's app`}
        </Button>
      </AlertDialogFooter>
    </>
  );
};

/** The question Switch to Grasp's app asks, opened by the page's Manage menu. */
export const GraspAppDialog = ({
  integration,
  open,
  onOpenChange,
}: {
  integration: Integration;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => (
  <AlertDialog onOpenChange={onOpenChange} open={open}>
    <AlertDialogContent>
      <GraspAppQuestion
        integration={integration}
        onDone={() => {
          onOpenChange(false);
        }}
      />
    </AlertDialogContent>
  </AlertDialog>
);
