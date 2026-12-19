import { homeBriefLimits } from "@grasp-os/shared/home-preferences";
import { placeholderRegex } from "@grasp-os/shared/home-skills";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { prose } from "./home-mail-styles.ts";
import { staysIn } from "./home-rewrite-strip.tsx";
import type { Rewriting } from "./use-home-rewrite.ts";

// The words of a reply, always a field: a press anywhere in them starts
// writing, with no mode to enter or leave. Each gap in [brackets] is lit in
// the copy behind it, and a press or Tab picks it whole, to type over.

const styles = stylex.create({
  // The field and a hidden copy of its words share one cell, so the field
  // is always as tall as what is written in it, and the copy can light up
  // a part of it.
  words: { display: "grid", minWidth: 0 },
  text: {
    gridArea: "1 / 1",
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    minHeight: "4.5rem",
    paddingBlockStart: space["3"],
    paddingBlockEnd: space["2"],
    paddingInline: space["4"],
    borderWidth: 0,
    color: colors.foreground,
  },
  copy: { color: "transparent", pointerEvents: "none" },
  lit: {
    color: "transparent",
    borderRadius: radius.xs,
    boxDecorationBreak: "clone",
  },
  picked: { backgroundColor: colors.inputSelection },
  placed: {
    backgroundColor: `color-mix(in oklab, ${colors.mint} 28%, transparent)`,
  },
  gap: {
    color: "transparent",
    backgroundColor: colors.infoSubtle,
    borderRadius: radius.xs,
    boxDecorationBreak: "clone",
  },
  field: {
    resize: "none",
    overflow: "hidden",
    backgroundColor: "transparent",
    caretColor: colors.pine,
    "::placeholder": { color: colors.mutedForeground, opacity: 1 },
    outlineOffset: `calc(-1 * ${size.ringWidth})`,
    outlineWidth: size.ringWidth,
    outlineColor: colors.ring,
    outlineStyle: {
      default: "none",
      ":focus-visible:not([data-focus-pointer])": "solid",
    },
    borderRadius: radius.sm,
    cornerShape: radius.shape,
  },
});

interface Gap {
  start: number;
  end: number;
}

const selectGap = (box: HTMLTextAreaElement, { start, end }: Gap) => {
  box.setSelectionRange(start, end);
};

export const HomeReplyEditor = ({
  rewriting,
  disabled,
  onSend,
  onTouch,
}: {
  rewriting: Rewriting;
  disabled: boolean;
  /** ⌘ or Ctrl and Enter. */
  onSend: () => void;
  /** The field took focus. */
  onTouch: () => void;
}) => {
  const { t } = useLingui();
  const { field, text, picked, placed } = rewriting;
  const lit = picked ?? placed;
  const gaps = [
    ...text.matchAll(new RegExp(placeholderRegex.source, "gu")),
  ].map(({ index, 0: words }) => ({ start: index, end: index + words.length }));
  // Clip the gaps to each slice, even when a selection ends inside one.
  const marked = (start: number, end: number) => {
    const parts: ReactNode[] = [];
    let from = start;
    for (const gap of gaps) {
      if (gap.end <= start || gap.start >= end) {
        continue;
      }
      const left = Math.max(start, gap.start);
      const right = Math.min(end, gap.end);
      parts.push(
        text.slice(from, left),
        <mark key={left} {...stylex.props(styles.gap)}>
          {text.slice(left, right)}
        </mark>
      );
      from = right;
    }
    parts.push(text.slice(from, end));
    return parts;
  };
  const room = [styles.text, prose.text, prose.field];
  return (
    <div {...stylex.props(styles.words)}>
      <p aria-hidden="true" {...stylex.props(room, styles.copy)}>
        {lit === undefined ? (
          marked(0, text.length)
        ) : (
          <>
            {marked(0, lit.start)}
            <span
              {...stylex.props(
                styles.lit,
                picked === undefined ? styles.placed : styles.picked
              )}
            >
              {marked(lit.start, lit.end)}
            </span>
            {marked(lit.end, text.length)}
          </>
        )}
        {"\u200B"}
      </p>
      <textarea
        aria-label={t`Your reply`}
        // A disabled textarea loses focus as soon as the card gets busy.
        aria-disabled={disabled}
        readOnly={disabled}
        tabIndex={disabled ? -1 : undefined}
        ref={field}
        onBlur={(event) => {
          if (staysIn(event)) {
            rewriting.hold();
          } else {
            rewriting.close();
          }
        }}
        maxLength={homeBriefLimits.maxReplyLength}
        onChange={({ currentTarget }) => {
          rewriting.write(currentTarget.value);
        }}
        onClick={({ currentTarget: box }) => {
          const at = box.selectionStart;
          if (!disabled && at === box.selectionEnd) {
            const gap = gaps.find(({ start, end }) => start <= at && at < end);
            if (gap) {
              selectGap(box, gap);
            }
          }
        }}
        onFocus={onTouch}
        onKeyDown={(event) => {
          // A key that writes an accent or a character of another script is
          // the keyboard's own, never a shortcut.
          if (disabled || event.nativeEvent.isComposing) {
            return;
          }
          if (event.key === "Escape" && picked !== undefined) {
            event.stopPropagation();
            rewriting.drop();
            return;
          }
          if (
            event.key.toLowerCase() === "z" &&
            (event.metaKey || event.ctrlKey)
          ) {
            event.preventDefault();
            if (event.shiftKey) {
              rewriting.redo();
            } else {
              rewriting.undo();
            }
            return;
          }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            onSend();
            return;
          }
          if (
            event.key !== "Tab" ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey
          ) {
            return;
          }
          const box = event.currentTarget;
          const gap = event.shiftKey
            ? gaps.findLast(({ end }) => end <= box.selectionStart)
            : gaps.find(({ start }) => start >= box.selectionEnd);
          if (gap) {
            event.preventDefault();
            selectGap(box, gap);
          }
        }}
        placeholder={t`Write your message`}
        rows={1}
        value={text}
        {...stylex.props(room, styles.field)}
      />
    </div>
  );
};
