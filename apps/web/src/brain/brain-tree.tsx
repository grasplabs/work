import { ChevronRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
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
import * as stylex from "@stylexjs/stylex";
import { renderElement } from "@ui-sdk/react/primitive";
import type { RenderProp } from "@ui-sdk/react/primitive";
import {
  Tree as TreePrimitive,
  TreeGroup as GroupPrimitive,
  TreeItem as ItemPrimitive,
  TreeItemIndicator as IndicatorPrimitive,
  TreeItemLabel as LabelPrimitive,
} from "@ui-sdk/react/tree";
import type { TreeItemData } from "@ui-sdk/react/tree";
import { useEffect, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { treeRowMarker } from "./brain-tree.stylex.ts";

// The Brain's spaces in the sidebar's Brain level: single-line rows in the
// sidebar's own ink and active card, a branch's chevron in its icon's seat,
// and a single quiet straight vertical rail along each expanded branch's
// children (no curved elbow hooks or multi-line wrapped walls). Long labels
// stay on one line with a soft edge fade when they overflow.

/** One item of the tree. */
export interface TreeNode {
  /** Names the item: unique in the tree, and what is open and current. */
  value: string;
  /** Its words: a name, short. Type-ahead matches them. */
  label: string;
  /** An icon before the words, in the seat a branch's chevron takes while it is open. */
  icon?: IconData;
  /** Its children: a branch. */
  children?: TreeNode[];
  /** What stands at the row's end, after its words: a count. */
  end?: ReactNode;
  /**
   * The router's link the row is drawn as: it takes the row's look and its
   * words; the tree's item, not the link, says it is the page open
   * (`aria-current`), so the link is one that never marks itself
   * (`UnmarkedLink`).
   */
  render?: RenderProp;
}

const HOVER = media.hover;
const COARSE = media.pointerCoarse;
const FORCED = media.forcedColors;
const chosen = ":is([data-selected], [data-current])";
const BRANCH = ":is([data-branch])";
const OPEN = ":is([data-branch][data-expanded])";
const POINTED = ":is([data-branch]:hover)";
const KEYED = ":is([data-slot=tree-item]:focus-visible > [data-branch])";

/** A row's measures, the sidebar's rows' own. */
const ROW = size.controlSm;
const INSET = size.sidebarRowInline;
const GAP = size.sidebarRowGap;
const ICON_GAP = size.sidebarIconGap;
const ring = `${size.ringWidth} solid ${colors.ring}`;

const styles = stylex.create({
  tree: {
    display: "flex",
    flexDirection: "column",
    gap: GAP,
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    margin: 0,
    padding: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.sidebarForeground,
    listStyle: "none",
  },
  item: {
    display: "flex",
    flexDirection: "column",
    gap: GAP,
    minWidth: 0,
    outline: "none",
  },
  // Expanded children: a single quiet straight 1px vertical rail aligned under
  // the parent branch's icon/chevron.
  group: {
    display: "flex",
    flexDirection: "column",
    gap: GAP,
    marginBlockStart: GAP,
    marginBlockEnd: space["1"],
    marginInlineStart: `calc(${INSET} + ${size.iconSm} / 2)`,
    marginInlineEnd: 0,
    paddingBlock: 0,
    paddingInlineStart: space["2"],
    paddingInlineEnd: 0,
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: {
      default: colors.sidebarBorder,
      [FORCED]: "GrayText",
    },
    listStyle: "none",
  },
  row: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: ICON_GAP,
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: { default: ROW, [COARSE]: size.treeViewRowTouch },
    paddingInlineStart: INSET,
    paddingInlineEnd: INSET,
    borderRadius: radius.sidebarRowRadius,
    cornerShape: radius.shape,
    letterSpacing: size.sidebarTracking,
    color: {
      default: colors.sidebarForeground,
      [chosen]: {
        default: colors.sidebarForeground,
        [FORCED]: "HighlightText",
      },
    },
    backgroundColor: {
      default: "transparent",
      ":hover:not([data-selected], [data-current])": {
        default: null,
        [HOVER]: colors.sidebarHover,
      },
      [chosen]: {
        default: colors.sidebarCard,
        [FORCED]: "Highlight",
      },
    },
    boxShadow: {
      default: "none",
      [chosen]: {
        default: `0 1px 2px ${colors.shadowColorSoft}`,
        [FORCED]: "none",
      },
    },
    fontWeight: font.weightMedium,
    cursor: "pointer",
    userSelect: "none",
    transitionProperty: "color, background-color, box-shadow",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
    // The keyboard's ring on the row only, inside it, never round its children.
    outline: {
      default: "none",
      ":is([data-slot=tree-item]:focus-visible > *)": ring,
    },
    outlineOffset: `calc(-1 * ${size.ringWidth})`,
  },
  // Nested items sit slightly lighter and tighter beside the vertical rail.
  nestedRow: {
    minHeight: { default: size.controlXs, [COARSE]: size.treeViewRowTouch },
    color: {
      default: colors.sidebarSecondaryForeground,
      ":hover:not([data-selected], [data-current])": {
        default: null,
        [HOVER]: colors.sidebarForeground,
      },
      [chosen]: {
        default: colors.sidebarForeground,
        [FORCED]: "HighlightText",
      },
    },
  },
  // A branch's chevron, in its icon's place: shown while the branch is open, under a pointer, with
  // the keys on it, and always on a touch screen.
  chevron: {
    position: "absolute",
    insetBlock: 0,
    insetInlineStart: INSET,
    zIndex: 1,
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    width: size.iconSm,
    color: colors.sidebarSecondaryForeground,
    transform: { default: "none", ":is([data-expanded])": "rotate(90deg)" },
    opacity: {
      default: 0,
      [stylex.when.ancestor(OPEN, treeRowMarker)]: 1,
      [stylex.when.ancestor(POINTED, treeRowMarker)]: {
        default: null,
        [HOVER]: 1,
      },
      [stylex.when.ancestor(KEYED, treeRowMarker)]: 1,
      [COARSE]: 1,
    },
    transitionProperty: "opacity, transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  // Where an icon would stand, for a row without one beside rows that have one.
  spacer: { display: "inline-block", flexShrink: 0, width: size.iconSm },
  icon: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.sidebarSecondaryForeground,
    opacity: {
      default: 1,
      [stylex.when.ancestor(OPEN, treeRowMarker)]: 0,
      [stylex.when.ancestor(POINTED, treeRowMarker)]: {
        default: null,
        [HOVER]: 0,
      },
      [stylex.when.ancestor(KEYED, treeRowMarker)]: 0,
      [stylex.when.ancestor(BRANCH, treeRowMarker)]: {
        default: null,
        [COARSE]: 0,
      },
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // Single-line clipping with a soft edge fade only when the label overflows.
  words: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "0%",
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "clip",
    maskImage: {
      default: "none",
      ':is([data-fade="end"])':
        "linear-gradient(to right, black calc(100% - 14px), transparent)",
      ':is([data-fade="end"]):dir(rtl)':
        "linear-gradient(to left, black calc(100% - 14px), transparent)",
    },
  },
  link: {
    display: "flex",
    flexGrow: 1,
    alignItems: "center",
    alignSelf: "stretch",
    gap: ICON_GAP,
    minWidth: 0,
    color: "inherit",
    textDecoration: "none",
    outline: "none",
  },
  end: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    flexShrink: 0,
    marginInlineStart: "auto",
    color: colors.sidebarSecondaryForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightNormal,
    letterSpacing: "normal",
    fontVariantNumeric: "tabular-nums",
  },
});

/** The items as UI SDK's Tree holds them. */
const toData = (nodes: TreeNode[]): TreeItemData[] =>
  nodes.map((node) => ({
    value: node.value,
    label: node.label,
    ...(node.children ? { children: toData(node.children) } : {}),
  }));

/** Single-line label that fades softly at its end only when it overflows. */
const TreeLabel = ({ label }: { label: string }) => {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = ref.current;
    let resized: ResizeObserver | undefined;
    if (element !== null) {
      const measure = () => {
        const overflows = element.scrollWidth - element.clientWidth >= 1;
        element.dataset.fade = overflows ? "end" : "none";
        if (overflows) {
          element.title = label;
        } else {
          element.removeAttribute("title");
        }
      };
      measure();
      resized = new ResizeObserver(measure);
      resized.observe(element);
    }
    return () => {
      resized?.disconnect();
    };
  }, [label]);
  return (
    <span ref={ref} {...stylex.props(styles.words)}>
      {label}
    </span>
  );
};

