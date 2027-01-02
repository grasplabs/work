import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandList,
} from "@grasp-os/ui/components/command";
import type { CommandItems } from "@grasp-os/ui/components/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { Text } from "@grasp-os/ui/components/text";
import { TagIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactElement } from "react";

import { humanized } from "../humanized.ts";
import { stepTitle } from "./canvas/step-words.ts";
import { AddButton } from "./field-parts.tsx";
import { popup } from "./popup.styles.ts";
import { stepDataAt } from "./step-data.ts";
import type { KnownData, StepData, StepDataSource } from "./step-data.ts";
import type { Called } from "./test-calls.ts";
import type { NamedData } from "./text-with-data.ts";

// The data a step's controls offer, by the words a person knows it by, and
// the one list every control picks it from: grouped by where each comes
// from, what the run started with, its settings, the loop's item, each step
// that ran before. A choice hands the control the data (`onPick`); how a
// read is written is never shown. Where a control also takes what a person
// types, the ways to start that come with it (`literals`). A few choices are
// a menu to read at a glance; many are a list to search.

const styles = stylex.create({
  picker: { width: 320 },
  few: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    columnGap: space["4"],
  },
});

/** A source's group, as one group of the list: its key and its name. */
const useSourceWords = (): ((source: StepDataSource) => {
  key: string;
  label: string;
}) => {
  const { t } = useLingui();
  return (source) => {
    switch (source.kind) {
      case "args": {
        // Short, as the canvas calls it: the data's own name comes first.
        return {
          key: "args",
          label: t({
            message: "Trigger",
            context: "what starts a workflow, the first stage on its canvas",
          }),
        };
      }
      case "params": {
        return {
          key: "params",
          label: t({ message: "Settings", context: "a workflow's settings" }),
        };
      }
      case "state": {
        return { key: "state", label: t`What it keeps` };
      }
      case "current": {
        return { key: "current", label: t`This turn` };
      }
      case "item": {
        return { key: "item", label: t`This loop` };
      }
      case "error": {
        return { key: "error", label: t`The failure caught` };
      }
      case "inbox": {
        return { key: "inbox", label: t`This workflow` };
      }
      case "step": {
        return {
          key: `step:${source.id}`,
          label: stepTitle(source.id, source.title),
        };
      }
      default: {
        return source satisfies never;
      }
    }
  };
};

/** A kind of value, in the reader's words. */
export const useValueKindWords = (): ((kind: string) => string) => {
  const { t } = useLingui();
  const kinds: Record<string, string> = {
    string: t({ message: "Text", context: "a kind of value" }),
    number: t({ message: "Number", context: "a kind of value" }),
    boolean: t({ message: "Yes or no", context: "a kind of value" }),
    array: t({ message: "List", context: "a kind of value" }),
    object: t({ message: "Several details", context: "a kind of value" }),
    enum: t({ message: "One of a set", context: "a kind of value" }),
    timestamp: t({ message: "Date and time", context: "a kind of value" }),
    duration: t({ message: "Duration", context: "a kind of value" }),
    file: t({ message: "File", context: "a kind of value" }),
    person: t({ message: "Person", context: "a kind of value" }),
    money: t({ message: "Money", context: "a kind of value" }),
    json: t({ message: "Any value", context: "a kind of value" }),
  };
  return (kind) =>
    (Object.hasOwn(kinds, kind) ? kinds[kind] : undefined) ?? humanized(kind);
};

/** Data as the page says it: its name, and where it comes from. */
export interface ShownData extends NamedData {
  label: string;
  from: string;
  group: string;
}

/** What the fields of step `stepId` may read, in words (`stepDataAt`). */
export const useStepData = (): ((
  source: string,
  stepId: string | null,
  inside?: boolean | "collect",
  called?: Called
) => ShownData[]) => {
  const { t } = useLingui();
  const sourceOf = useSourceWords();
  const known: Record<KnownData, string> = {
    approved: t({ message: "Approved", context: "a person's answer" }),
    comment: t`Their comment`,
    unanswered: t`Nobody answered in time`,
    decision: t`Their answer`,
    arrival: t`Whether it came`,
    replyText: t`Message of the reply`,
    replySubject: t`Subject of the reply`,
    replyFrom: t`Who replied`,
    eventData: t`What arrived`,
    replyAddress: t`Address for replies`,
    value: t`Its whole result`,
  };
  const nameOf = (item: StepData): string => {
    if (item.known === "value" && item.source.kind === "step") {
      // The one value a step prepares is what that step is called.
      return stepTitle(item.source.id, item.source.title);
    }
    if (item.known !== undefined) {
      return known[item.known];
    }
    if (item.name !== undefined) {
      // A setting's label is a person's own words already.
      return item.source.kind === "params" ? item.name : humanized(item.name);
    }
    if (item.source.kind === "current") {
      return t`Current value`;
    }
    if (item.source.kind === "item") {
      return t`The item`;
    }
    return item.source.kind === "error"
      ? t`What went wrong`
      : t`Its whole result`;
  };
  return (source, stepId, inside, called) => {
    const shown = stepDataAt(source, stepId, inside, called).map((item) => {
      const { key, label: from } = sourceOf(item.source);
      return { ...item, label: nameOf(item), from, group: key };
    });
    const taken = new Set<string>();
    return shown.map((item) => {
      const alone =
        shown.filter(
          (each) => each.label === item.label && each.only !== "rule"
        ).length < 2;
      const base = (
        alone ? item.label : `${item.label} · ${item.from}`
      ).replaceAll(/[{}]/gu, "");
      let token = base;
      for (let count = 2; taken.has(token); count += 1) {
        token = `${base} ${String(count)}`;
      }
      // What only a rule asks about is never named in words.
      if (item.only !== "rule") {
        taken.add(token);
      }
      return { ...item, token };
    });
  };
};

