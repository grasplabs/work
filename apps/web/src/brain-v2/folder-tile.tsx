import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId } from "react";

import type { Folder, LibraryScope } from "./contract.ts";
import { folderArt, folderTileMarker } from "./folder-art.stylex.ts";
import { searchIn } from "./place.ts";

// A folder of the library as a tile: Ruben's Folder A, a tabbed board folder
// with two sheets in it that fan up a little under the pointer, its name
// under it. The drawing is a picture, hidden from a screen reader.

const styles = stylex.create({
  tile: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["2"],
    width: "104px",
    maxWidth: "100%",
    borderRadius: radius.md,
    cornerShape: radius.shape,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    textAlign: "center",
    textDecoration: "none",
    color: colors.foreground,
    WebkitTapHighlightColor: "transparent",
  },
  name: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    maxWidth: "100%",
    overflow: "hidden",
    overflowWrap: "anywhere",
  },
  art: {
    display: "block",
    flexShrink: 0,
    width: "100%",
    height: "auto",
    overflow: "visible",
    color: folderArt.print,
  },
  whole: {
    filter: {
      default: `drop-shadow(0 1.4px 1.2px ${folderArt.shade})`,
      [stylex.when.ancestor(":hover", folderTileMarker)]: {
        default: null,
        [media.hover]: `drop-shadow(0 5px 3px ${folderArt.shade})`,
      },
    },
    transform: {
      default: "none",
      [stylex.when.ancestor(":hover", folderTileMarker)]: {
        default: "none",
        [media.hover]: "translateY(-2px)",
        [media.reducedMotion]: "none",
      },
    },
    transitionProperty: "filter, transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  moving: {
    transformOrigin: "52px 74px",
    transitionProperty: "transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  behind: {
    transform: {
      default: "none",
      [stylex.when.ancestor(":hover", folderTileMarker)]: {
        default: "none",
        [media.hover]: "translateY(-6px) rotate(-4deg)",
        [media.reducedMotion]: "none",
      },
    },
  },
  front: {
    transform: {
      default: "none",
      [stylex.when.ancestor(":hover", folderTileMarker)]: {
        default: "none",
        [media.hover]: "translateY(-3px) rotate(3deg)",
        [media.reducedMotion]: "none",
      },
    },
  },
  flap: {
    filter: `drop-shadow(0 -1px 1.5px ${folderArt.shade})`,
    transform: {
      default: "none",
      [stylex.when.ancestor(":hover", folderTileMarker)]: {
        default: "none",
        [media.hover]: "scale(1.015, 0.96)",
        [media.reducedMotion]: "none",
      },
    },
  },
  board: {
    stroke: { default: folderArt.edge, [media.forcedColors]: "CanvasText" },
    strokeWidth: "0.8px",
  },
  light: { stroke: folderArt.light, strokeWidth: "0.8px" },
  wallTop: { stopColor: folderArt.wallTop },
  wallFoot: { stopColor: folderArt.wallFoot },
  flapTop: { stopColor: folderArt.flapTop },
  flapFoot: { stopColor: folderArt.flapFoot },
  shade: { fill: folderArt.sheetShade },
  sheet: {
    fill: folderArt.sheet,
    stroke: folderArt.rule,
    strokeWidth: "0.65px",
  },
  sheetBehind: {
    fill: folderArt.sheetBehind,
    stroke: folderArt.rule,
    strokeWidth: "0.65px",
  },
  rule: { stroke: folderArt.rule, strokeWidth: "1.1px" },
});

const WALL =
  "M3.5 68V9Q3.5 3 9.5 3H33C39 3 38 10 44 10H95Q101 10 101 16V68Q101 74 95 74H10Q3.5 74 3.5 68Z";
const FLAP =
  "M2.5 27Q2.5 22 8 22H96Q101.5 22 101.5 27L101 68Q101 75 94 75H10Q3 75 3 68Z";

const FolderArt = () => {
  const id = useId();
  return (
    <svg
      aria-hidden="true"
      fill="none"
      viewBox="0 0 104 78"
      {...stylex.props(styles.art)}
    >
      <defs>
        <linearGradient id={`${id}-wall`} x2="0" y2="1">
          <stop {...stylex.props(styles.wallTop)} />
          <stop offset="1" {...stylex.props(styles.wallFoot)} />
        </linearGradient>
        <linearGradient id={`${id}-flap`} x2=".12" y2="1">
          <stop {...stylex.props(styles.flapTop)} />
          <stop offset="1" {...stylex.props(styles.flapFoot)} />
        </linearGradient>
      </defs>
      <g {...stylex.props(styles.whole)}>
        <path
          d={WALL}
          fill={`url(#${id}-wall)`}
          {...stylex.props(styles.board)}
        />
        <g {...stylex.props(styles.moving, styles.behind)}>
          <rect
            height="47"
            rx="3"
            width="78"
            x="13"
            y="12"
            {...stylex.props(styles.shade)}
          />
          <rect
            height="47"
            rx="3"
            width="78"
            x="13"
            y="11"
            {...stylex.props(styles.sheetBehind)}
          />
        </g>
        <g {...stylex.props(styles.moving, styles.front)}>
          <rect
            height="47"
            rx="3"
            width="86"
            x="9"
            y="16"
            {...stylex.props(styles.shade)}
          />
          <rect
            height="47"
            rx="3"
            width="86"
            x="9"
            y="15"
            {...stylex.props(styles.sheet)}
          />
          <path
            d="M16 18.5H41"
            opacity=".65"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth="1.7"
          />
          <path
            d="M16 22h59m-59 3h66m-66 3h50m-50 3h62"
            opacity=".32"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth=".9"
          />
        </g>
        <g {...stylex.props(styles.moving, styles.flap)}>
          <path
            d={FLAP}
            fill={`url(#${id}-flap)`}
            {...stylex.props(styles.board)}
          />
          <path
            d={FLAP}
            transform="translate(.72 1) scale(.986 .97)"
            {...stylex.props(styles.light)}
          />
          <rect
            height="14"
            rx="2.5"
            width="42"
            x="12"
            y="34"
            {...stylex.props(styles.sheet)}
          />
          <path d="M17 39.5h23M17 43h14" {...stylex.props(styles.rule)} />
        </g>
      </g>
    </svg>
  );
};

/** One folder: the whole tile is its link, named by its words. */
export const FolderTile = ({
  folder,
  scope,
}: {
  folder: Folder;
  scope: LibraryScope;
}) => (
  <Link
    search={searchIn(scope, { folder: folder.id })}
    to="/brain-look"
    {...stylex.props(styles.tile, folderTileMarker, focusRing)}
  >
    <FolderArt />
    <span {...stylex.props(styles.name)}>{folder.title}</span>
  </Link>
);
