import { CheckIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusWithin } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useSyncExternalStore } from "react";

import {
  accentIds,
  chooseAccent,
  onThemeChange,
  readAccent,
  readThemeId,
} from "../frame/theme.ts";
import type { AccentId } from "../frame/theme.ts";
import { SettingsGroup } from "./section.tsx";

// Settings › Appearance: the person's accent, the colour of what acts and
// what is chosen, over whichever theme they have (frame/theme.ts keeps it).
// One row of swatches, a group of radios: one tab stop, arrows to move. The
// whole page takes a colour as it is chosen, so the page is the preview.

const styles = stylex.create({
  swatches: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(5rem, 1fr))",
    gap: space["1"],
    minWidth: 0,
    maxWidth: size.formWidth,
  },
  swatch: {
    position: "relative",
    display: "grid",
    justifyItems: "center",
    gap: space["2"],
    minWidth: 0,
    paddingBlock: space["3"],
    paddingInline: space["1"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
    },
    cursor: "pointer",
    transitionProperty: "background-color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  // The radio itself, unseen over its swatch: it keeps the role, the keys and the press.
  native: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    margin: 0,
    opacity: 0,
    cursor: "pointer",
  },
  // A drop of the accent's own glass, as a button in it is drawn, in the tokens its element sets.
  dot: {
    display: "grid",
    placeItems: "center",
    width: space["8"],
    height: space["8"],
    borderRadius: radius.circle,
    backgroundColor: colors.primary,
    backgroundImage: colors.primaryLight,
    boxShadow: shadow.bevelInk,
    color: colors.primaryForeground,
    // A sample of a colour: it is the colour in forced colours too.
    forcedColorAdjust: "none",
  },
  // Round the chosen one, clear of it by a gap: the page's ink, so it reads on any accent.
  ring: {
    display: "grid",
    padding: size.ringOffsetMark,
    borderWidth: size.ringWidth,
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: radius.circle,
  },
  ringOn: {
    borderColor: {
      default: colors.foreground,
      [media.forcedColors]: "Highlight",
    },
  },
  name: {
    maxWidth: "100%",
    overflowWrap: "anywhere",
    textAlign: "center",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  nameOn: {
    color: colors.foreground,
    fontWeight: font.weightMedium,
  },
});

/** The person's accent, chosen by its colour. */
export const AccentSettings = ({ userId }: { userId: string }) => {
  const { t } = useLingui();
  const group = useId();
  // Read where they are kept, so a choice made in another tab shows here too.
  const chosen = useSyncExternalStore(onThemeChange, () => readAccent(userId));
  const theme = useSyncExternalStore(onThemeChange, () => readThemeId(userId));
  const names: Record<AccentId, string> = {
    default: t({ message: "Default", context: "an accent colour" }),
    emerald: t({ message: "Emerald", context: "an accent colour" }),
    cobalt: t({ message: "Cobalt", context: "an accent colour" }),
    violet: t({ message: "Violet", context: "an accent colour" }),
    amber: t({ message: "Amber", context: "an accent colour" }),
    rose: t({ message: "Rose", context: "an accent colour" }),
    graphite: t({ message: "Graphite", context: "an accent colour" }),
  };
  const title = t({
    message: "Accent",
    context: "the colour of buttons and selections",
  });
  return (
    <SettingsGroup
      description={t`The colour of buttons, selections and your messages. Default keeps the theme’s own.`}
      title={title}
    >
      <div
        aria-label={title}
        role="radiogroup"
        {...stylex.props(styles.swatches)}
      >
        {accentIds.map((accent) => {
          const on = accent === chosen;
          // Each drop is drawn in its own accent's tokens; the default's in
          // the theme's, restated here so the accent in use doesn't reach it.
          const tokens =
            accent === "default"
              ? { "data-theme": theme }
              : { "data-accent": accent };
          return (
            <label key={accent} {...stylex.props(styles.swatch, focusWithin)}>
              <input
                checked={on}
                name={group}
                onChange={() => {
                  chooseAccent(userId, accent);
                }}
                type="radio"
                value={accent}
                {...stylex.props(styles.native)}
              />
              <span
                aria-hidden="true"
                {...stylex.props(styles.ring, on && styles.ringOn)}
              >
                <span {...tokens} {...stylex.props(styles.dot)}>
                  {on ? <Icon icon={CheckIcon} /> : null}
                </span>
              </span>
              <span {...stylex.props(styles.name, on && styles.nameOn)}>
                {names[accent]}
              </span>
            </label>
          );
        })}
      </div>
    </SettingsGroup>
  );
};
