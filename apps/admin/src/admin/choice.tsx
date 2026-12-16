/**
 * One value from a short list: a field's box that says the choice made and
 * opens a menu of the others, each a radio item. Closed, it is drawn as
 * Damsko draws a field (Input's and Combobox's box, the chevron at its
 * end), so beside a Combobox it reads as one of a row of fields. For a
 * long list, or one worth searching, use Damsko's Combobox instead.
 *
 * Inside a Field, its FieldLabel points at the button, and the Field's
 * description and state reach it. With a `name`, a hidden input sends the
 * value with the form.
 */
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { useFieldControl } from "@grasp-os/ui/components/field";
import { ChevronDownIcon, Icon } from "@grasp-os/ui/lib/icons";
import { inputStyles, tapTarget } from "@grasp-os/ui/lib/styles";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

const styles = stylex.create({
  // Over the field's box (inputStyles): the words at its start, the
  // chevron at its end, a pointer over it, as Damsko's Select draws its
  // closed control.
  trigger: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    paddingInlineStart: space["3"],
    paddingInlineEnd: space["2"],
    cursor: "pointer",
    userSelect: "none",
    touchAction: "manipulation",
  },
  // The choice's words take the row. A long one wraps rather than being cut.
  words: { flexGrow: 1, minWidth: 0, textAlign: "start" },
  chevron: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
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
  style?: LayoutStyle;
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
  size?: "sm" | "default" | "lg";
  /** The button's id, for a label outside a Field (`htmlFor`). */
  id?: string;
  /** Drawn as a wrong field; the Field's error says why. */
  "aria-invalid"?: boolean;
}

export const Choice = ({
  label,
  style,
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
  const wrong = invalid ?? field?.["aria-invalid"];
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
          <button
            type="button"
            id={id ?? field?.id}
            aria-describedby={field?.["aria-describedby"]}
            disabled={off}
            {...stylex.props(
              inputStyles.control,
              inputStyles[size],
              styles.trigger,
              off ? inputStyles.disabled : inputStyles.enabled,
              wrong === true && inputStyles.invalid,
              style
            )}
          >
            <span aria-hidden="true" {...stylex.props(tapTarget)} />
            <span {...stylex.props(styles.words)}>{chosen?.label}</span>
            <span aria-hidden="true" {...stylex.props(styles.chevron)}>
              <Icon icon={ChevronDownIcon} />
            </span>
          </button>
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
