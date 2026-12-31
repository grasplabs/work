import type { App } from "@grasp-os/shared/apps";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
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
import { Icon, TrashIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { changeFailureText } from "../core/core-dropped-error.ts";
import { useCore } from "../core/use-core.ts";

// Deleting an archived App (`apps.delete`): for its owner or an admin of
// the organization, and only once it is archived, as core checks. Its
// stores and their records stay, and so do the workflows it doesn't own;
// its grants, members and bindings end, and it is gone from then on, so it
// asks first. From its settings (`RemoveApp`, which then leaves for Apps)
// and from its tile's menu on the Apps page (`RemoveAppDialog`).

/** Whether `identity` may delete `app`: archived, and theirs or an admin's. */
export const removesApp = (
  app: Pick<App, "archived" | "owner">,
  identity: Pick<Identity, "userId" | "role">
): boolean =>
  app.archived && (app.owner === identity.userId || isAdmin(identity.role));

/** Asks before deleting `app` for good; `onRemoved` once core has. */
export const RemoveAppDialog = ({
  app,
  open,
  onOpenChange,
  onRemoved,
}: {
  app: Pick<App, "id" | "name">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRemoved: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const [failure, setFailure] = useState<string>();
  const { name } = app;
  const remove = async (): Promise<void> => {
    setFailure(undefined);
    try {
      await core.withSession(async (session) => {
        await session.apps.delete(app.id);
      });
    } catch (error) {
      setFailure(changeFailureText(error));
      throw error;
    }
    await onRemoved();
  };
  return (
    <AlertDialog
      onOpenChange={(next) => {
        // Opened again, the dialog asks afresh: no failure from before.
        if (!next) {
          setFailure(undefined);
        }
        onOpenChange(next);
      }}
      open={open}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Delete ${name}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {t`It is gone for good: its pages, versions and members, and what it was allowed. Its stores and their records stay, and so do what its code remembered in the Brain and the workflows it doesn’t own.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failure === undefined ? null : (
          <Alert variant="destructive">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel />
          <Button
            errorText={t`Could not delete`}
            loadingText={t`Deleting`}
            onClick={remove}
            variant="destructive"
          >
            {t`Delete for good`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/** Delete on the App's settings, for who may: then back to the Apps. */
export const RemoveApp = ({
  app,
  identity,
}: {
  app: App;
  identity: Pick<Identity, "userId" | "role">;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  if (!removesApp(app, identity)) {
    return null;
  }
  return (
    <>
      <Button
        onClick={() => {
          setAsking(true);
        }}
        size="sm"
        variant="destructive"
      >
        <Icon icon={TrashIcon} />
        {t`Delete`}
      </Button>
      <RemoveAppDialog
        app={app}
        onOpenChange={setAsking}
        onRemoved={async () => {
          await navigate({ to: "/apps", replace: true });
        }}
        open={asking}
      />
    </>
  );
};
