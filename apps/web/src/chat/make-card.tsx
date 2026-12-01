import { waitingOf } from "@grasp-os/shared/chat";
import type {
  ChatMessage,
  ChatWaitingKinds,
  ChatWaits,
} from "@grasp-os/shared/chat";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import type { Session } from "../core.ts";
import { useCoreAction } from "../use-core-action.ts";
import type { ThreadBuild } from "./build-progress.tsx";
import { FailureLine } from "./failure-line.tsx";

// What making something in a chat looks like: an App or a workflow (a
// plan, `proposePlan`). The chat proposes it as a card in the thread, and
// nothing is made until the person presses the card's button, Build it.
// The card keeps its own content and its own words; the frame, the press
// and when it waits are here.

const styles = stylex.create({
  actions: { display: "grid", gap: space["2"] },
  presses: { display: "flex", flexWrap: "wrap", gap: space["2"] },
});

/** The card waiting for the person, if one does: the latest reply's, while nothing runs and nothing was said since. */
export const pendingCard = (
  messages: readonly ChatMessage[],
  running: boolean
): { kind: "planned"; callId: string } | undefined => {
  if (running) {
    return undefined;
  }
  const last = messages.findLast(({ role }) => role !== "result");
  if (last?.role !== "assistant") {
    return undefined;
  }
  return last.planned === undefined
    ? undefined
    : { kind: "planned", callId: last.planned.callId };
};

/** The plan that waits in `waits`, with what it misses (`ChatWaitingKinds.plan`), when core could read it. */
export const waitingPlan = (
  waits: ChatWaits | undefined
): ChatWaitingKinds["plan"] | undefined => {
  const read = waits && waitingOf(waits, "plan");
  return read !== undefined && "found" in read ? read.found[0] : undefined;
};

/** A card the chat proposes: its title, the line that nothing is made yet, what it holds, and the press while it waits. */
export const MakeCard = ({
  label,
  title,
  description,
  children,
  actions,
}: {
  /** What the card is, to a screen reader. */
  label: string;
  title: ReactNode;
  /** That nothing is made until the press, in the card's own words. */
  description: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
}) => (
  <Card asChild>
    <section aria-label={label}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
      {actions === undefined ? null : <CardFooter>{actions}</CardFooter>}
    </section>
  </Card>
);

/** What a press asks with: the person's words, and the model and effort the box names. */
export interface Asked {
  text: string;
  model: string;
  effort?: NonNullable<ThreadBuild["effort"]>;
}

/**
 * The card's press and the way to change it: the press asks core with
 * the box's model and effort (`press`), then `onDone` with what it made;
 * off while it isn't `ready` (a plan's connection still missing). Why it
 * failed shows under it.
 */
export const MakeActions = <T,>({
  label,
  changeLabel,
  build,
  press,
  onDone,
  ready = true,
}: {
  /** Build it, Make it, Change it. */
  label: string;
  /** Change the plan, Change something. */
  changeLabel: string;
  build: ThreadBuild;
  press: (session: Session, asked: Asked) => Promise<T>;
  onDone: (made: T) => void;
  ready?: boolean;
}) => {
  const { busy, failure, run } = useCoreAction();
  const { model, effort } = build;
  return (
    <div {...stylex.props(styles.actions)}>
      <div {...stylex.props(styles.presses)}>
        <Button
          disabled={!ready || busy || model === undefined}
          onClick={async () => {
            if (model === undefined) {
              return;
            }
            const made = await run(
              async (session) =>
                await press(session, {
                  text: label,
                  model,
                  ...(effort === undefined ? {} : { effort }),
                })
            );
            if (made !== undefined) {
              onDone(made);
            }
          }}
        >
          {label}
        </Button>
        <Button
          onClick={() => {
            build.onChangePlan();
          }}
          variant="outline"
        >
          {changeLabel}
        </Button>
      </div>
      <FailureLine>{failure}</FailureLine>
    </div>
  );
};
