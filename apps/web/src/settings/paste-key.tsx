import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { SecretInput } from "@grasp-os/ui/components/input";
import { colors, font } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ClipboardEvent, ReactNode } from "react";

// A provider's key, pasted once: the paste is the press. Wherever a key is
// pasted (a provider's Manage, Add a provider, the first provider, the
// setup's AI step), its form is sent as the paste lands, so the key is
// checked and saved at once, with no Connect, Test or Replace to find.

/**
 * Sends the form of the key field a paste landed in, once the field holds
 * it: on the element round a key's form (`onPaste`). Only a key's field
 * (`data-agent-secret`, as SecretInput and the add sheet's key mark it),
 * never a name or an address beside it.
 */
export const submitOnPaste = (event: ClipboardEvent<HTMLElement>): void => {
  const field = event.target;
  // The mark is read by its value: happy-dom's `dataset` reports no own
  // properties, so `Object.hasOwn` on it finds nothing under test.
  if (
    !(field instanceof HTMLInputElement) ||
    field.dataset.agentSecret === undefined ||
    field.readOnly ||
    event.clipboardData.getData("text").trim() === ""
  ) {
    return;
  }
  // After the field and its page have taken the paste.
  setTimeout(() => {
    field.form?.requestSubmit();
  }, 0);
};

const styles = stylex.create({
  line: {
    display: "block",
    margin: 0,
    minHeight: font.textSmLine,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  worked: { color: colors.success },
  failed: { color: colors.destructive },
});

type Phase =
  | { is: "idle" }
  | { is: "checking" }
  | { is: "worked"; words: string }
  | { is: "failed"; reason: string };

/**
 * One key field that checks and saves what is pasted in it, or typed and
 * sent with Enter: `check` checks and saves it and resolves with what to
 * say (Key accepted and saved.), or throws with what to do next, said whole. Under
 * the field, how it goes, on one line kept at all times so nothing under
 * it moves; a key that didn't work is cleared and the field keeps the
 * focus for the next. `onWorked` runs a beat after it worked, with the
 * field read only until then, at once where there are no words to read, and
 * not at all once the field is gone.
 */
export const PasteKey = ({
  label,
  placeholder,
  description,
  check,
  onWorked,
}: {
  label: ReactNode;
  placeholder?: string | undefined;
  /** Under the field: what else to know about pasting here. */
  description?: ReactNode;
  check: (key: string) => Promise<string>;
  onWorked?: () => void;
}) => {
  const { t } = useLingui();
  const [key, setKey] = useState("");
  const [phase, setPhase] = useState<Phase>({ is: "idle" });
  const field = useRef<HTMLInputElement>(null);
  // Gone with its dialog, a `onWorked` still to come must not shut the next.
  const shown = useRef(true);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Set as a send starts: two can come before the next render.
  const sending = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      clearTimeout(later.current);
    };
  }, []);
  const send = async (): Promise<void> => {
    const given = key.trim();
    if (given === "" || sending.current) {
      return;
    }
    sending.current = true;
    setPhase({ is: "checking" });
    try {
      const words = await check(given);
      setKey("");
      setPhase({ is: "worked", words });
      if (onWorked !== undefined && shown.current) {
        later.current = setTimeout(onWorked, words === "" ? 0 : 900);
      }
    } catch (error) {
      // A key that didn't work isn't kept in the field: the next goes in.
      setKey("");
      setPhase({
        is: "failed",
        reason:
          error instanceof Error && error.message !== ""
            ? error.message
            : t`The provider gave no reason.`,
      });
      requestAnimationFrame(() => {
        field.current?.focus();
      });
    }
    sending.current = false;
  };
  const reason = phase.is === "failed" ? phase.reason : "";
  return (
    <Form
      aria-label={t`Key`}
      onPaste={submitOnPaste}
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <Field>
        <FieldLabel>{label}</FieldLabel>
        <SecretInput
          ref={field}
          placeholder={placeholder}
          readOnly={
            phase.is === "checking" ||
            (phase.is === "worked" && onWorked !== undefined)
          }
          value={key}
          onValueChange={(value: string) => {
            setKey(value);
            if (phase.is === "failed") {
              setPhase({ is: "idle" });
            }
          }}
        />
        {description === undefined ? null : (
          <FieldDescription>{description}</FieldDescription>
        )}
      </Field>
      <output
        {...stylex.props(
          styles.line,
          phase.is === "worked" && styles.worked,
          phase.is === "failed" && styles.failed
        )}
      >
        {phase.is === "checking" ? t`Checking the key…` : null}
        {phase.is === "worked" ? phase.words : null}
        {phase.is === "failed" ? reason : null}
      </output>
    </Form>
  );
};
