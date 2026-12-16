/**
 * A change to Research that staff confirm first: its button, or an item of
 * a menu through `open`, opens the question, which says what the change
 * does and what it leaves; only the confirming button sends the command.
 * The dialog stays open while Research answers, and a refusal shows in it,
 * in Research's words.
 */
import type { LabCommand } from "@grasp-os/shared/interview-lab";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import { useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { requestLab } from "./manage.ts";

export const ConfirmDialog = ({
  trigger,
  open: asked,
  onOpenChange,
  title,
  description,
  confirm,
  command,
  done,
}: {
  /** The button that opens the question; none when a menu item opens it with `open`. */
  trigger?: ReactElement;
  /**
   * Open now, with `onOpenChange`: for a question a menu item asks. Keep
   * the dialog drawn outside the menu, so it stays once the menu closes;
   * focus goes back to the menu's button after it.
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description: ReactNode;
  /** The confirming button's words: the change, as the trigger names it. */
  confirm: string;
  command: LabCommand;
  /** What follows once Research made the change: read the page again, or leave it. */
  done: () => unknown;
}) => {
  const [own, setOwn] = useState(false);
  const open = asked ?? own;
  const setOpen = (next: boolean) => {
    setOwn(next);
    onOpenChange?.(next);
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    const result = await requestLab(command);
    setBusy(false);
    if (result.type === "error") {
      setError(result.message);
      throw new Error(result.message);
    }
    setOpen(false);
    await done();
  };
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          setOpen(next);
          setError(null);
        }
      }}
    >
      {trigger === undefined ? null : (
        <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      )}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {error === null ? null : (
          <Alert variant="destructive">
            <AlertTitle>{error}</AlertTitle>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel
            disabled={busy}
            onClick={() => {
              setOpen(false);
            }}
          >
            Cancel
          </AlertDialogCancel>
          <Button variant="destructive" onClick={run}>
            {confirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
