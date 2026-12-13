import type { AgentWake } from "@grasp-os/shared/agents";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import { ItemContent } from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

/** The schedules that are switched on. */
export const wakesOn = (wakes: readonly AgentWake[]): AgentWake[] =>
  wakes.filter(({ state }) => state === "on");

/** When an agent next works on its own (ISO 8601); undefined when it never does. */
export const nextWakeAt = (wakes: readonly AgentWake[]): string | undefined =>
  wakesOn(wakes)
    .flatMap(({ nextAt }) => (nextAt === null ? [] : [nextAt]))
    .toSorted()
    .at(0);

/** Why a change to an agent failed, where it was asked; nothing when it didn't. */
export const AgentFailure = ({ children }: { children: string | undefined }) =>
  children === undefined ? null : (
    <Alert variant="destructive">
      <AlertTitle>{children}</AlertTitle>
    </Alert>
  );

const lineStyles = stylex.create({ content: { flexBasis: 0 } });

/** Give the controls their space before shortening the words. */
export const AgentItemLine = ({
  children,
  detail,
}: {
  children: ReactNode;
  detail: ReactNode;
}) => (
  <ItemContent style={lineStyles.content}>
    <Text size="sm" color="default" truncate>
      {children}
      <Text as="span" size="sm" color="muted">
        {" "}
        · {detail}
      </Text>
    </Text>
  </ItemContent>
);