/** A row's icon (or its empty seat), words and end; in the row's link when it leads somewhere. */
const RowInside = ({
  node,
  seatless,
}: {
  node: TreeNode;
  seatless: boolean;
}) => {
  const inside = (
    <>
      {node.icon ? (
        <span aria-hidden="true" {...stylex.props(styles.icon)}>
          <Icon icon={node.icon} />
        </span>
      ) : (
        !seatless && (
          <span aria-hidden="true" {...stylex.props(styles.spacer)} />
        )
      )}
      <TreeLabel label={node.label} />
      {node.end === undefined || node.end === null ? null : (
        <span {...stylex.props(styles.end)}>{node.end}</span>
      )}
    </>
  );
  if (node.render === undefined) {
    return inside;
  }
  return renderElement(
    "a",
    {
      tabIndex: -1,
      "data-tree-link": "",
      className: stylex.props(styles.link).className,
      children: inside,
    },
    node.render
  );
};

/** Enter on an item follows its link, as a press does; the other keys are the tree's. */
const handleTreeKeyDown = (event: KeyboardEvent<HTMLElement>) => {
  if (event.key !== "Enter" || !(event.target instanceof HTMLElement)) {
    return;
  }
  const item = event.target.closest("[role=treeitem]");
  const link = item?.querySelector(":scope > * > [data-tree-link]");
  if (link instanceof HTMLElement) {
    link.click();
  }
};

