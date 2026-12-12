import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { useSidebar } from "@grasp-os/ui/components/sidebar";
import {
  ChevronDownIcon,
  Icon,
  MinusIcon,
  PlusIcon,
  ScanIcon,
} from "@grasp-os/ui/lib/icons";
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
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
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
  groupTrigger: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    gap: space["1"],
    height: size.controlXs,
    paddingInlineStart: space["2"],
    paddingInlineEnd: space["1"],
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
      ":is([aria-expanded=true])": colors.foreground,
    },
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.muted },
      ":is([aria-expanded=true])": colors.muted,
    },
    cursor: "pointer",
    transitionProperty: "color, background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  groupTriggerActive: {
    color: colors.foreground,
    backgroundColor: colors.muted,
  },
  groupCount: {
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
    fontWeight: font.weightNormal,
  },
  groupChevron: {
    [iconVars.size]: size.badgeIcon,
    [iconVars.stroke]: size.iconStroke,
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    color: colors.mutedForeground,
    transitionProperty: "transform",
    transitionDuration: motionVars.leave,
    transitionTimingFunction: duration.ease,
  },
  groupChevronOpen: {
    transform: "rotate(0.5turn)",
    transitionDuration: motionVars.popup,
  },
  // Clears the outer pill's 4px bottom padding so the menu floats cleanly beneath it.
  groupMenu: {
    marginBlockStart: space["2"],
    minWidth: "176px",
  },
  groupOption: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["4"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  groupOptionLabel: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  groupOptionCount: {
    flexShrink: 0,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
    fontWeight: font.weightNormal,
  },
});

/**
 * The onboarding steps' folders, numbered in the vault (`"1 Vision"`): the
 * number is the vault's order, not part of the name the filter shows.
 */
const STEP_FOLDERS = new Set(["1 Vision", "2 Inventory"]);
const STEP_NUMBER = /^\d+\s+/u;

/** A group's name in the filter: a step folder's without its number, any other as it is. */
const groupTitle = (group: RegionGroup): string =>
  STEP_FOLDERS.has(group.key.split("/").at(-1) ?? "")
    ? group.label.replace(STEP_NUMBER, "")
    : group.label;

/** The filter's value for the whole region: no group's key is empty. */
const ALL = "";

/** Borderless inline group selector that sits seamlessly inside the floating pill. */
const GroupFilter = ({ groups }: { groups: LegendGroups }) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const activeGroup =
    groups.selected === undefined
      ? undefined
      : groups.items.find((group) => group.key === groups.selected);
  const currentLabel =
    activeGroup === undefined ? t`All` : groupTitle(activeGroup);
  const currentCount =
    activeGroup === undefined ? groups.total : activeGroup.count;

  return (
    <DropdownMenu onOpenChange={setOpen} open={open}>
      <DropdownMenuTrigger asChild>
        {/* Its name is what it shows, after what it is for: "Show All 24". */}
        <button
          type="button"
          {...stylex.props(
            styles.groupTrigger,
            activeGroup !== undefined && styles.groupTriggerActive,
            focusRing
          )}
        >
          <span {...stylex.props(visuallyHidden)}>{t`Show`}</span>{" "}
          <span>{currentLabel}</span>{" "}
          <span {...stylex.props(styles.groupCount)}>{currentCount}</span>
          <span
            aria-hidden="true"
            {...stylex.props(
              styles.groupChevron,
              open && styles.groupChevronOpen
            )}
          >
            <Icon icon={ChevronDownIcon} />
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" style={styles.groupMenu}>
        <DropdownMenuRadioGroup
          onValueChange={(value: unknown) => {
            groups.onSelect(
              typeof value === "string" && value !== ALL ? value : undefined
            );
          }}
          value={groups.selected ?? ALL}
        >
          <DropdownMenuRadioItem closeOnSelect label={t`All`} value={ALL}>
            <span {...stylex.props(styles.groupOption)}>
              <span {...stylex.props(styles.groupOptionLabel)}>{t`All`}</span>
              <span {...stylex.props(styles.groupOptionCount)}>
                {groups.total}
              </span>
            </span>
          </DropdownMenuRadioItem>
          <DropdownMenuSeparator />
          {groups.items.map((group) => {
            const title = groupTitle(group);
            return (
              <DropdownMenuRadioItem
                closeOnSelect
                key={group.key}
                label={title}
                value={group.key}
              >
                <span {...stylex.props(styles.groupOption)}>
                  <span {...stylex.props(styles.groupOptionLabel)}>
                    {title}
                  </span>
                  <span {...stylex.props(styles.groupOptionCount)}>
                    {group.count}
                  </span>
                </span>
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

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
  onSelect: (key?: string) => void;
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
            <GroupFilter groups={groups} />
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
