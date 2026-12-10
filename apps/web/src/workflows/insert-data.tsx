import { Button } from "@grasp-os/ui/components/button";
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
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { stepTitle } from "./canvas/workflow-canvas.tsx";
import type { Readable, ReadableSource } from "./readable-data.ts";

// A field's Insert data, for a step's builders: a quiet `+ Insert data`
// beside its label that opens a searchable list of what the field may
// read where its step stands (readable-data.ts), grouped by where each
// comes from: what the run started with, its settings, its state, the
// loop's item or the failure caught, and each step that ran before it.
// Each says its name, with the expression that reads it under it; a
// choice hands it to the field (`onPick`), which writes it in its own
// form, so nobody has to know how an expression is written, and focus
// goes back into the field to go on typing. Closed without a choice, it
// goes back to `+ Insert data`.

const styles = stylex.create({
  picker: { width: 320 },
});

/** A source's group, as one group of the list: its key and its name. */
const useSourceWords = (): ((source: ReadableSource) => {
  key: string;
  label: string;
}) => {
  const { t } = useLingui();
  return (source) => {
    switch (source.kind) {
      case "args": {
        return { key: "args", label: t`What it started with` };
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
      case "item": {
        return { key: "item", label: t`This loop` };
      }
      case "error": {
        return { key: "error", label: t`The failure caught` };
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

/**
 * `+ Insert data` for the field `label` names, opening what it may read
 * (`readables`): none while there is nothing to read. Out of use while
 * the draft is `locked`. `field` is the control focus goes back to once
 * a choice is written into it.
 */
export const InsertData = ({
  readables,
  label,
  locked,
  field,
  onPick,
}: {
  readables: readonly Readable[];
  label: string;
  locked: boolean;
  field: () => HTMLElement | null;
  onPick: (readable: Readable) => void;
}) => {
  const { t } = useLingui();
  const sourceOf = useSourceWords();
  const [wanted, setWanted] = useState(false);
  // Where focus goes as it closes: the field, once something is picked.
  const [back, setBack] = useState<HTMLElement | null>(null);
  const open = wanted && !locked;
  if (readables.length === 0) {
    return null;
  }
  const groups = new Map<
    string,
    {
      label: string;
      items: {
        value: string;
        label: string;
        description: string;
        keywords: string[];
      }[];
    }
  >();
  for (const [index, readable] of readables.entries()) {
    const source = sourceOf(readable.source);
    const group = groups.get(source.key) ?? { label: source.label, items: [] };
    let name = readable.name ?? t`Its whole result`;
    if (readable.source.kind === "item") {
      name = t`The item`;
    } else if (readable.source.kind === "error") {
      name = t`What went wrong`;
    }
    group.items.push({
      value: String(index),
      label: name,
      description: readable.expression,
      keywords: [readable.expression, source.label],
    });
    groups.set(source.key, group);
  }
  const items: CommandItems = [...groups.values()].map((group) => ({
    type: "group",
    ...group,
  }));
  return (
    <Popover
      onOpenChange={(next: boolean) => {
        setWanted(next);
        if (next) {
          setBack(null);
        }
      }}
      open={open}
    >
      <PopoverTrigger asChild>
        <Button
          aria-label={t`Insert data into ${label}`}
          disabled={locked}
          size="xs"
          variant="ghost"
        >
          <Icon icon={PlusIcon} />
          {t`Insert data`}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        finalFocus={back ?? "trigger"}
        style={styles.picker}
      >
        <Command
          items={items}
          onAction={(value) => {
            setBack(field());
            setWanted(false);
            const picked = readables[Number(value)];
            if (picked !== undefined) {
              onPick(picked);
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
