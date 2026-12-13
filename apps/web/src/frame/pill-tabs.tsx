import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { createLink } from "@tanstack/react-router";
import { useEffect, useId, useRef } from "react";
import type { ComponentPropsWithRef, KeyboardEvent, ReactNode } from "react";

import { formatNumber } from "../format.ts";

// Quiet pill tabs shared across pages: no track and no hairline, the chosen pill
// on a soft fill and the others plain muted words that tint under a pointer.
// Two semantics, one look:
// - `PillTabs`: a WAI-ARIA tablist (`role="tablist"` / `role="tab"` / `role="tabpanel"`)
//   that switches views or filters in place, with roving tabindex and arrow / Home / End keys.
// - `PillTabsNav` + `PillTabsLink`: a `<nav>` of router links (`aria-current="page"`)
//   for section views that each own an address, keeping normal link Tab order plus
//   arrow / Home / End movement along the row.
// - `PillTabsSkeleton`: rounded pill placeholders with no hairline for loading states.

/**
 * One pill in `PillTabs`: its value, its visible label, optional accessible name,
 * leading visual (e.g. a status dot, `aria-hidden` by its caller), quiet count
 * (shown with no parentheses), and optional custom trailing content.
 */
export interface PillTab<T extends string> {
  value: T;
  label: ReactNode;
  ariaLabel?: string;
  leading?: ReactNode;
  count?: number;
  extra?: ReactNode;
}

export interface PillTabsProps<T extends string> {
  /** Accessible name for the tablist (`aria-label`). */
  label: string;
  tabs: readonly PillTab<T>[];
  value: T;
  onChange: (value: T) => void;
  /** The chosen tab's panel. Omit to render a standalone/waiting tablist without a panel. */
  children?: ReactNode;
  /** Optional trailing control sharing the pill row on wide containers (stacks below `< 40rem`). */
  trailing?: ReactNode;
  /** Layout only: spacing and placement of the pill row (or bar when `trailing` is set). */
  style?: LayoutStyle;
  /** Layout only: spacing and placement of the tabpanel. */
  panelStyle?: LayoutStyle;
}

export interface PillTabsNavProps {
  /** Accessible name for the navigation (`aria-label`). */
  label: string;
  /** `PillTabsLink` items. */
  children: ReactNode;
  /** Layout only: spacing and placement of the nav row. */
  style?: LayoutStyle;
}

export interface PillTabsSkeletonProps {
  /** Number of pill placeholders to draw. Defaults to 3. */
  pills?: number;
  /** Layout only: spacing and placement of the placeholder row. */
  style?: LayoutStyle;
}

interface PillAnchorProps extends Omit<
  ComponentPropsWithRef<"a">,
  "className" | "style" | "aria-current"
> {
  /** Marks this link as the current page/section (`aria-current="page"`). */
  current?: boolean;
  /** Optional leading visual (e.g. an icon or status dot). */
  leading?: ReactNode;
  /** Optional quiet count shown after the label with no parentheses. */
  count?: number;
}

const BAR_NARROW = "@container (width < 40rem)";
const ring = `${size.ringWidth} solid ${colors.ring}`;

const styles = stylex.create({
  barRoom: {
    containerType: "inline-size",
    minWidth: 0,
  },
  bar: {
    display: "flex",
    flexDirection: { default: "row", [BAR_NARROW]: "column" },
    flexWrap: "wrap",
    alignItems: { default: "center", [BAR_NARROW]: "flex-start" },
    justifyContent: "space-between",
    columnGap: space[4],
    rowGap: space[3],
  },
  list: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[1],
    minWidth: 0,
  },
  tab: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    gap: space[2],
    height: size.controlSm,
    paddingInline: space[3],
    margin: 0,
    borderWidth: 0,
    borderRadius: radius.full,
    backgroundColor: {
      default: "transparent",
      ":hover": {
        default: "transparent",
        [media.hover]: `color-mix(in oklab, ${colors.foreground} 4%, transparent)`,
      },
    },
    color: {
      default: colors.mutedForeground,
      ":hover": {
        default: colors.mutedForeground,
        [media.hover]: colors.foreground,
      },
    },
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    whiteSpace: "nowrap",
    cursor: "pointer",
    WebkitTapHighlightColor: "transparent",
    touchAction: "manipulation",
    outline: { default: "none", ":focus-visible": ring },
    outlineOffset: size.ringOffset,
    transitionProperty: "background-color, color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
    // Keep a 44px vertical touch target on coarse pointers without altering the pill height.
    "::after": {
      content: '""',
      position: "absolute",
      insetInline: 0,
      insetBlock: {
        default: 0,
        [media.pointerCoarse]: `calc((${size.controlSm} - ${size.tapTarget}) / 2)`,
      },
    },
  },
  link: {
    textDecorationLine: "none",
  },
  chosen: {
    backgroundColor: {
      default: `color-mix(in oklab, ${colors.foreground} 7%, transparent)`,
      ":hover": `color-mix(in oklab, ${colors.foreground} 7%, transparent)`,
    },
    color: { default: colors.foreground, ":hover": colors.foreground },
    // Forced colours draw no fill: the chosen pill is underlined.
    textDecorationLine: { default: "none", [media.forcedColors]: "underline" },
  },
  count: {
    fontFamily: font.sans,
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  panel: { minWidth: 0, outline: "none" },
  skeletonPill: {
    display: "inline-block",
    height: size.controlSm,
    borderRadius: radius.full,
    backgroundColor: colors.skeletonBg,
  },
  skeletonWide: { width: "5.5rem" },
  skeletonMedium: { width: "4.5rem" },
  skeletonShort: { width: "3.75rem" },
});

