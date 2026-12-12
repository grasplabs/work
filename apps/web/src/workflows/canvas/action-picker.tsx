import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandList,
} from "@grasp-os/ui/components/command";
import type { CommandItems } from "@grasp-os/ui/components/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import {
  BellIcon,
  CircleMinusIcon,
  HourglassIcon,
  RepeatIcon,
  ShieldAlertIcon,
  SparklesIcon,
  SplitIcon,
  UsersIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactElement } from "react";

import type { ActionChoice, CallableMember } from "../workflow-edit.ts";

// What a builder adds where a `+` was pressed: a searchable list, its
// field focused as it opens, the arrows, Enter and Escape as a command
// list takes them. Three groups: what the workflow may call in its
// connected apps, then AI and logic, then people and time. A choice makes
// the step; its panel then fills it in.

const styles = stylex.create({
  picker: { width: 340 },
});

/** The built-in kinds, by the value the list gives them. */
type Kind = Exclude<ActionChoice, { kind: "connection" | "app" }>["kind"];

const kinds: readonly Kind[] = [
  "generate",
  "if",
  "forEach",
  "try",
  "decide",
  "wait",
  "waitForEvent",
  "raise",
];

const isKind = (value: string): value is Kind =>
  kinds.some((kind) => kind === value);

/** What the workflow lacks for a step of a kind to pass, if anything (`lackFor`). */
export type LackOf = (
  choice: ActionChoice
) => "model" | "decisions" | "events" | null;

/** The list's commands, in their groups. */
const usePickerItems = (
  members: readonly CallableMember[],
  lackOf: LackOf
): CommandItems => {
  const { t } = useLingui();
  const lacks = {
    model: t`Ask Grasp in the chat to give this workflow AI first.`,
    decisions: t`Ask Grasp in the chat to set up who decides first.`,
    events: t`Ask Grasp in the chat to set up an event first.`,
  };
  /** A kind's command, out of use with why where the workflow lacks what it needs. */
  const kind = (item: {
    value: Kind;
    label: string;
    icon: IconData;
    keywords?: string[];
    description: string;
  }) => {
    const lack = lackOf({ kind: item.value });
    return lack === null
      ? item
      : { ...item, disabled: true, description: lacks[lack] };
  };
  const connected = members.map(({ holder, member, contract }, index) => ({
    value: `member:${String(index)}`,
    label: t({
      message: `${holder}: ${member}`,
      context: "an action a connected app can take, after the app's name",
    }),
    icon: ZapIcon,
    keywords: [contract, member],
  }));
  return [
    ...(connected.length === 0
      ? []
      : [
          {
            type: "group" as const,
            label: t`Connected apps`,
            items: connected,
          },
        ]),
    {
      type: "group",
      label: t`AI and logic`,
      items: [
        kind({
          value: "generate",
          label: t({ message: "Ask AI", context: "a workflow step" }),
          icon: SparklesIcon,
          description: t`Reads what came in and answers in the fields you name.`,
        }),
        kind({
          value: "if",
          label: t`Branch (If)`,
          icon: SplitIcon,
          keywords: ["if", "condition"],
          description: t`Goes one way or the other on a rule.`,
        }),
        kind({
          value: "forEach",
          label: t`Loop (For each)`,
          icon: RepeatIcon,
          keywords: ["for each", "repeat"],
          description: t`Does the steps inside once for every item.`,
        }),
        kind({
          value: "try",
          label: t`Try / Catch`,
          icon: ShieldAlertIcon,
          keywords: ["fail", "error", "retry"],
          description: t`Runs steps, with a way for when they fail.`,
        }),
      ],
    },
    {
      type: "group",
      label: t`People and timing`,
      items: [
        kind({
          value: "decide",
          label: t({ message: "Ask a person", context: "a workflow step" }),
          icon: UsersIcon,
          keywords: ["approve", "decide"],
          description: t`Someone approves, chooses or fills something in before it goes on.`,
        }),
        kind({
          value: "wait",
          label: t({ message: "Wait", context: "a workflow step" }),
          icon: HourglassIcon,
          keywords: ["delay", "pause"],
          description: t`Waits for a set time.`,
        }),
        kind({
          value: "waitForEvent",
          label: t`Wait for an event`,
          icon: BellIcon,
          keywords: ["webhook", "event"],
          description: t`Waits until something happens, at most so long.`,
        }),
        kind({
          value: "raise",
          label: t`Stop with an error`,
          icon: CircleMinusIcon,
          keywords: ["raise", "fail", "end"],
          description: t`Ends the run and says why.`,
        }),
      ],
    },
  ];
};

/**
 * A picker of what to add, opened by `children` (given whether it is
 * open, so a `+` that shows on hover stays while it is): `onPick` makes
 * the chosen step.
 */
export const ActionPicker = ({
  members,
  lackOf,
  onPick,
  children,
  side = "bottom",
  locked = false,
}: {
  members: readonly CallableMember[];
  lackOf: LackOf;
  /** The draft is being changed elsewhere: it closes, and stays closed. */
  locked?: boolean;
  onPick: (choice: ActionChoice) => void;
  children: (open: boolean) => ReactElement;
  side?: "bottom" | "right" | "top" | "left";
}) => {
  const { t } = useLingui();
  const [wanted, setWanted] = useState(false);
  const open = wanted && !locked;
  const items = usePickerItems(members, lackOf);
  const pick = (value: string) => {
    setWanted(false);
    if (isKind(value)) {
      onPick({ kind: value });
      return;
    }
    const member = members[Number(value.slice("member:".length))];
    if (member !== undefined) {
      onPick(member.choice);
    }
  };
  return (
    <Popover onOpenChange={setWanted} open={open}>
      <PopoverTrigger asChild>{children(open)}</PopoverTrigger>
      <PopoverContent align="start" side={side} style={styles.picker}>
        <Command items={items} onAction={pick}>
          <CommandInput
            aria-label={t`Search actions`}
            placeholder={t`Search actions…`}
          />
          <CommandEmpty>{t`No action matches.`}</CommandEmpty>
          <CommandList />
        </Command>
      </PopoverContent>
    </Popover>
  );
};