/** A level's items, each a row and, for a branch, its children under it. */
const Items = ({
  nodes,
  nested = false,
}: {
  nodes: TreeNode[];
  nested?: boolean;
}) =>
  nodes.map((node) => {
    const branch = node.children !== undefined && node.children.length > 0;
    // A leaf with no icon among leaves only: its words take the icon's seat.
    const seatless =
      nested &&
      node.icon === undefined &&
      !nodes.some((each) => (each.children?.length ?? 0) > 0);
    return (
      <ItemPrimitive
        branch={branch || undefined}
        key={node.value}
        label={node.label}
        value={node.value}
        {...stylex.props(styles.item)}
      >
        <LabelPrimitive
          {...stylex.props(
            treeRowMarker,
            styles.row,
            nested && styles.nestedRow
          )}
        >
          {branch ? (
            <IndicatorPrimitive
              render={(props: Record<string, unknown>) => (
                <span {...props} {...stylex.props(styles.chevron)}>
                  <Icon icon={ChevronRightIcon} />
                </span>
              )}
            />
          ) : null}
          <RowInside node={node} seatless={seatless} />
        </LabelPrimitive>
        {branch ? (
          <GroupPrimitive {...stylex.props(styles.group)}>
            <Items nested nodes={node.children ?? []} />
          </GroupPrimitive>
        ) : null}
      </ItemPrimitive>
    );
  });

/** The Brain's parts as the sidebar's tree: the part or note open is current. */
export const BrainTree = ({
  items,
  current,
  defaultExpanded,
  "aria-labelledby": labelledBy,
}: {
  items: TreeNode[];
  current: string | null;
  defaultExpanded: string[];
  /** The id of the label that names it. */
  "aria-labelledby": string;
}) => (
  <TreePrimitive
    aria-labelledby={labelledBy}
    current={current}
    defaultExpanded={defaultExpanded}
    expandOnPress={false}
    items={toData(items)}
    mode="single"
    onKeyDown={handleTreeKeyDown}
    {...stylex.props(styles.tree)}
  >
    <Items nodes={items} />
  </TreePrimitive>
);