const skeletonWidths = [
  styles.skeletonMedium,
  styles.skeletonWide,
  styles.skeletonShort,
] as const;

/** Next index for horizontal roving keyboard movement (RTL-aware). */
const nextIndexOf = (
  key: string,
  container: HTMLElement,
  at: number,
  length: number
): number | undefined => {
  if (length === 0) {
    return undefined;
  }
  const rtl = getComputedStyle(container).direction === "rtl";
  const last = length - 1;
  const keys: Record<string, number> = {
    [rtl ? "ArrowRight" : "ArrowLeft"]: at <= 0 ? last : at - 1,
    [rtl ? "ArrowLeft" : "ArrowRight"]: at >= last ? 0 : at + 1,
    Home: 0,
    End: last,
  };
  return keys[key];
};

/** Pill tablist and its active tabpanel. */
export const PillTabs = <T extends string>({
  label,
  tabs,
  value,
  onChange,
  children,
  trailing,
  style,
  panelStyle,
}: PillTabsProps<T>) => {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const tabId = (each: T) => `${id}-tab-${each}`;
  const panelId = `${id}-panel`;
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex((each) => each.value === value);
    const next = nextIndexOf(event.key, event.currentTarget, at, tabs.length);
    const chosen = next === undefined ? undefined : tabs[next];
    if (chosen === undefined) {
      return;
    }
    event.preventDefault();
    onChange(chosen.value);
    list.current
      ?.querySelector<HTMLElement>(`#${CSS.escape(tabId(chosen.value))}`)
      ?.focus();
  };
  const tablist = (
    <div
      aria-label={label}
      onKeyDown={move}
      ref={list}
      role="tablist"
      // Focusable by script only: the chosen tab is the row's one tab stop.
      tabIndex={-1}
      {...stylex.props(styles.list, trailing === undefined && style)}
    >
      {tabs.map((each) => {
        const selected = each.value === value;
        return (
          <button
            aria-controls={
              children !== undefined && selected ? panelId : undefined
            }
            aria-label={each.ariaLabel}
            aria-selected={selected}
            id={tabId(each.value)}
            key={each.value}
            onClick={() => {
              onChange(each.value);
            }}
            role="tab"
            tabIndex={selected ? 0 : -1}
            type="button"
            {...stylex.props(styles.tab, selected && styles.chosen)}
          >
            {each.leading}
            {each.label}
            {each.count === undefined ? null : (
              <span {...stylex.props(styles.count)}>
                {formatNumber(each.count)}
              </span>
            )}
            {each.extra}
          </button>
        );
      })}
    </div>
  );
  return (
    <>
      {trailing === undefined ? (
        tablist
      ) : (
        <div {...stylex.props(styles.barRoom, style)}>
          <div {...stylex.props(styles.bar)}>
            {tablist}
            {trailing}
          </div>
        </div>
      )}
      {children === undefined ? null : (
        <div
          aria-labelledby={tabId(value)}
          id={panelId}
          role="tabpanel"
          tabIndex={0}
          {...stylex.props(styles.panel, panelStyle)}
        >
          {children}
        </div>
      )}
    </>
  );
};

/** A `<nav>` row of pill links (`PillTabsLink`), with arrow / Home / End focus movement. */
export const PillTabsNav = ({ label, children, style }: PillTabsNavProps) => {
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = nav.current;
    const move = (event: globalThis.KeyboardEvent): void => {
      if (
        element === null ||
        !(document.activeElement instanceof HTMLAnchorElement)
      ) {
        return;
      }
      const links = [...element.querySelectorAll<HTMLAnchorElement>("a[href]")];
      const at = links.indexOf(document.activeElement);
      if (at === -1) {
        return;
      }
      const next = nextIndexOf(event.key, element, at, links.length);
      if (next === undefined) {
        return;
      }
      event.preventDefault();
      links[next]?.focus();
    };
    element?.addEventListener("keydown", move);
    return () => {
      element?.removeEventListener("keydown", move);
    };
  }, []);
  return (
    <nav aria-label={label} ref={nav} {...stylex.props(styles.list, style)}>
      {children}
    </nav>
  );
};

/** Anchor styled as a pill link; strips any router-supplied `aria-current` so `current` alone decides. */
const PillAnchor = ({
  current = false,
  leading,
  count,
  children,
  ...props
}: PillAnchorProps) => (
  <a
    {...props}
    aria-current={current ? "page" : undefined}
    {...stylex.props(styles.tab, styles.link, current && styles.chosen)}
  >
    {leading}
    {children}
    {count === undefined ? null : (
      <span {...stylex.props(styles.count)}>{formatNumber(count)}</span>
    )}
  </a>
);

/** One TanStack Router link inside `PillTabsNav`. */
export const PillTabsLink = createLink(PillAnchor);

/** Pill-shaped loading placeholders with no hairline, for pending states. */
export const PillTabsSkeleton = ({
  pills = 3,
  style,
}: PillTabsSkeletonProps) => (
  <div aria-hidden="true" {...stylex.props(styles.list, style)}>
    {Array.from({ length: pills }, (_, index) => (
      <span
        key={index}
        {...stylex.props(
          styles.skeletonPill,
          skeletonWidths[index % skeletonWidths.length]
        )}
      />
    ))}
  </div>
);
