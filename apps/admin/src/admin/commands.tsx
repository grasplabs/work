/**
 * Steering a client's onboarding from its pages in the admin: each button
 * gives one command (src/clients/commands.ts), which the company's core
 * applies once and audits under the staff member's name, then reads the
 * organization again, so the page shows where it stands either way.
 */

import type { AdminCommand } from "@grasp-os/shared/admin-command";
import { onboardingErrors } from "@grasp-os/shared/onboarding";
import { gateThresholds } from "@grasp-os/shared/onboarding-gate";
import type { GateThreshold } from "@grasp-os/shared/onboarding-gate";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import type { ButtonVariant } from "@grasp-os/ui/components/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useRef } from "react";

import { commandFn } from "../clients/command-functions.ts";
import type { CommandRefusal } from "../clients/commands.ts";
import { wordsOf } from "../shared-words.ts";
import { thenRefresh, useAction } from "../use-action.ts";

const styles = stylex.create({
  // A button, why its command didn't apply under it, at the end of its row.
  given: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: space["1"],
  },
  controls: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["2"],
  },
  // The share it opens at as wide as its words, beside the buttons.
  threshold: { width: "auto" },
});

/** Core's English for an onboarding code. */
const onboardingWords = wordsOf(onboardingErrors);

/** What staff read when a command didn't apply, by why. */
const refusals: Readonly<Record<CommandRefusal, string>> = {
  not_deployed:
    "This organization has no Grasp to steer yet: it isn’t deployed, or the admin can’t reach it.",
  shut_out:
    "This organization doesn’t let Grasp staff in. Its admins can turn Grasp staff access back on in its settings.",
  older_release:
    "This organization runs an older release, which lets Grasp’s staff in only while a staff window is open. Deploy a current release to it first.",
  refused: "This organization’s Grasp turned the request away.",
  pending: "That is being done right now. Try again in a moment.",
  // Core's own, in its English (@grasp-os/shared/onboarding): one wording.
  "onboarding.no_link": onboardingWords("onboarding.no_link"),
  "onboarding.no_team": onboardingWords("onboarding.no_team"),
  "onboarding.no_work": onboardingWords("onboarding.no_work"),
  "onboarding.no_failed_mail": onboardingWords("onboarding.no_failed_mail"),
  "onboarding.no_address": onboardingWords("onboarding.no_address"),
  "onboarding.reminder_not_owed": onboardingWords(
    "onboarding.reminder_not_owed"
  ),
  "onboarding.nothing_to_draw": onboardingWords("onboarding.nothing_to_draw"),
  "onboarding.invalid": onboardingWords("onboarding.invalid"),
  "onboarding.agreements_kept": onboardingWords("onboarding.agreements_kept"),
  "onboarding.interviews_kept": onboardingWords("onboarding.interviews_kept"),
  not_answered:
    "This organization’s Grasp didn’t answer. Try again in a moment.",
};

/**
 * Gives commands to client `clientId`'s onboarding: `give` delivers one
 * and reads the organization again, `busy` holds while it does, and
 * `failure` says why the last one didn't apply.
 */
export const useCommand = (clientId: string) => {
  const router = useRouter();
  const action = useAction(refusals);
  // The last command given until its answer comes, with its id and, once
  // the admin said, when it issued it: core may have applied one whose
  // answer never came, so giving it again keeps both, and core applies it
  // once.
  const unanswered = useRef<{
    key: string;
    id: string;
    issuedAt?: string;
  } | null>(null);
  /** Gives `command`: whether it applied. */
  const give = async (command: AdminCommand): Promise<boolean> => {
    const key = JSON.stringify(command);
    const given =
      unanswered.current?.key === key
        ? unanswered.current
        : { key, id: crypto.randomUUID() };
    unanswered.current = given;
    const { id, issuedAt } = given;
    let applied = false;
    await action.run(async () => {
      const answer = await thenRefresh(
        async () =>
          await commandFn({ data: { clientId, id, issuedAt, command } }),
        async () => {
          await router.invalidate();
        }
      );
      unanswered.current =
        answer.refused === "not_answered" || answer.refused === "pending"
          ? { key, id, issuedAt: answer.issuedAt }
          : null;
      applied = answer.refused === null;
      return answer;
    });
    return applied;
  };
  return { busy: action.busy, failure: action.failure, give };
};

/** Why the last command didn't apply, where it was given. */
export const CommandFailure = ({ failure }: { failure: string | null }) =>
  failure === null ? null : (
    <Alert appearance="subtle" variant="destructive">
      <AlertDescription>{failure}</AlertDescription>
    </Alert>
  );

/** What a command needs said before it is given: it can't be undone, or touches everyone. */
export interface Confirm {
  title: string;
  description: string;
  action: string;
}

/**
 * One button that gives `command`, asking first when `confirm` says what
 * it does, with why it didn't apply under it.
 */
