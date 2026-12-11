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
import { useId, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";

// The skills library's scopes as quiet pills: no track and no edge, the chosen one a soft fill and
// the others plain words that tint under the pointer. Damsko's Tabs draw a track (`default`) or a
// line (`line`), neither the library's look, so the library keeps its own, with the tabs pattern's
// semantics and keys: one tab stop, the arrows move along the row (mirrored right to left) and
// choose, Home and End jump to its ends.

/**
 * One scope: its value, its words, what stands before them (a status dot, hidden from a screen
 * reader by its maker) and what stands after them (a count).
 */
export interface ScopeTab<T extends string> {
  value: T;
  label: string;
  leading?: ReactNode;
  extra?: ReactNode;
}

const ring = `${size.ringWidth} solid ${colors.ring}`;

const styles = stylex.create({
  list: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[1],
    minWidth: 0,
  },
  tab: {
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
    outline: { default: "none", ":focus-visible": ring },
    outlineOffset: size.ringOffset,
    transitionProperty: "background-color, color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  chosen: {
    backgroundColor: {
      default: `color-mix(in oklab, ${colors.foreground} 7%, transparent)`,
      ":hover": `color-mix(in oklab, ${colors.foreground} 7%, transparent)`,
    },
    color: { default: colors.foreground, ":hover": colors.foreground },
    // Forced colours draw no fill: the chosen one is underlined.
    textDecorationLine: { default: "none", [media.forcedColors]: "underline" },
  },
  panel: { minWidth: 0, outline: "none" },
  // With what stands at the row's end (a search, an action): the scopes at its start, that at its
  // end, on one line where there is room, the end under the scopes where there is not.
  bar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: space[4],
    rowGap: space[3],
    minWidth: 0,
  },
  end: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[2],
    minWidth: 0,
    flexGrow: { default: 0, [media.maxSm]: 1 },
  },
});

/** The scopes' row and the panel of the chosen one. */
export const ScopeTabs = <T extends string>({
  label,
  tabs,
  value,
  onChange,
  children,
  end,
  style,
}: {
  /** The row's name for a screen reader. */
  label: string;
  tabs: readonly ScopeTab<T>[];
  value: T;
  onChange: (value: T) => void;
  /** The chosen scope's panel. */
  children: ReactNode;
  /** What stands at the row's end, outside the tabs: a search, an action. */
  end?: ReactNode;
  /** Layout only: where the row sits. */
  style?: LayoutStyle;
}) => {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const tabId = (each: T) => `${id}-tab-${each}`;
  const panelId = `${id}-panel`;
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex((each) => each.value === value);
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const last = tabs.length - 1;
    const keys: Record<string, number> = {
      [rtl ? "ArrowRight" : "ArrowLeft"]: at === 0 ? last : at - 1,
      [rtl ? "ArrowLeft" : "ArrowRight"]: at === last ? 0 : at + 1,
      Home: 0,
      End: last,
    };
    const next = keys[event.key];
    const chosen = next === undefined ? undefined : tabs[next];
    if (chosen === undefined) {
      return;
    }
    event.preventDefault();
    onChange(chosen.value);
    list.current
      ?.querySelector<HTMLElement>(`[id="${tabId(chosen.value)}"]`)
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
      {...stylex.props(styles.list, end === undefined && style)}
    >
      {tabs.map((each) => {
        const selected = each.value === value;
        return (
          <button
            aria-controls={selected ? panelId : undefined}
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
            {each.extra}
          </button>
        );
      })}
    </div>
  );
  return (
    <>
      {end === undefined ? (
        tablist
      ) : (
        <div {...stylex.props(styles.bar, style)}>
          {tablist}
          <div {...stylex.props(styles.end)}>{end}</div>
        </div>
      )}
      <div
        aria-labelledby={tabId(value)}
        id={panelId}
        role="tabpanel"
        tabIndex={0}
        {...stylex.props(styles.panel)}
      >
        {children}
      </div>
    </>
  );
};
