import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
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
import { useAction } from "@grasp-os/ui/hooks/use-action";
import { CheckIcon, FloorPlanIcon, Icon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { changeFailureText } from "../core/core-dropped-error.ts";
import { useCore } from "../core/use-core.ts";

// Blueprints, as in the prototype (grasplabs/prototype
// `blueprint-dialog.tsx`): a version of an App saved for Grasp's agent to
// start new Apps from (Build it, from a plan's `blueprint`). Core names a
// blueprint after its App as it was saved, so saving asks for no name.

/**
 * Save as blueprint: marks the App's current version as a blueprint,
 * under the App's own name and description. The App stays as it is.
 */
export const SaveAsBlueprint = ({
  app,
  name,
  version,
}: {
  app: string;
  name: string;
  version: number;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const save = useAction(
    async () => {
      await core.withSession(
        async (session) => await session.apps.blueprints.mark(app, version)
      );
      setSaved(true);
    },
    {
      loadingText: t`Saving`,
      successText: t`Saved`,
      errorText: t`Not saved`,
    }
  );
  return (
    <>
      <Button
        onClick={() => {
          setSaved(false);
          setOpen(true);
        }}
        size="sm"
        variant="outline"
      >
        <Icon icon={FloorPlanIcon} />
        {t`Save as blueprint`}
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {saved ? t`Saved as a blueprint` : t`Save ${name} as a blueprint`}
            </DialogTitle>
            <DialogDescription>
              {saved
                ? t`Anyone who builds and has a role in ${name} can now start a new app from it. ${name} itself stays as it is.`
                : t`New Apps can start from version ${version} of ${name}, as a copy with none of its data. ${name} itself stays as it is.`}
            </DialogDescription>
          </DialogHeader>
          {save.error === undefined || saved ? null : (
            <DialogBody>
              <Alert variant="destructive">
                <AlertDescription>
                  {changeFailureText(save.error)}
                </AlertDescription>
              </Alert>
            </DialogBody>
          )}
          <DialogFooter>
            {saved ? (
              <DialogClose variant="default">
                <Icon icon={CheckIcon} />
                {t`Done`}
              </DialogClose>
            ) : (
              <>
                <DialogClose>{t`Cancel`}</DialogClose>
                <Button
                  variant="default"
                  errorText={save.labels.error}
                  loadingText={save.labels.loading}
                  onClick={() => {
                    void save.run();
                  }}
                  status={save.status}
                  successText={save.labels.success}
                >
                  {t`Save as blueprint`}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};
