import { useScrollEdges } from "@grasp-os/ui/hooks/use-scroll-edges";
import { edgeFade, focusRing, scrollbarHidden } from "@grasp-os/ui/lib/styles";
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
import { useEffect, useId, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { formatNumber } from "../format.ts";

// Quiet pill tabs shared across pages: no track and no hairline, the chosen pill
// on a soft fill and the others plain muted words that tint under a pointer.
// `PillTabs` is a WAI-ARIA tablist (`role="tablist"` / `role="tab"` / `role="tabpanel"`)
// that switches views or filters in place, with roving tabindex and arrow / Home / End keys.
// Its panel becomes a tab stop (with Damsko's focus ring) only when it holds no focusable
// content, matching Damsko's `TabsContent`. It stays on one horizontally scrollable row
// (never wrapping) that fades at a side with more beyond it, with padding for focus rings and
// 44px coarse-pointer touch targets so pills neither clip nor overlap, and a max label width
// with ellipsis that preserves the full accessible name.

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
  /**
   * The pills and `trailing`'s controls are one wrapping row instead, which
   * the caller lays out by the bar's own width (container queries): for
   * controls that move between the pills' row and a row of their own.
   */
  wrap?: boolean;
  /** Layout only: spacing and placement of the pill row (or bar when `trailing` is set). */
  style?: LayoutStyle;
  /** Layout only: spacing and placement of the tabpanel. */
  panelStyle?: LayoutStyle;
}

const BAR_NARROW = "@container (width < 40rem)";
const COARSE = media.pointerCoarse;
const ring = `${size.ringWidth} solid ${colors.ring}`;

// Selector for focusable descendants inside a tabpanel (WAI-ARIA APG: the panel
// itself is a tab stop only when it has no focusable content).
const FOCUSABLE = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "iframe",
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable]:not([contenteditable="false"])',
].join(", ");

const hasFocusable = (panel: HTMLElement): boolean =>
  panel.querySelector(FOCUSABLE) !== null;

const styles = stylex.create({
  barRoom: {
    containerType: "inline-size",
    minWidth: 0,
  },
  bar: {
    display: "flex",
    flexDirection: { default: "row", [BAR_NARROW]: "column" },
    flexWrap: "nowrap",
    alignItems: { default: "center", [BAR_NARROW]: "stretch" },
    justifyContent: "space-between",
    columnGap: space[4],
    rowGap: space[3],
  },
  barWrap: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space[4],
    rowGap: space[3],
  },
  // Outer box that carries the caller's layout style without conflicting with the
  // inner scroller's negative focus-ring / touch-target margins.
  strip: {
    minWidth: 0,
    flexShrink: 1,
  },
  // One horizontal row, scrolling sideways when pills exceed the column.
  // Padding gives room for focus rings (4px) and coarse-pointer 44px targets (6px each side).
  // Negative margins keep the strip's outer height equal to the pill's 32px (`size.controlSm`)
  // and line the first pill's words, not its edge, up with the page's title and content: a
  // chosen first pill's fill stands out to the left of them.
  list: {
    minWidth: 0,
    overflowX: "auto",
    paddingInline: space[1],
    marginInlineStart: `calc(-1 * (${space[1]} + ${space[3]}))`,
    marginInlineEnd: `calc(-1 * ${space[1]})`,
    paddingBlock: {
      default: space[1],
      [COARSE]: `calc((${size.tapTarget} - ${size.controlSm}) / 2)`,
    },
    marginBlock: {
      default: `calc(-1 * ${space[1]})`,
      [COARSE]: `calc((${size.controlSm} - ${size.tapTarget}) / 2)`,
    },
  },
  // The pills in one box as wide as they are, so `useScrollEdges` hears when
  // one of them changes size, as its count comes in.
  track: {
    display: "flex",
    flexWrap: "nowrap",
    alignItems: "center",
    gap: space[1],
    width: "max-content",
  },
  tab: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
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
    // Keep a 44px vertical touch target on coarse pointers without altering the 32px pill height.
    // Single-row layout guarantees adjacent coarse targets never overlap.
    "::after": {
      content: '""',
      position: "absolute",
      insetInline: 0,
      insetBlock: {
        default: 0,
        [COARSE]: `calc((${size.controlSm} - ${size.tapTarget}) / 2)`,
      },
    },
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
  // Cap a single long unbroken label so it fits inside a 390px phone column beside a count;
  // CSS ellipsis leaves the full DOM text intact as the accessible name.
  label: {
    minWidth: 0,
    maxWidth: "16rem",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  count: {
    flexShrink: 0,
    fontFamily: font.sans,
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  panel: {
    minWidth: 0,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
  },
});

const ignoredKey = (event: {
  defaultPrevented: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}): boolean =>
  event.defaultPrevented ||
  event.altKey ||
  event.ctrlKey ||
  event.metaKey ||
  event.shiftKey;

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
  wrap = false,
  style,
  panelStyle,
}: PillTabsProps<T>) => {
  const id = useId();
  const edges = useScrollEdges();
  const panelRef = useRef<HTMLDivElement>(null);
  const tabId = (each: T) => `${id}-tab-${each}`;
  const panelId = `${id}-panel`;

  const hasPanel = children !== undefined;

  useEffect(() => {
    const panel = hasPanel ? panelRef.current : null;
    let observer: MutationObserver | undefined;
    if (panel !== null) {
      const sync = (): void => {
        const want = hasFocusable(panel) ? null : "0";
        if (panel.getAttribute("tabindex") === want) {
          return;
        }
        if (want === null) {
          panel.removeAttribute("tabindex");
        } else {
          panel.setAttribute("tabindex", want);
        }
      };
      sync();
      observer = new MutationObserver(sync);
      observer.observe(panel, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["disabled", "tabindex", "href", "hidden"],
      });
    }
    return () => {
      observer?.disconnect();
    };
  }, [hasPanel]);

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    if (ignoredKey(event)) {
      return;
    }
    const at = tabs.findIndex((each) => each.value === value);
    const next = nextIndexOf(event.key, event.currentTarget, at, tabs.length);
    const chosen = next === undefined ? undefined : tabs[next];
    if (chosen === undefined) {
      return;
    }
    event.preventDefault();
    onChange(chosen.value);
    event.currentTarget
      .querySelector<HTMLElement>(`#${CSS.escape(tabId(chosen.value))}`)
      ?.focus();
  };
  const tablist = (
    <div {...stylex.props(styles.strip, trailing === undefined && style)}>
      <div
        aria-label={label}
        onKeyDown={move}
        ref={edges}
        role="tablist"
        // Focusable by script only: the chosen tab is the row's one tab stop.
        tabIndex={-1}
        {...stylex.props(styles.list, scrollbarHidden, edgeFade)}
      >
        <div role="presentation" {...stylex.props(styles.track)}>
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
                <span {...stylex.props(styles.label)}>{each.label}</span>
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
      </div>
    </div>
  );
  return (
    <>
      {trailing === undefined ? (
        tablist
      ) : (
        <div {...stylex.props(styles.barRoom, style)}>
          <div {...stylex.props(wrap ? styles.barWrap : styles.bar)}>
            {tablist}
            {trailing}
          </div>
        </div>
      )}
      {children === undefined ? null : (
        <div
          aria-labelledby={tabId(value)}
          id={panelId}
          ref={panelRef}
          role="tabpanel"
          {...stylex.props(styles.panel, focusRing, panelStyle)}
        >
          {children}
        </div>
      )}
    </>
  );
};
