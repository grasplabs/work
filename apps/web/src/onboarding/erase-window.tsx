import { onboardingErrors } from "@grasp-os/shared/onboarding";
import type { OnboardingView } from "@grasp-os/shared/onboarding";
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
import { announce } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import type { Session } from "../core/core.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { TopError } from "../frame/top-error.tsx";
import { windowTitle } from "./room-windows.ts";
import { refreshWhileBusy, useRefresh } from "./step-parts.ts";

/** Something Grasp keeps that the admin can have erased for good, and what is said of it. */
export interface Erasure {
  /** Whether core still holds it, is erasing it, or has nothing of it. */
  held: OnboardingView["kickoff"];
  erase: (session: Session) => Promise<void>;
  /** The error core answers with when the rest is its own to finish. */
  unfinished: NonNullable<ReturnType<typeof onboardingErrors.codeOf>>;
  words: {
    offer: string;
    title: string;
    body: string;
    confirm: string;
    erased: string;
    erasing: string;
  };
}

/**
 * The window in which the admin has it erased, for good: only once
 * confirmed, for it can't be undone. Core answers once all of it is gone;
 * when it is still being erased, core finishes that by itself. Either way
 * the window stays, and says so. When it fails the window closes, for why is
 * said over the page, which nobody reaches while a window is open.
 */
export const EraseWindow = ({
  erasure: { held, erase, unfinished, words },
  open,
  onOpenChange,
}: {
  erasure: Erasure;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const { t } = useLingui();
  const { run, busy, failure, clear } = useCoreAction();
  const refresh = useRefresh();
  const [refreshing, setRefreshing] = useState(false);
  const [erased, setErased] = useState(false);
  const confirmed = async (): Promise<void> => {
    const outcome = await run(async (session) => {
      try {
        await erase(session);
        return "erased";
      } catch (error) {
        if (onboardingErrors.codeOf(error) === unfinished) {
          return "erasing";
        }
        throw error;
      }
    });
    if (outcome === undefined) {
      onOpenChange(false);
      return;
    }
    setErased(outcome === "erased");
    announce(words[outcome]);
    await refreshWhileBusy(refresh, setRefreshing);
  };
  // Said until core holds it again: then the erase is offered again.
  let said: string | null = null;
  if (held === "erasing") {
    said = words.erasing;
  } else if (held === null && erased) {
    said = words.erased;
  }
  return (
    <>
      <TopError>{open ? undefined : failure}</TopError>
      <AlertDialog
        onOpenChange={(next, details) => {
          // While it erases, the question stays.
          if (busy || refreshing) {
            details.cancel();
            return;
          }
          clear();
          onOpenChange(next);
        }}
        open={open}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <span {...stylex.props(windowTitle.serif)}>
                {said === null ? words.title : words.offer}
              </span>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {said ?? words.body}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            {said === null ? (
              <>
                <AlertDialogCancel disabled={busy || refreshing} />
                {/* A Button, not the window's own answer: the window stays, to say how it went. */}
                <Button
                  onClick={() => {
                    void confirmed();
                  }}
                  size="sm"
                  status={busy || refreshing ? "loading" : "idle"}
                  variant="destructive"
                >
                  {words.confirm}
                </Button>
              </>
            ) : (
              <AlertDialogCancel>{t`Done`}</AlertDialogCancel>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