/** Something to start by hand, before the data: text, a number. */
export interface Literal {
  key: string;
  label: string;
  icon: IconData;
}

const noLiterals: readonly Literal[] = [];

/** The most choices a menu shows at a glance; past them, a list to search. */
const glance = 5;

interface PickerProps {
  data: readonly ShownData[];
  literals?: readonly Literal[];
  locked: boolean;
  trigger: ReactElement;
  align?: "start" | "end";
  field?: () => HTMLElement | null;
  onPick: (item: ShownData) => void;
  onLiteral?: (key: string) => void;
}

/** A few choices, as a plain menu: where one comes from only where they come from several places. */
const FewData = ({
  data,
  literals = noLiterals,
  locked,
  trigger,
  align = "end",
  field,
  onPick,
  onLiteral,
}: PickerProps) => {
  // Where focus goes as it closes: the field, once something is picked.
  const [back, setBack] = useState<HTMLElement | null>(null);
  const several = new Set(data.map(({ group }) => group)).size > 1;
  return (
    <DropdownMenu
      onOpenChange={(next) => {
        if (next) {
          setBack(null);
        }
      }}
    >
      <DropdownMenuTrigger asChild disabled={locked}>
        {trigger}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        finalFocus={back ?? "trigger"}
        style={popup.compact}
      >
        {data.map((item) => (
          <DropdownMenuItem
            key={item.expression}
            label={item.label}
            onSelect={() => {
              setBack(field?.() ?? null);
              onPick(item);
            }}
          >
            {several ? (
              <span {...stylex.props(styles.few)}>
                {item.label}
                <Text as="span" color="muted" size="sm">
                  {item.from}
                </Text>
              </span>
            ) : (
              item.label
            )}
          </DropdownMenuItem>
        ))}
        {data.length === 0 || literals.length === 0 ? null : (
          <DropdownMenuSeparator />
        )}
        {literals.map(({ key, label }) => (
          <DropdownMenuItem
            key={key}
            onSelect={() => {
              setBack(field?.() ?? null);
              onLiteral?.(key);
            }}
          >
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** Many choices, to search, each under where it comes from. */
const ManyData = ({
  data,
  literals = noLiterals,
  locked,
  trigger,
  align = "end",
  field,
  onPick,
  onLiteral,
}: PickerProps) => {
  const { t } = useLingui();
  const [wanted, setWanted] = useState(false);
  const [back, setBack] = useState<HTMLElement | null>(null);
  const groups = new Map<string, { label: string; items: ShownItem[] }>();
  for (const [index, item] of data.entries()) {
    const group = groups.get(item.group) ?? { label: item.from, items: [] };
    group.items.push({
      value: `data:${String(index)}`,
      label: item.label,
      keywords: [item.from, item.name ?? ""],
    });
    groups.set(item.group, group);
  }
  const items: CommandItems = [
    ...(literals.length === 0
      ? []
      : [
          {
            type: "group" as const,
            label: t`Fill in yourself`,
            items: literals.map(({ key, label, icon }) => ({
              value: `own:${key}`,
              label,
              icon,
            })),
          },
        ]),
    ...[...groups.values()].map((group) => ({
      type: "group" as const,
      ...group,
    })),
  ];
  return (
    <Popover
      onOpenChange={(next: boolean) => {
        setWanted(next);
        if (next) {
          setBack(null);
        }
      }}
      open={wanted && !locked}
    >
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align={align}
        finalFocus={back ?? "trigger"}
        style={[popup.compact, styles.picker]}
      >
        <Command
          items={items}
          onAction={(value) => {
            setBack(field?.() ?? null);
            setWanted(false);
            const [from, ...rest] = value.split(":");
            const key = rest.join(":");
            const picked = from === "data" ? data[Number(key)] : undefined;
            if (picked !== undefined) {
              onPick(picked);
            } else if (from === "own") {
              onLiteral?.(key);
            }
          }}
        >
          <CommandInput
            aria-label={t`Search data`}
            placeholder={t`Search data…`}
          />
          <CommandEmpty>{t`Nothing to insert matches.`}</CommandEmpty>
          <CommandList />
        </Command>
      </PopoverContent>
    </Popover>
  );
};

/**
 * The list of `data` and `literals`, opened by `trigger`, a button that
 * names itself: none while both are empty. Out of use while `locked`.
 * `field` is the control focus goes back to once a choice is written into
 * it; else the trigger has it.
 */
export const DataPicker = (props: PickerProps) => {
  const { data, literals = noLiterals } = props;
  const count = data.length + literals.length;
  if (count === 0) {
    return null;
  }
  return count > glance ? <ManyData {...props} /> : <FewData {...props} />;
};

interface ShownItem {
  value: string;
  label: string;
  keywords: string[];
}

/** Puts data into the field `label` names: in words, with the mark data has everywhere in a panel. */
export const InsertData = ({
  data,
  label,
  locked,
  field,
  onPick,
}: {
  data: readonly ShownData[];
  label: string;
  locked: boolean;
  field: () => HTMLElement | null;
  onPick: (item: ShownData) => void;
}) => {
  const { t } = useLingui();
  return (
    <DataPicker
      data={data}
      field={field}
      locked={locked}
      onPick={onPick}
      trigger={
        <AddButton
          aria-label={t`Insert data into ${label}`}
          compact
          disabled={locked}
          icon={TagIcon}
          inline
        >
          {t`Insert data`}
        </AddButton>
      }
    />
  );
};
