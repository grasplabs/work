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
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import type { Session } from "../core/core.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { Failed } from "./parts.tsx";

const styles = stylex.create({
  // As far in as the dialog's own words.
  refused: { paddingBlockStart: space["3"], paddingInline: space["6"] },
});

/** Asks before something that can't be taken back. */
export const Asks = ({
  ask,
  title,
  about,
  yes,
  disabled = false,
  onYes,
}: {
  /** What the button that asks says. */
  ask: ReactNode;
  title: string;
  about: string;
  /** What the yes is called: what it does. */
  yes: string;
  disabled?: boolean;
  onYes: (session: Session) => Promise<void>;
}) => {
  const { busy, failure, run, clear } = useCoreAction();
  const [open, setOpen] = useState(false);
  return (
    <AlertDialog
      onOpenChange={(next, details) => {
        if (busy) {
          details.cancel();
          return;
        }
        clear();
        setOpen(next);
      }}
      open={open}
    >
      <span>
        <AlertDialogTrigger asChild>
          <Button disabled={disabled} size="sm" variant="outline">
            {ask}
          </Button>
        </AlertDialogTrigger>
      </span>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{about}</AlertDialogDescription>
        </AlertDialogHeader>
        <div {...stylex.props(failure !== undefined && styles.refused)}>
          <Failed why={failure} />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>
            <Trans>Cancel</Trans>
          </AlertDialogCancel>
          <Button
            disabled={busy}
            onClick={() => {
              void (async () => {
                const done = await run(async (session) => {
                  await onYes(session);
                  return true;
                });
                if (done === true) {
                  setOpen(false);
                }
              })();
            }}
            status={busy ? "loading" : "idle"}
            variant="destructive"
          >
            {yes}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
