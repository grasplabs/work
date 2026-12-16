import { recipientEmailSchema } from "@grasp-os/shared/held-edits";
import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { focusField, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  space,
  radius,
  media,
  size,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useRef } from "react";
import { flushSync } from "react-dom";

const styles = stylex.create({
  people: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    listStyleType: "none",
    margin: 0,
    padding: 0,
    columnGap: space["1"],
    rowGap: space["1"],
  },
  person: {
    display: "flex",
    alignItems: "center",
    minWidth: 0,
    gap: space["1"],
    boxSizing: "border-box",
    minHeight: size.chip,
    borderRadius: `calc(${size.chip} / 2)`,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.card,
    paddingInlineStart: `calc(${space["1"]} - ${size.hairline})`,
    paddingInlineEnd: space["2"],
    overflowWrap: "anywhere",
    hyphens: "none",
  },

  editable: { paddingInlineEnd: 0 },
  initial: { width: size.badgeHeightSm, height: size.badgeHeightSm },
  remove: { width: size.chip, minHeight: size.chip, height: size.chip },
  entry: { display: "flex", flex: "1 1 9rem", minWidth: 0 },
  input: {
    width: "100%",
    minWidth: 0,
    color: colors.foreground,
    fontFamily: "inherit",
    fontSize: {
      default: "inherit",
      [media.pointerCoarse]: size.inputTextTouch,
    },
    lineHeight: "inherit",
    backgroundColor: "transparent",
    borderWidth: 0,
    borderRadius: radius.md,
    boxSizing: "border-box",
    minHeight: size.chip,
    paddingInline: space["1"],
    paddingBlock: 0,
    "::placeholder": { color: colors.mutedForeground },
  },
});

export interface Recipients {
  emails: string[];
  query: string;
  limit: number;
  change: (emails: string[], query: string) => void;
}

// Keep uncommitted input visible and block Send until the person adds
// that address or clears it. A click on Send must never drop a recipient.
export type RecipientEditor =
  | (Recipients & {
      hint: string | undefined;
      invalidId: string | undefined;
      add: () => void;
    })
  | undefined;

export const useRecipients = (
  field: Recipients | undefined
): RecipientEditor => {
  const { t } = useLingui();
  const id = useId();
  if (field === undefined) {
    return undefined;
  }
  const { emails, query, change } = field;
  const address = query.trim();
  let hint: string | undefined;
  let valid = false;
  if (address === "") {
    if (emails.length === 0) {
      hint = t`Add at least one recipient.`;
    }
  } else if (!recipientEmailSchema.safeParse(address).success) {
    hint = t`Enter a valid email address.`;
  } else if (
    emails.some((email) => email.toLowerCase() === address.toLowerCase())
  ) {
    hint = t`This recipient is already on the list.`;
  } else {
    valid = true;
    hint = t`Press Enter to add this recipient.`;
  }
  return {
    ...field,
    hint,
    invalidId: hint === undefined ? undefined : id,
    add: () => {
      if (valid && emails.length < field.limit) {
        change([...emails, address], "");
      }
    },
  };
};

export const People = ({
  people,
  editor,
}: {
  people: readonly string[];
  editor: RecipientEditor;
}) => {
  const { t } = useLingui();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <ul {...stylex.props(styles.people)}>
        {people.map((person, index) => (
          // Addresses can repeat. Keep punctuation for plain text and assistive technology.
          <li
            key={index}
            {...stylex.props(
              styles.person,
              editor !== undefined && styles.editable
            )}
          >
            <Avatar decorative name={person} size="2xs" style={styles.initial}>
              <AvatarFallback />
            </Avatar>
            <bdi>{person}</bdi>
            {index === people.length - 1 ? null : (
              <span {...stylex.props(visuallyHidden)}>{", "}</span>
            )}
            {editor === undefined ? null : (
              <Button
                size="icon-xs"
                style={styles.remove}
                variant="ghost"
                aria-label={t`Remove ${person}`}
                onClick={() => {
                  // At the limit removing a chip also mounts the input.
                  flushSync(() => {
                    editor.change(
                      people.filter((_, i) => i !== index),
                      editor.query
                    );
                  });
                  input.current?.focus();
                }}
              >
                <Icon icon={XIcon} />
              </Button>
            )}
          </li>
        ))}
        {editor !== undefined && people.length < editor.limit ? (
          <li role="presentation" {...stylex.props(styles.entry)}>
            <input
              ref={input}
              aria-label={t`Add recipient`}
              aria-describedby={editor.invalidId}
              placeholder={t`Add recipient`}
              autoComplete="off"
              inputMode="email"
              type="text"
              value={editor.query}
              onChange={(event) => {
                editor.change(editor.emails, event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (
                  !event.nativeEvent.isComposing &&
                  (event.key === "Enter" || event.key === ",")
                ) {
                  event.preventDefault();
                  event.stopPropagation();
                  editor.add();
                }
              }}
              {...stylex.props(styles.input, focusField.default)}
            />
          </li>
        ) : null}
      </ul>
      {editor?.hint === undefined ? null : (
        <Text as="p" id={editor.invalidId} color="muted" size="xs">
          {editor.hint}
        </Text>
      )}
    </>
  );
};
