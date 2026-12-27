import type { ServerSearch } from "@grasp-os/shared/connectors";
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
import { useLingui } from "@lingui/react/macro";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";

import { ConnectorForm, useConnectorForm } from "./connector-form.tsx";
import type { TypedConnector } from "./connector-form.tsx";
import { integrationKey } from "./integrations.ts";

// Adding a connector by its MCP server's URL (GRA-1375), for an admin: they
// enter the server's address, core asks the server how it signs in and what
// it is called, and the form asks for the rest only where that leaves
// something open (`connector-form.tsx`). Connect checks the address, learns
// the server's sign-in and registers there; the connector is then in the
// catalog, offered, and its page opens. A server inside the company's own
// network (GRA-2327) is reached through the company network at its URL's
// host and port: plain HTTP is taken there, it signs in with a key in a
// header, and only admins connect it, shared.

/** Nothing typed yet: signing in at the server is how most do. */
const blank: TypedConnector = {
  name: "",
  url: "",
  companyNetwork: false,
  kind: "oauth",
  header: "",
  clientId: "",
  clientSecret: "",
};

/** The form in the dialog, with its buttons in the footer. */
const AddConnectorForm = ({
  found,
  onAdded,
  onOpenExisting,
}: {
  found: ServerSearch["found"];
  onAdded: (connectorId: string) => void;
  onOpenExisting: (connectorId: string) => void;
}) => {
  const { t } = useLingui();
  const id = useId();
  const form = useConnectorForm(
    { ...blank, url: found?.url ?? "" },
    onAdded,
    found ?? undefined
  );
  return (
    <>
      <DialogBody>
        <ConnectorForm form={form} id={id} onOpenExisting={onOpenExisting} />
      </DialogBody>
      <DialogFooter>
        <DialogClose>{t`Cancel`}</DialogClose>
        <Button form={id} status={form.busy ? "loading" : "idle"} type="submit">
          {form.checked ? t`Add MCP` : t`Continue`}
        </Button>
      </DialogFooter>
    </>
  );
};

/**
 * Adding a custom MCP, in a dialog the page opens from its head's Add
 * menu, or from a search for an app (`find-server.tsx`), with the server
 * it `found` filled in: for the company's admins, as the page decides.
 */
export const AddConnector = ({
  open,
  onOpenChange,
  found = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  found?: ServerSearch["found"];
}) => {
  const { t } = useLingui();
  // One more each time it opens: the form mounts anew, with nothing of
  // the last time in it, not even while the dialog is still closing.
  const [opened, setOpened] = useState(0);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setOpened(opened + 1);
    }
  }
  // The opening now showing, none once it closed: an add that ends after
  // its dialog was closed only shows in the list, and never leaves the page.
  const showing = useRef(0);
  useEffect(() => {
    showing.current = open ? opened : 0;
  }, [open, opened]);
  const navigate = useNavigate();
  const router = useRouter();
  const openConnector = (connectorId: string): void => {
    onOpenChange(false);
    void navigate({
      to: "/connectors/$integration",
      params: { integration: integrationKey("connector", connectorId) },
    });
  };
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Add a custom MCP`}</DialogTitle>
          <DialogDescription>
            {t`Connect any app or service that provides an MCP server URL.`}
          </DialogDescription>
        </DialogHeader>
        <AddConnectorForm
          found={found}
          key={opened}
          onAdded={(connectorId) => {
            if (showing.current !== opened) {
              void router.invalidate();
              return;
            }
            openConnector(connectorId);
          }}
          onOpenExisting={openConnector}
        />
      </DialogContent>
    </Dialog>
  );
};
