import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { Button } from "@grasp-os/ui/components/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandList,
} from "@grasp-os/ui/components/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

// Find a step, beside the canvas's zoom: every step in the order the
// workflow reads, searched by its name, where it stands and what it says.
// Picking one opens it as pressing its card does, wherever that is.

/** The canvas's foot (canvas-tools.tsx) with room for the button's words beside Undo, Redo and its zoom, whatever the language. */
const ROOMY_FOOT = "@container canvas-foot (width >= 36rem)";

const styles = stylex.create({
  list: { width: "min(320px, calc(100vw - 2rem))" },
  words: { display: { default: "none", [ROOMY_FOOT]: "inline" } },
});

/** A step as the list says it. */
export interface FoundStep {
  /** What it is opened by: its ID, or a choice's first path (`firstPathOf`). */
  id: string;
  task: DiagramTask;
  name: string;
  icon: IconData;
  /** The way it is on, else what it does: tells two of one name apart. */
  where: string;
  /** What it does, to search by. */
  line: string;
}

export const FindStep = ({
  steps,
  onStep,
  focusOn,
}: {
  steps: readonly FoundStep[];
  onStep: (task: DiagramTask, id: string) => void;
  /** What takes focus once a step is open. */
  focusOn: (found: FoundStep) => HTMLElement | null;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<FoundStep | null>(null);
  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setPicked(null);
        }
      }}
      open={open}
    >
      <PopoverTrigger asChild>
        <Button aria-label={t`Find a step`} size="sm" variant="ghost">
          <Icon icon={SearchIcon} />
          <span {...stylex.props(styles.words)}>{t`Find a step`}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        finalFocus={picked === null ? "trigger" : () => focusOn(picked)}
        side="top"
        style={styles.list}
      >
        <Command
          items={steps.map(({ name, icon, where, line }, index) => ({
            value: String(index),
            label: name,
            icon,
            description: where,
            keywords: [line],
          }))}
          onAction={(value) => {
            const found = steps[Number(value)];
            if (found !== undefined) {
              setPicked(found);
              setOpen(false);
              onStep(found.task, found.id);
            }
          }}
        >
          <CommandInput
            aria-label={t`Find a step`}
            placeholder={t`Find a step`}
          />
          <CommandEmpty>{t`No step matches.`}</CommandEmpty>
          <CommandList />
        </Command>
      </PopoverContent>
    </Popover>
  );
};
