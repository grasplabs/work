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
import { Icon, RefreshCwIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { useCoreAction } from "../core/use-core-action.ts";

// The test data of an App's draft preview, in the Data view's toolbar
// while it shows the draft (app-data-model.tsx): one store per App,
// shared by everyone who builds it (core's apps/drafts/preview.ts). Resetting
// it clears it for all of them, so the person confirms first.

/**
 * Resets the test data of the preview of `app`, once the person
 * confirms; `onReset` is told once it went, so the preview starts afresh.
 */
export const ResetTestData = ({
  app,
  onReset,
}: {
  app: string;
  onReset: () => void;
}) => {
  const { t } = useLingui();
  const { busy, clear, failure, run } = useCoreAction();
  const [asking, setAsking] = useState(false);
  // Refused, the dialog says why, and stays open to try again.
  const reset = async (): Promise<void> => {
    const done = await run(async (session) => {
      await session.apps.preview.resetData(app);
      return true;
    });
    if (done === undefined) {
      throw new Error("Not reset");
    }
    onReset();
  };
  return (
    <>
      <Button
        disabled={busy}
        onClick={() => {
          // Opened again, it asks afresh: no failure from before.
          clear();
          setAsking(true);
        }}
        size="sm"
        variant="outline"
      >
        <Icon icon={RefreshCwIcon} />
        {t`Reset test data`}
      </Button>
      <AlertDialog onOpenChange={setAsking} open={asking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Reset test data?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {t`Every test record goes, for everyone who builds this App. The App's live data isn't touched.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {failure === undefined ? null : (
            <Alert variant="destructive">
              <AlertTitle>{failure}</AlertTitle>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel />
            <Button
              errorText={t`Could not reset`}
              loadingText={t`Resetting`}
              onClick={async () => {
                await reset();
                setAsking(false);
              }}
              variant="destructive"
            >
              {t`Reset`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
