/**
 * One value from a short list: an outline Button that says the choice made
 * and opens a menu of the others, each a radio item. For a long list, or
 * one worth searching, use Damsko's Combobox instead.
 *
 * Inside a Field, its FieldLabel points at the button, and the Field's
 * description and state reach it. With a `name`, a hidden input sends the
 * value with the form.
 */
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { useFieldControl } from "@grasp-os/ui/components/field";
import { ChevronDownIcon, Icon } from "@grasp-os/ui/lib/icons";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

const styles = stylex.create({
  // As wide as its column, as the fields beside it are.
  trigger: { width: "100%" },
  // The choice's words take the row, at its start, the chevron at its end.
  // A long one wraps rather than being cut.
  words: { flexGrow: 1, minWidth: 0, textAlign: "start" },
  // The menu at least as wide as the button that opened it.
  panel: { minWidth: "var(--anchor-width)" },
});

/** One option of a Choice. */
export interface ChoiceItem {
  /** What the form sends and `onValueChange` hears. */
  readonly value: string;
  /** Its words, in the menu and on the button once chosen. */
  readonly label: string;
  /** Shown, but can't be chosen. */
  readonly disabled?: boolean;
}

export interface ChoiceProps {
  /** What is chosen ("Language"): the button's name, with the choice made. */
  label: string;
  items: readonly ChoiceItem[];
  /** The value, when the page holds it; pair it with `onValueChange`. */
  value?: string;
  /** The value at first, when the Choice holds it. Left out: the first item that can be chosen. */
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Sent with the form under this name. Inside a Field, the Field's `name` serves. */
  name?: string;
  disabled?: boolean;
  /** @default "default" */
  size?: "sm" | "default";
  /** The button's id, for a label outside a Field (`htmlFor`). */
  id?: string;
  "aria-invalid"?: boolean;
}

export const Choice = ({
  label,
  items,
  value,
  defaultValue,
  onValueChange,
  name,
  disabled = false,
  size = "default",
  id,
  "aria-invalid": invalid,
}: ChoiceProps) => {
  const field = useFieldControl();
  const [held, setHeld] = useState(
    () =>
      defaultValue ?? items.find((item) => item.disabled !== true)?.value ?? ""
  );
  const current = value ?? held;
  const chosen = items.find((item) => item.value === current);
  const off = disabled || field?.disabled === true;
  const sentAs = name ?? field?.name;
  const choose = (next: unknown) => {
    const item = items.find(
      (option) => option.value === next && option.disabled !== true
    );
    if (item === undefined || item.value === current) {
      return;
    }
    if (value === undefined) {
      setHeld(item.value);
    }
    onValueChange?.(item.value);
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          asChild
          disabled={off}
          aria-label={
            chosen === undefined ? label : `${label}: ${chosen.label}`
          }
        >
          <Button
            type="button"
            variant="outline"
            size={size}
            id={id ?? field?.id}
            aria-describedby={field?.["aria-describedby"]}
            aria-invalid={invalid ?? field?.["aria-invalid"]}
            disabled={off}
            style={styles.trigger}
          >
            <span {...stylex.props(styles.words)}>{chosen?.label}</span>
            <Icon icon={ChevronDownIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" style={styles.panel}>
          <DropdownMenuRadioGroup value={current} onValueChange={choose}>
            {items.map((item) => (
              <DropdownMenuRadioItem
                key={item.value}
                value={item.value}
                disabled={item.disabled}
                closeOnSelect
              >
                {item.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {sentAs === undefined ? null : (
        <input type="hidden" name={sentAs} value={current} disabled={off} />
      )}
    </>
  );
};
