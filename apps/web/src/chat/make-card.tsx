import type { ChatMessage } from "@grasp-os/shared/chat";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import type { Session } from "../core.ts";
import { useCoreAction } from "../use-core-action.ts";
import type { ThreadBuild } from "./build-progress.tsx";
import { ChatCard } from "./chat-card.tsx";
import { FailureLine } from "./failure-line.tsx";

// What making something in a chat looks like: an App or a workflow (a
// plan, `proposePlan`). The chat proposes it as a card in the thread, and
// nothing is made until the person presses the card's button, Build it.
// The card keeps its own content and its own words; the frame, the press
// and when it waits are here.

const styles = stylex.create({
  actions: { display: "grid", gap: space["2"] },
  head: { display: "grid", gap: space["1"] },
  title: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
  },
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

/**
 * A card the chat proposes: its title, the line that nothing is made yet
 * and the press while it waits, and what it holds.
 */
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
  <ChatCard
    label={label}
    region
    shows={actions === undefined ? "made" : "waits"}
  >
    <div {...stylex.props(styles.head)}>
      <p {...stylex.props(styles.title)}>{title}</p>
      {actions === undefined ? null : (
        <Text as="p" color="muted" size="sm">
          {description}
        </Text>
      )}
    </div>
    {children}
    {actions}
  </ChatCard>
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
  notReady,
}: {
  /** Build it, Make it, Change it. */
  label: string;
  /** Change the plan, Change something. */
  changeLabel: string;
  build: ThreadBuild;
  press: (session: Session, asked: Asked) => Promise<T>;
  onDone: (made: T) => void;
  ready?: boolean;
  /** Why it isn't, said where the press is pointed at. */
  notReady?: string | undefined;
}) => {
  const { busy, failure, run } = useCoreAction();
  const { model, effort } = build;
  const why = ready ? undefined : notReady;
  return (
    <div {...stylex.props(styles.actions)}>
      <div {...stylex.props(styles.presses)}>
        <Button
          disabled={!ready || busy || model === undefined}
          focusableWhenDisabled={why !== undefined}
          {...(why === undefined ? {} : { tooltip: why })}
          onClick={async () => {
            if (!ready || model === undefined) {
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
          variant="ghost"
        >
          {changeLabel}
        </Button>
      </div>
      <FailureLine>{failure}</FailureLine>
    </div>
  );
};
