import { homeBriefLimits } from "@grasp-os/shared/home-preferences";
import { placeholderRegex } from "@grasp-os/shared/home-skills";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";

const styles = stylex.create({
  draft: {
    margin: 0,
    minWidth: 0,
    borderWidth: 0,
    display: "flex",
    flexDirection: "column",
    paddingBlockStart: space["4"],
    paddingBlockEnd: space["2"],
    paddingInline: space["4"],
    gap: space["2"],
    backgroundColor: `color-mix(in oklab, ${colors.success} 9%, ${colors.card})`,
    borderRadius: radius.lg,
  },
  copy: { alignSelf: "flex-end", marginInlineEnd: `calc(-1 * ${space["2"]})` },
  letter: {
    position: "relative",
    minWidth: 0,
  },
  text: {
    display: "block",
    boxSizing: "border-box",
    width: "100%",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    hyphens: "none",
    fontFamily: font.sans,
    fontSize: {
      default: font.textSm,
      [media.maxSmOrCoarse]: size.inputTextTouch,
    },
    fontWeight: font.weightNormal,
    lineHeight: font.textBaseLine,
    letterSpacing: "normal",
    color: colors.foreground,
  },
  mirror: {
    color: "transparent",
    pointerEvents: "none",
    userSelect: "none",
  },
  editor: {
    position: "absolute",
    inset: 0,
    height: "100%",
    resize: "none",
    overflow: "hidden",
    backgroundColor: "transparent",
    outlineOffset: space["2"],
    outlineColor: colors.ring,
    outlineWidth: size.hairline,
    outlineStyle: { default: "none", ":focus": "solid" },
    borderRadius: radius.sm,
  },
  gap: {
    backgroundColor: colors.infoSubtle,
    color: "inherit",
    borderRadius: radius.xs,
  },
  pick: {
    display: "inline",
    borderWidth: 0,
    margin: 0,
    padding: 0,
    backgroundColor: "transparent",
    color: colors.info,
    fontFamily: "inherit",
    fontSize: "inherit",
    fontWeight: font.weightMedium,
    lineHeight: "inherit",
    cursor: "pointer",
  },
});

interface Gap {
  start: number;
  end: number;
}

const selectGap = (box: HTMLTextAreaElement, { start, end }: Gap) => {
  box.focus();
  box.setSelectionRange(start, end);
};

// The marks size the editor as it grows. The native textarea above them owns
// all visible text, selection, undo, paste and composition while editing.
export const HomeReplyEditor = ({
  text: body,
  editing,
  disabled,
  onEdit,
  onChange,
}: {
  text: string;
  editing: boolean;
  disabled: boolean;
  onEdit: () => void;
  onChange: (words: string) => void;
}) => {
  const { t } = useLingui();
  // Selection offsets in a textarea count CRLF as a single newline.
  const text = body.replaceAll(/\r\n?/gu, "\n");
  const editor = useRef<HTMLTextAreaElement>(null);
  const picked = useRef<Gap | null>(null);
  useLayoutEffect(() => {
    if (editing && editor.current && picked.current) {
      selectGap(editor.current, picked.current);
      picked.current = null;
    }
  }, [editing]);
  const parts: ReactNode[] = [];
  const gaps: Gap[] = [];
  let from = 0;
  for (const { 0: words, index } of text.matchAll(
    new RegExp(placeholderRegex.source, "gu")
  )) {
    const gap = { start: index, end: index + words.length };
    gaps.push(gap);
    parts.push(
      text.slice(from, index),
      <mark key={index} {...stylex.props(styles.gap)}>
        {editing ? (
          words
        ) : (
          <button
            type="button"
            disabled={disabled}
            {...stylex.props(styles.pick, focusRingText)}
            onClick={() => {
              picked.current = gap;
              onEdit();
            }}
          >
            {words}
          </button>
        )}
      </mark>
    );
    from = gap.end;
  }
  return (
    <fieldset aria-label={t`Your reply`} {...stylex.props(styles.draft)}>
      <div {...stylex.props(styles.letter)}>
        <p
          aria-hidden={editing}
          {...stylex.props(styles.text, editing && styles.mirror)}
        >
          {parts}
          {text.slice(from)}
          {editing ? "\u200B" : null}
        </p>
        {editing ? (
          <textarea
            {...stylex.props(styles.text, styles.editor)}
            ref={editor}
            aria-label={t`Your reply`}
            disabled={disabled}
            maxLength={homeBriefLimits.maxReplyLength}
            value={text}
            onChange={({ currentTarget }) => {
              onChange(currentTarget.value);
            }}
            onClick={({ currentTarget: box }) => {
              const at = box.selectionStart;
              if (at === box.selectionEnd) {
                const gap = gaps.find(
                  ({ start, end }) => start <= at && at < end
                );
                if (gap) {
                  selectGap(box, gap);
                }
              }
            }}
            onKeyDown={(event) => {
              if (
                event.key !== "Tab" ||
                event.nativeEvent.isComposing ||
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
          />
        ) : null}
      </div>
      <CopyButton
        style={styles.copy}
        value={body}
        disabled={body.trim() === ""}
      />
    </fieldset>
  );
};
