import { toast } from "@grasp-os/ui/components/toast";
import { useI18n } from "@grasp-os/ui/lib/i18n";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import {
  colors,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { announce, renamed } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";

// A name at the head of a page or a panel, renamed where it stands, as a
// row of the sidebar is: a double-click, F2 or Enter on it (or a menu's
// Rename, through `editing`) puts a field in its place, in the name's own
// type, its words chosen. Enter or leaving the field saves; Escape keeps
// the name. One press does nothing, so a name may be what its window is
// dragged by too. While it saves the field is read only; where that fails
// a toast says so, and the field stays with the words typed.

const styles = stylex.create({
  name: {
    display: "block",
    minWidth: 0,
    maxWidth: "100%",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    letterSpacing: "inherit",
    textAlign: "start",
    cursor: "text",
  },
  // Its words stand exactly where the name's did: the ground round them
  // is drawn outside the box, and takes no room.
  field: {
    boxSizing: "border-box",
    minWidth: space["16"],
    maxWidth: "100%",
    fieldSizing: "content",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: `calc(${radius.sm} / 2)`,
    outlineStyle: { default: "none", [media.forcedColors]: "solid" },
    outlineWidth: { default: 0, [media.forcedColors]: "2px" },
    outlineColor: {
      default: "transparent",
      [media.forcedColors]: "Highlight",
    },
    outlineOffset: { default: 0, [media.forcedColors]: "2px" },
    backgroundColor: colors.accent,
    boxShadow: `0 0 0 ${space["1"]} ${colors.accent}`,
    color: "inherit",
    font: "inherit",
    letterSpacing: "inherit",
  },
  saving: { opacity: size.opacityDisabled },
});

/** The field in the name's place: focused, its words chosen, as it opens. */
const TitleField = ({
  value,
  onRename,
  maxLength,
  errorText,
  onClose,
}: {
  value: string;
  onRename: (name: string) => unknown;
  maxLength: number | undefined;
  errorText: string | undefined;
  onClose: (focused: boolean) => void;
}) => {
  const words = useI18n();
  const field = useRef<HTMLInputElement>(null);
  // Freeze the draft on open so live server title updates never collapse the selection.
  const [typed, setTyped] = useState(value);
  const [saving, setSaving] = useState(false);
  // Enter, and then leaving the field, are one save.
  const busy = useRef(false);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const close = () => {
    busy.current = true;
    onClose(document.activeElement === field.current);
  };
  const save = async () => {
    if (busy.current) {
      return;
    }
    const next = renamed(typed, value);
    if (next === undefined) {
      close();
      return;
    }
    busy.current = true;
    setSaving(true);
    try {
      await onRename(next);
    } catch {
      busy.current = false;
      setSaving(false);
      toast.error(errorText ?? words.inlineEdit.error);
      return;
    }
    announce(words.inlineEdit.saved(next));
    close();
  };
  const press = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing) {
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      void save();
    } else if (event.key === "Escape") {
      // It ends the rename alone, never what the name is the head of.
      event.preventDefault();
      event.stopPropagation();
      if (!busy.current) {
        close();
      }
    }
  });
  // On the field itself, ahead of the panel round it, which Escape closes
  // where it lies over the page (panels.tsx `holdFocus`).
  useEffect(() => {
    const input = field.current;
    input?.addEventListener("keydown", press);
    return () => {
      input?.removeEventListener("keydown", press);
    };
  }, []);
  return (
    <input
      aria-busy={saving ? true : undefined}
      aria-label={words.appShell.rename}
      data-slot="title-field"
      maxLength={maxLength}
      onBlur={() => {
        void save();
      }}
      onChange={(event) => {
        setTyped(event.currentTarget.value);
      }}
      readOnly={saving}
      ref={field}
      type="text"
      value={typed}
      {...stylex.props(styles.field, saving && styles.saving)}
    />
  );
};

/** A name renamed where it stands; `children` draws it at rest. */
export const TitleEdit = ({
  value,
  onRename,
  maxLength,
  errorText,
  editing,
  onEditingChange,
  children,
}: {
  value: string;
  /** Takes the new name, trimmed and never the same; the field waits for it, and stays where it rejects. */
  onRename: (name: string) => unknown;
  maxLength?: number;
  /** Said where the rename fails. */
  errorText?: string;
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
  children: ReactNode;
}) => {
  const words = useI18n();
  const name = useRef<HTMLButtonElement>(null);
  const hint = useId();
  const open = () => {
    onEditingChange(true);
  };
  return editing ? (
    <TitleField
      errorText={errorText}
      maxLength={maxLength}
      onClose={(focused) => {
        // The name is drawn again before it takes the focus back; focus the
        // person has put elsewhere stays there.
        flushSync(() => {
          onEditingChange(false);
        });
        if (focused) {
          name.current?.focus();
        }
      }}
      onRename={onRename}
      value={value}
    />
  ) : (
    <>
      <button
        aria-describedby={hint}
        data-slot="title-edit"
        onClick={({ detail }) => {
          // Enter, Space or a screen reader's press, which counts no clicks.
          if (detail === 0) {
            open();
          }
        }}
        onDoubleClick={open}
        onKeyDown={(event) => {
          if (event.key === "F2") {
            event.preventDefault();
            open();
          }
        }}
        ref={name}
        type="button"
        {...stylex.props(styles.name, focusRingText)}
      >
        {children}
      </button>
      <span hidden id={hint}>
        {words.appShell.renameHint}
      </span>
    </>
  );
};
