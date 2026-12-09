import { Button } from "@grasp-os/ui/components/button";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { useSidebar } from "@grasp-os/ui/components/sidebar";
import { Icon, MinusIcon, PlusIcon, ScanIcon } from "@grasp-os/ui/lib/icons";
import { focusRing, visuallyHidden } from "@grasp-os/ui/lib/styles";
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
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import type { RegionGroup } from "./atlas-map.ts";
import { Mark } from "./region-marks.tsx";

/**
 * Floating top-left controls over the full-bleed Brain canvas: one combined
 * glass pill holding the dot legend toggles (Known, Still waiting, Still open),
 * the region group filter when inside a region, and the zoom controls
 * (out, in, fit) — leaving the top-right corner clear for the Chat toggle.
 */

const styles = stylex.create({
  anchor: {
    position: "absolute",
    insetBlockStart: space["3"],
    insetInlineStart: space["3"],
    zIndex: 10,
    maxWidth: `calc(100% - ${space["16"]})`,
    pointerEvents: "none",
  },
  // When the floating sidebar trigger sits at top-left (collapsed sidebar or
  // phone), step past it so the two controls never overlap.
  afterSidebarTrigger: {
    insetInlineStart: `calc(${space["3"]} + ${size.controlDefault} + ${space["2"]})`,
    maxWidth: `calc(100% - ${space["16"]} - ${size.controlDefault} - ${space["2"]})`,
  },
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    maxWidth: "100%",
    padding: space["1"],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: `color-mix(in oklch, ${colors.card} 92%, transparent)`,
    backdropFilter: "blur(10px)",
    boxShadow: shadow.md,
    outlineWidth: { default: null, [media.forcedColors]: 1 },
    outlineStyle: { default: null, [media.forcedColors]: "solid" },
    outlineColor: { default: null, [media.forcedColors]: "CanvasText" },
    pointerEvents: "auto",
  },
  // Where even the legend's words don't fit (a phone), it scrolls sideways rather than wrap.
  legend: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    overflowX: "auto",
    scrollbarWidth: "none",
  },
  legendItem: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    gap: space["1"],
    height: size.controlXs,
    paddingInline: space["2"],
    margin: 0,
    borderWidth: 0,
    borderRadius: radius.md,
    cornerShape: radius.shape,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    whiteSpace: "nowrap",
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
      ":is([aria-pressed=true])": colors.foreground,
    },
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.muted },
      ":is([aria-pressed=true])": colors.muted,
    },
    cursor: "pointer",
    transitionProperty: "color, background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  sep: {
    flexShrink: 0,
    width: size.hairline,
    height: space["4"],
    marginInline: space["1"],
    backgroundColor: colors.border,
  },
  zoom: {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    gap: "2px",
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  select: {
    flexShrink: 0,
  },
});

/** Which dots a mark of the legend stands for. */
export type Spot = "known" | "waiting" | "open";

/**
 * The canvas's top left corner, in pixels, for the brain to keep clear: inside a region the small
 * brain sits below the floating top-left pill; seen whole, nothing is held there.
 */
const LEGEND_CORNER = { width: 160, whole: 0, region: 152 };

/** The corner the brain keeps clear. */
export const legendCorner = (_groups: number): typeof LEGEND_CORNER =>
  LEGEND_CORNER;

/** A region's groups, to narrow it to one: the tools people named, the employee interviews. */
interface LegendGroups {
  items: RegionGroup[];
  /** How many notes the region shows in all. */
  total: number;
  /** The group it is narrowed to, by its key; none for all of it. */
  selected?: string;
  onSelect: (key: string | undefined) => void;
}

/**
 * One combined floating pill at the canvas's top-left corner: dot legend
 * toggles, optional region group selector, and zoom controls.
 */
export const AtlasToolbar = ({
  spot,
  groups,
  onSpot,
  onZoom,
  onReset,
}: {
  spot?: Spot;
  /** The open region's groups, when it has several. */
  groups?: LegendGroups;
  onSpot: (spot: Spot | undefined) => void;
  /** Closer or further by a factor. */
  onZoom: (factor: number) => void;
  /** Back to how the view puts it. */
  onReset: () => void;
}) => {
  const { t } = useLingui();
  const { state, isMobile } = useSidebar();
  // The mark that is kept lit: what a press chose.
  const [picked, setPicked] = useState<Spot>();
  const marks: { state: Spot; label: string }[] = [
    { state: "known", label: t`Known` },
    { state: "waiting", label: t`Still waiting` },
    { state: "open", label: t`Still open` },
  ];
  const all = "all";
  const total = groups?.total ?? 0;
  const shifted = isMobile || state === "collapsed";
  return (
    <div
      {...stylex.props(styles.anchor, shifted && styles.afterSidebarTrigger)}
    >
      <div
        aria-label={t`The brain's view`}
        role="toolbar"
        {...stylex.props(styles.pill)}
      >
        <fieldset {...stylex.props(styles.legend)}>
          <legend {...stylex.props(visuallyHidden)}>
            {t`Light up the dots`}
          </legend>
          {marks.map((mark) => {
            const active = picked === mark.state;
            return (
              // Pointing shows its dots for a moment; a press keeps them lit until it is pressed again.
              <button
                aria-pressed={active}
                key={mark.state}
                onBlur={() => {
                  onSpot(picked);
                }}
                onClick={() => {
                  const next = active ? undefined : mark.state;
                  setPicked(next);
                  onSpot(next);
                }}
                onFocus={() => {
                  onSpot(mark.state);
                }}
                onPointerEnter={() => {
                  onSpot(mark.state);
                }}
                onPointerLeave={() => {
                  onSpot(picked);
                }}
                type="button"
                {...(spot === mark.state ? { "data-lit": "" } : {})}
                {...stylex.props(styles.legendItem, focusRing)}
              >
                <Mark state={mark.state} />
                {mark.label}
              </button>
            );
          })}
        </fieldset>
        {groups === undefined ? null : (
          <>
            <span aria-hidden="true" {...stylex.props(styles.sep)} />
            <div {...stylex.props(styles.select)}>
              <Select
                items={[
                  { value: all, label: t`All (${total})` },
                  ...groups.items.map((group) => ({
                    value: group.key,
                    label: `${group.label} (${group.count})`,
                  })),
                ]}
                onValueChange={(value) => {
                  groups.onSelect(
                    typeof value === "string" && value !== all
                      ? value
                      : undefined
                  );
                }}
                value={groups.selected ?? all}
              >
                <SelectTrigger aria-label={t`Show`} size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent />
              </Select>
            </div>
          </>
        )}
        <span aria-hidden="true" {...stylex.props(styles.sep)} />
        <fieldset {...stylex.props(styles.zoom)}>
          <legend {...stylex.props(visuallyHidden)}>{t`Zoom`}</legend>
          <Button
            aria-label={t`Zoom out`}
            onClick={() => {
              onZoom(1 / 1.25);
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={MinusIcon} />
          </Button>
          <Button
            aria-label={t`Zoom in`}
            onClick={() => {
              onZoom(1.25);
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={PlusIcon} />
          </Button>
          <Button
            aria-label={t`Fit and center`}
            onClick={onReset}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={ScanIcon} />
          </Button>
        </fieldset>
      </div>
    </div>
  );
};
