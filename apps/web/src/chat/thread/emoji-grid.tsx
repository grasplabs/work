import {
  focusField,
  focusRingInset,
  inputStyles,
} from "@grasp-os/ui/lib/styles";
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
import { EmojiPicker } from "frimousse";
import type {
  EmojiData,
  EmojiPickerListCategoryHeaderProps,
  EmojiPickerListEmojiProps,
} from "frimousse";

import { useMediaQuery } from "../../hooks/use-media-query.ts";
import { Glyph } from "./reactions.tsx";

// Every emoji, to react with one that isn't at hand: frimousse's unstyled
// picker, a search over a grid that draws only the rows in view and moves
// with the arrow keys, in Damsko's look.

const styles = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    height: "18rem",
  },
  search: {
    flexShrink: 0,
    borderRadius: radius.full,
    minHeight: {
      default: size.controlDefault,
      [media.pointerCoarse]: size.tapTarget,
    },
    paddingInline: space["3"],
  },
  viewport: { flexGrow: 1, minHeight: 0, outline: "none" },
  empty: {
    display: "grid",
    placeItems: "center",
    height: "100%",
    color: colors.mutedForeground,
    fontSize: font.textSm,
  },
  header: {
    paddingBlock: space["1"],
    backgroundColor: colors.popover,
    color: colors.mutedForeground,
    fontSize: font.textXs,
    fontWeight: font.weightMedium,
  },
  emoji: {
    display: "grid",
    placeContent: "center",
    width: {
      default: size.controlDefault,
      [media.pointerCoarse]: size.tapTarget,
    },
    height: {
      default: size.controlDefault,
      [media.pointerCoarse]: size.tapTarget,
    },
    padding: 0,
    borderStyle: "none",
    borderRadius: radius.full,
    backgroundColor: {
      default: "transparent",
      ":is([data-active])": colors.accentHighlight,
    },
    cursor: "pointer",
  },
});

const Header = ({ category, ...props }: EmojiPickerListCategoryHeaderProps) => (
  <div {...props} {...stylex.props(styles.header)}>
    {category.label}
  </div>
);

const Emoji = ({ emoji, ...props }: EmojiPickerListEmojiProps) => (
  <button
    {...props}
    type="button"
    {...stylex.props(styles.emoji, focusRingInset)}
  >
    <Glyph emoji={emoji.emoji} />
  </button>
);

/** Every emoji of `data`, searched by name; `onPick` gets the one pressed. */
export const EmojiGrid = ({
  data,
  onPick,
}: {
  data: EmojiData;
  onPick: (emoji: string) => void;
}) => {
  const { t } = useLingui();
  // As many as fit across a phone, each as large as a finger needs.
  const coarse = useMediaQuery("(pointer: coarse)");
  return (
    <EmojiPicker.Root
      columns={coarse ? 7 : 8}
      locale={data.locale}
      onEmojiSelect={({ emoji }) => {
        onPick(emoji);
      }}
      resolveEmojiData={() => data}
      {...stylex.props(styles.root)}
    >
      <EmojiPicker.Search
        aria-label={t`Search emoji`}
        autoFocus
        placeholder={t`Search emoji`}
        {...stylex.props(
          inputStyles.control,
          inputStyles.enabled,
          focusField.default,
          styles.search
        )}
      />
      <EmojiPicker.Viewport {...stylex.props(styles.viewport)}>
        <EmojiPicker.Empty {...stylex.props(styles.empty)}>
          {t`No emoji found.`}
        </EmojiPicker.Empty>
        <EmojiPicker.List
          aria-label={t`Emoji`}
          components={{ CategoryHeader: Header, Emoji }}
        />
      </EmojiPicker.Viewport>
    </EmojiPicker.Root>
  );
};
