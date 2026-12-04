import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { useState } from "react";

// A small choice for a property row in the node studio (concept/workflow-
// nodes only): Damsko's Select with its items, holding what is picked.

/** One option: the value kept, the words shown. */
export interface ChoiceItem {
  value: string;
  label: string;
}

/** A Select that keeps its own pick, for a row whose value is a choice. */
export const Choice = ({
  label,
  items,
  start,
  onPick,
}: {
  /** What it picks, for a screen reader: the row's label. */
  label: string;
  items: readonly ChoiceItem[];
  start: string;
  /** Told what is picked, when the panel shows it elsewhere too. */
  onPick?: (value: string) => void;
}) => {
  const [value, setValue] = useState(start);
  return (
    <Select
      items={[...items]}
      onValueChange={(next) => {
        if (next !== null) {
          setValue(next);
          onPick?.(next);
        }
      }}
      value={value}
    >
      <SelectTrigger aria-label={label} size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent />
    </Select>
  );
};
