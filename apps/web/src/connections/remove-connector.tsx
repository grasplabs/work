import { urlConnectorIdSchema } from "@grasp-os/shared/connectors";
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
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";

import { loadFromCore } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import type { Integration } from "./integrations.ts";
import { useChange } from "./use-change.ts";

// Removing a connector an admin added by its server's address, from its
// page's Manage menu, once confirmed: the connector goes, with every
// account connected through it, other people's own ones too, which the
// page doesn't list, so the question asks core how many. Connect checks
// the role and the kind again; the page offers it only where both fit.

/** Whether `identity` may remove `integration`: an admin, one made from a URL. */
export const mayRemove = (
  integration: Pick<Integration, "source" | "id">,
  identity: Pick<Identity, "role">
): boolean =>
  isAdmin(identity.role) &&
  integration.source === "connector" &&
  urlConnectorIdSchema.safeParse(integration.id).success;

/** How many accounts are connected through `connector`, read as the question opens; none until then, or if it can't be. */
const useAccountCount = (connector: string): number | undefined => {
  const core = useCore();
  const [count, setCount] = useState<number>();
  useEffect(() => {
    const left = new AbortController();
    void (async () => {
      const read = await loadFromCore(
        core,
        async (session) =>
          await session.connections.connectorAccounts(connector),
        left.signal
      );
      if (!left.signal.aborted && read.state === "ready") {
        setCount(read.data);
      }
    })();
    return () => {
      left.abort();
    };
  }, [core, connector]);
  return count;
};

/** The question: drawn anew each time it opens, so its count and what it says of a failure are this time's. */
const RemoveQuestion = ({ integration }: { integration: Integration }) => {
  const { failure, change } = useChange({ leave: true });
  const count = useAccountCount(integration.id);
  const { t } = useLingui();
  const { name } = integration;
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{t`Remove the ${name} connector?`}</AlertDialogTitle>
        <AlertDialogDescription>
          {count === undefined
            ? t`The connector is removed for everyone at your company, and every account connected to it is disconnected.`
            : t`${plural(count, {
                0: "The connector is removed for everyone at your company. No account is connected to it.",
                one: "The connector is removed for everyone at your company, and the # account connected to it is disconnected.",
                other:
                  "The connector is removed for everyone at your company, and the # accounts connected to it are disconnected.",
              })}`}{" "}
          {t`Every App, agent and workflow loses it, and actions waiting on it are dropped. To use it again, add it by its address again.`}
          {integration.connections.some(({ keepsReads }) => keepsReads === true)
            ? ` ${t`Everything the Brain kept from it is erased for good.`}`
            : null}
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
          errorText={t`Couldn't remove`}
          onClick={async () => {
            // Once it is gone, so is this page: the list shows next.
            const gone = await change(async (session) => {
              await session.connections.removeConnector(integration.id);
            });
            if (!gone) {
              throw new Error("Not removed");
            }
          }}
          variant="destructive"
        >
          {t`Remove connector`}
        </Button>
      </AlertDialogFooter>
    </>
  );
};

/** The question Remove connector asks, opened by the page's Manage menu. */
export const RemoveConnectorDialog = ({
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
      <RemoveQuestion integration={integration} />
    </AlertDialogContent>
  </AlertDialog>
);
