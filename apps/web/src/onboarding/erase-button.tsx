import { onboardingErrors } from "@grasp-os/shared/onboarding";
import type { OnboardingView } from "@grasp-os/shared/onboarding";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import type { Session } from "../core/core.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { TopError } from "../frame/top-error.tsx";
import { windowTitle } from "./room-windows.ts";
import { refreshWhileBusy, useRefresh } from "./step-parts.ts";

const styles = stylex.create({
  // Under the welcome's centred words, on the same middle.
  centred: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space[2],
    textAlign: "center",
  },
});

/**
 * The welcome's button that erases something Grasp keeps, for good: the
 * kickoff (forget-kickoff.tsx) or the teams in the Brain
 * (forget-teams.tsx). Only once confirmed, for it can't be undone. Core
 * answers once all of it is gone; when it is still being erased, core
 * finishes that by itself, and the page says so.
 */
export const EraseButton = ({
  held,
  erase,
  unfinished,
  words,
}: {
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
}) => {
  const { run, busy, failure } = useCoreAction();
  const refresh = useRefresh();
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState(false);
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
      return;
    }
    setErased(outcome === "erased");
    announce(words[outcome]);
    await refreshWhileBusy(refresh, setRefreshing);
  };
  if (held === "erasing") {
    return (
      <div {...stylex.props(styles.centred)}>
        <Text size="sm">{words.erasing}</Text>
      </div>
    );
  }
  if (held === null) {
    // Said until core holds it again: then the erase is offered again.
    return erased ? (
      <div {...stylex.props(styles.centred)}>
        <Text size="sm">{words.erased}</Text>
      </div>
    ) : null;
  }
  return (
    <div {...stylex.props(styles.centred)}>
      <Button
        disabled={busy || refreshing}
        onClick={() => {
          setOpen(true);
        }}
        size="sm"
        variant="link"
      >
        {words.offer}
      </Button>
      <TopError>{failure}</TopError>
      <AlertDialog onOpenChange={setOpen} open={open}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <span {...stylex.props(windowTitle.serif)}>{words.title}</span>
            </AlertDialogTitle>
            <AlertDialogDescription>{words.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel />
            <AlertDialogAction
              action={() => {
                void confirmed();
              }}
              variant="destructive"
            >
              {words.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};