export const CommandButton = ({
  clientId,
  command,
  children,
  confirm,
  disabled = false,
  label,
  variant = "outline",
}: {
  clientId: string;
  command: AdminCommand;
  children: ReactNode;
  confirm?: Confirm;
  disabled?: boolean;
  /** Its name for a screen reader, when its words don't say whom it is for. */
  label?: string;
  variant?: ButtonVariant;
}) => {
  const { busy, failure, give } = useCommand(clientId);
  const button =
    confirm === undefined ? (
      <Button
        aria-label={label}
        disabled={disabled || busy}
        onClick={() => {
          void give(command);
        }}
        size="sm"
        variant={variant}
      >
        {children}
      </Button>
    ) : (
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button
            aria-label={label}
            disabled={disabled || busy}
            size="sm"
            variant={variant}
          >
            {children}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm.title}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm.description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                void give(command);
              }}
              variant="destructive"
            >
              {confirm.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  return (
    <span {...stylex.props(styles.given)}>
      {button}
      <CommandFailure failure={failure} />
    </span>
  );
};

const isThreshold = (value: number): value is GateThreshold =>
  gateThresholds.some((each) => each === value);

/** The gate as the snapshot has it. */
export interface GateState {
  open: boolean;
  threshold: number;
  known: number;
  ready: boolean;
  over: boolean;
  openedAt: string | null;
}

/**
 * Asking before the company's Grasp closes: who is signed out. Its admins
 * too where the company `waits` for Grasp's go (`flowWaitsForGo`): they
 * finished their steps of a flow that opens only on it.
 */
export const closeConfirm = (waits: boolean): Confirm => ({
  title: "Close the company’s Grasp?",
  description: waits
    ? "Everyone but Grasp’s staff is signed out, its admins too: they finished their steps, and wait for Grasp’s go like everyone else."
    : "Everyone but its admins and Grasp’s staff is signed out, and nobody else comes in until Grasp gives its go.",
  action: "Close it",
});

/** The go, or taking it back: what the gate allows now. */
const goCommand = (
  gate: GateState,
  waits: boolean
): { command: AdminCommand; words: string; confirm?: Confirm } | null => {
  if (gate.open) {
    return {
      command: { type: "onboarding.gate.close", payload: {} },
      words:
        gate.openedAt === null
          ? "Close it for the onboarding"
          : "Take the go back",
      confirm: closeConfirm(waits),
    };
  }
  const given = gate.openedAt !== null;
  if (!(gate.ready || given)) {
    return null;
  }
  const enough = gate.known >= gate.threshold;
  let words = "Give the go";
  if (!enough && given) {
    words = "Give the go again";
  } else if (!enough && gate.over) {
    words = "Open it anyway";
  }
  return { command: { type: "onboarding.gate.open", payload: {} }, words };
};

/** Pausing the interviews, or letting them run again. */
export const PauseButton = ({
  clientId,
  paused,
}: {
  clientId: string;
  paused: boolean;
}) =>
  paused ? (
    <CommandButton
      clientId={clientId}
      command={{ type: "onboarding.resume", payload: {} }}
    >
      Let the interviews run again
    </CommandButton>
  ) : (
    <CommandButton
      clientId={clientId}
      command={{ type: "onboarding.pause", payload: {} }}
      variant="outline"
    >
      Pause the interviews
    </CommandButton>
  );
/**
 * Grasp's switches for the company's Grasp, beside where its go stands:
 * the share at which it opens, the go itself, and pausing the interviews.
 */
export const GateControls = ({
  clientId,
  gate,
  paused,
  waits,
}: {
  clientId: string;
  gate: GateState;
  paused: boolean;
  /** Whether the company waits for Grasp's go once it is closed (`flowWaitsForGo`). */
  waits: boolean;
}) => {
  const threshold = useCommand(clientId);
  const go = goCommand(gate, waits);
  return (
    <div {...stylex.props(styles.given)}>
      <div {...stylex.props(styles.controls)}>
        <NativeSelect
          aria-label="How much has to be known before it opens"
          disabled={threshold.busy || gate.open}
          onChange={(event) => {
            const chosen = Number(event.target.value);
            if (isThreshold(chosen)) {
              void threshold.give({
                type: "onboarding.gate.threshold",
                payload: { threshold: chosen },
              });
            }
          }}
          size="sm"
          style={styles.threshold}
          value={String(gate.threshold)}
        >
          {gateThresholds.map((each) => (
            <NativeSelectOption key={each} value={String(each)}>
              {`Opens at ${each}%`}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <PauseButton clientId={clientId} paused={paused} />
        {go === null ? (
          <Button disabled size="sm">
            Give the go
          </Button>
        ) : (
          <CommandButton
            clientId={clientId}
            command={go.command}
            confirm={go.confirm}
            variant={gate.open ? "outline" : "default"}
          >
            {go.words}
          </CommandButton>
        )}
      </div>
      <CommandFailure failure={threshold.failure} />
    </div>
  );
};
