import { turnAnswerMax } from "@grasp-os/shared/interview-turn";
import { Button } from "@grasp-os/ui/components/button";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";

const styles = stylex.create({
  // One width however little is typed, so his cloud stands still meanwhile.
  form: {
    position: "relative",
    display: "flex",
    // On a phone the words have the whole width, and Send its own row.
    flexDirection: { default: "column", [media.sm]: "row" },
    alignItems: "flex-end",
    gap: space["2"],
    boxSizing: "border-box",
    width: "20rem",
    maxWidth: "100%",
    marginBlockStart: space["2"],
    paddingBlockStart: space["2"],
    borderBlockStartStyle: "solid",
    borderBlockStartWidth: size.hairline,
    borderBlockStartColor: colors.border,
  },
  field: {
    flexGrow: 1,
    minWidth: 0,
    width: { default: "100%", [media.sm]: "auto" },
    boxSizing: "border-box",
    marginInline: 0,
    marginBlock: "2px",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.foreground,
    caretColor: colors.foreground,
    fontFamily: font.sans,
    // Any smaller and a phone zooms in on it.
    fontSize: { default: "16px", [media.sm]: font.textSm },
    lineHeight: font.textBaseLine,
    resize: "none",
    outline: { default: "none", [media.forcedColors]: "1px solid CanvasText" },
    fieldSizing: "content",
    maxHeight: `calc(4 * ${font.textBaseLine})`,
    overflowY: "auto",
  },
});

/**
 * What they want changed in the summary, typed in his cloud right under his question: a line to
 * write on, as in a card, and nothing to talk with.
 */
export const ChangeField = ({
  onSend,
  onTyping,
}: {
  onSend: (text: string) => void;
  /** They are typing: he waits for it. */
  onTyping: () => void;
}) => {
  const { t } = useLingui();
  const [draft, setDraft] = useState("");
  // The same, read and set at once: Enter and a click in one tick send once.
  const unsent = useRef("");
  const field = useRef<HTMLTextAreaElement>(null);
  const write = (text: string) => {
    unsent.current = text;
    setDraft(text);
  };
  const send = () => {
    const text = unsent.current.trim();
    if (text !== "") {
      write("");
      field.current?.focus();
      onSend(text);
    }
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
      {...stylex.props(styles.form)}
    >
      <textarea
        ref={field}
        aria-label={t({
          message: "Your answer",
          context: "the person interviewed",
        })}
        autoFocus
        enterKeyHint="send"
        maxLength={turnAnswerMax}
        onChange={(event) => {
          const text = event.currentTarget.value;
          write(text);
          if (text.trim() !== "") {
            onTyping();
          }
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            send();
          }
        }}
        placeholder={t`Type your answer…`}
        rows={1}
        value={draft}
        {...stylex.props(styles.field)}
      />
      {draft.trim() === "" ? null : (
        <Button size="xs" type="submit" variant="outline">
          {t`Send`}
        </Button>
      )}
    </form>
  );
};
