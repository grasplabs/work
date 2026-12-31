import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { Ref } from "react";

import { Why } from "../components/why-tooltip.tsx";

// The topics in one of Home's preference lists, as pills: a label's pill,
// tinted for its list (what Grasp looks for in green, what it leaves out
// in red), its words cut short with an ellipsis where long, and its cross
// at its end.

const styles = stylex.create({
  pills: { display: "flex", flexWrap: "wrap", gap: space["2"] },
  pill: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    boxSizing: "border-box",
    maxWidth: "100%",
    height: size.badgeLabelHeight,
    paddingInlineStart: space.badgeLabelPadding,
    paddingInlineEnd: space["1"],
    borderRadius: radius.full,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    whiteSpace: "nowrap",
    // Forced colours drop the tint: a line keeps the pill.
    outline: { default: "none", [media.forcedColors]: "1px solid" },
    outlineOffset: -1,
  },
  words: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
  remove: {
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    width: size.iconSm,
    height: size.iconSm,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.full,
    color: "inherit",
    backgroundColor: {
      default: "transparent",
      ":hover:not([aria-disabled=true])": {
        default: null,
        [media.hover]: "color-mix(in oklab, currentColor 14%, transparent)",
      },
    },
    opacity: {
      default: 0.75,
      ":hover:not([aria-disabled=true])": 1,
      ":is([aria-disabled=true])": 0.4,
    },
    cursor: { default: "pointer", ":is([aria-disabled=true])": "default" },
    transitionProperty: "background-color, opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
});

/** Each list's colour: what Grasp looks for in green, what it leaves out in red. */
const tones = stylex.create({
  show: {
    color: colors.success,
    backgroundColor: colors.successSubtle,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.success} 32%, transparent)`,
  },
  hide: {
    color: colors.destructive,
    backgroundColor: colors.destructiveSubtle,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.destructive} 32%, transparent)`,
  },
  // The title's mark: the colour alone, no fill.
  showMark: { display: "inline-flex", color: colors.success },
  hideMark: { display: "inline-flex", color: colors.destructive },
});

/** Each list's mark and tint. */
export const ruleLooks = {
  show: { mark: tones.showMark, pill: tones.show },
  hide: { mark: tones.hideMark, pill: tones.hide },
} as const;

/** The topics of `list`, each a pill with its cross; nothing while there are none. */
export const RulePills = ({
  rules,
  list,
  locked = false,
  why,
  onRemove,
  ref,
}: {
  rules: readonly string[];
  list: "show" | "hide";
  /**
   * While what holds them is being saved: no cross takes one away, each
   * staying in reach to say why (`why`).
   */
  locked?: boolean;
  why?: string;
  onRemove: (rule: string) => void;
  /** The pills' row, to put the keyboard on its first cross. */
  ref?: Ref<HTMLDivElement>;
}) => {
  const { t } = useLingui();
  if (rules.length === 0) {
    return null;
  }
  return (
    <div ref={ref} {...stylex.props(styles.pills)}>
      {rules.map((rule) => (
        <span key={rule} {...stylex.props(styles.pill, ruleLooks[list].pill)}>
          <span title={rule} {...stylex.props(styles.words)}>
            {rule}
          </span>
          <Why why={locked ? why : undefined}>
            <button
              aria-disabled={locked || undefined}
              aria-label={t`Remove ${rule}`}
              onClick={() => {
                if (!locked) {
                  onRemove(rule);
                }
              }}
              type="button"
              {...stylex.props(styles.remove, focusRing)}
            >
              <Icon icon={XIcon} />
            </button>
          </Why>
        </span>
      ))}
    </div>
  );
};
