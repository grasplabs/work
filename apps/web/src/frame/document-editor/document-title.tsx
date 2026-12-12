import * as stylex from "@stylexjs/stylex";

import { aiStyles } from "./ai-styles.ts";

// A document's title at the head of its page (a source's, a skill's): the
// page's serif, as large as a title is, wrapping onto as many lines as it
// takes, never cut off at any length. Written in place where it may be
// (a field as tall as its words, one line to start); Enter goes on into
// the body, as a title has one paragraph. Read only, the same words as
// the page's heading. The field grows by its words' own copy, drawn unseen
// in the same cell of a grid (`data-value`), so it is as tall as they are
// in every browser, with no measuring.

/** The document's title (see the file's head). */
export const DocumentTitle = ({
  value,
  ariaLabel,
  placeholder,
  editable,
  autoFocus = false,
  disabled = false,
  readOnly = false,
  onChange,
  onBlur,
  onEnter,
}: {
  value: string;
  /** The field's name ("Title", "Skill name"). */
  ariaLabel: string;
  placeholder: string;
  /** A field to write it in; else the page's heading. */
  editable: boolean;
  /** The cursor in it as it opens: a new document's, started from its New. */
  autoFocus?: boolean;
  disabled?: boolean;
  /** Shown as a field that can't be changed now (a saved skill's name). */
  readOnly?: boolean;
  onChange?: (value: string) => void;
  onBlur?: () => void;
  /** Enter: on into the body. */
  onEnter?: () => void;
}) => {
  if (!editable) {
    return <h1 {...stylex.props(aiStyles.title)}>{value}</h1>;
  }
  return (
    <div data-value={value} {...stylex.props(aiStyles.titleGrows)}>
      <textarea
        aria-label={ariaLabel}
        autoFocus={autoFocus}
        disabled={disabled}
        onBlur={onBlur}
        onChange={(event) => {
          // A title is one paragraph: a line break pasted in is a space.
          onChange?.(event.target.value.replaceAll(/\s*\n\s*/gu, " "));
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onEnter?.();
          }
        }}
        placeholder={placeholder}
        readOnly={readOnly}
        rows={1}
        value={value}
        {...stylex.props(aiStyles.title, aiStyles.titleField)}
      />
    </div>
  );
};
