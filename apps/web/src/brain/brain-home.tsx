import { colors, media, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";
import type { ReactNode } from "react";

import { escapeMarkdown } from "./brain-markdown.ts";
import { brainSections, findFolder, shownCount } from "./brain-sections.ts";
import { folderTree, groupLabel } from "./brain.ts";
import type { Brain, Group } from "./brain.ts";
import { graph } from "./graph.stylex.ts";

// The brain's home and the pictures of its parts, as the prototype draws
// them (`components/brain-home.tsx`).

/* ── Pictures ────────────────────────────────────────────────────────────────────────────────── */

// The brain's own hues (graph.stylex.ts): the
// library has no names for them. A pale ground is the hue at 10%, its grid at 30%.
const hues = stylex.create({
  companyGround: { backgroundColor: colors.muted },
  companyGrid: { stroke: colors.border },
  companyInk: { color: colors.foreground },
  visionGround: {
    backgroundColor: `color-mix(in oklab, ${graph.vision} 10%, transparent)`,
  },
  visionGrid: {
    stroke: `color-mix(in oklab, ${graph.vision} 30%, transparent)`,
  },
  visionInk: { color: graph.vision },
  teamsGround: {
    backgroundColor: `color-mix(in oklab, ${graph.teams} 10%, transparent)`,
  },
  teamsGrid: {
    stroke: `color-mix(in oklab, ${graph.teams} 30%, transparent)`,
  },
  teamsInk: { color: graph.teams },
  toolsGround: {
    backgroundColor: `color-mix(in oklab, ${graph.tools} 10%, transparent)`,
  },
  toolsGrid: {
    stroke: `color-mix(in oklab, ${graph.tools} 30%, transparent)`,
  },
  toolsInk: { color: graph.tools },
  statementsGround: {
    backgroundColor: `color-mix(in oklab, ${graph.statements} 10%, transparent)`,
  },
  statementsGrid: {
    stroke: `color-mix(in oklab, ${graph.statements} 30%, transparent)`,
  },
  statementsInk: { color: graph.statements },
  candidatesGround: {
    backgroundColor: `color-mix(in oklab, ${graph.candidates} 10%, transparent)`,
  },
  candidatesGrid: {
    stroke: `color-mix(in oklab, ${graph.candidates} 30%, transparent)`,
  },
  candidatesInk: { color: graph.candidates },
  gapsGround: {
    backgroundColor: `color-mix(in oklab, ${graph.gaps} 10%, transparent)`,
  },
  gapsGrid: {
    stroke: `color-mix(in oklab, ${graph.gaps} 30%, transparent)`,
  },
  gapsInk: { color: graph.gaps },
  sourcesInk: { color: colors.mutedForeground },
});

/** The StyleX styles of one group's colours. */
interface Tone {
  ground: stylex.StaticStyles;
  grid: stylex.StaticStyles;
  ink: stylex.StaticStyles;
}

/** Each group's colours: a pale ground, the grid on it, and an icon's ink. */
export const tone: Record<Group, Tone> = {
  company: {
    ground: hues.companyGround,
    grid: hues.companyGrid,
    ink: hues.companyInk,
  },
  vision: {
    ground: hues.visionGround,
    grid: hues.visionGrid,
    ink: hues.visionInk,
  },
  teams: {
    ground: hues.teamsGround,
    grid: hues.teamsGrid,
    ink: hues.teamsInk,
  },
  tools: {
    ground: hues.toolsGround,
    grid: hues.toolsGrid,
    ink: hues.toolsInk,
  },
  statements: {
    ground: hues.statementsGround,
    grid: hues.statementsGrid,
    ink: hues.statementsInk,
  },
  candidates: {
    ground: hues.candidatesGround,
    grid: hues.candidatesGrid,
    ink: hues.candidatesInk,
  },
  gaps: {
    ground: hues.gapsGround,
    grid: hues.gapsGrid,
    ink: hues.gapsInk,
  },
  sources: {
    ground: hues.companyGround,
    grid: hues.companyGrid,
    ink: hues.sourcesInk,
  },
};

const styles = stylex.create({
  // A pale field; on a block the card's media around it fades it while the block is pointed at.
  panel: {
    position: "relative",
    overflow: "hidden",
    borderRadius: radius.base,
    cornerShape: radius.shape,
    height: `calc(2 * ${space["20"]})`,
  },
  panelShort: { height: `calc(${space["24"]} + ${space["4"]})` },
  grid: { position: "absolute", inset: 0, width: "100%", height: "100%" },
  middle: {
    position: "absolute",
    inset: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  // The home: a block for each part of the brain.
  blocks: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.sm]: "repeat(2, minmax(0, 1fr))",
      [media.xl]: "repeat(3, minmax(0, 1fr))",
    },
    columnGap: space["6"],
    rowGap: space["8"],
  },
  // A block's name, with how many it holds at the far end.
  nameRow: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["3"],
    minWidth: 0,
    marginTop: space["2"],
  },
  count: { flexShrink: 0, fontVariantNumeric: "tabular-nums" },
});

/** The grid of blocks and a block's name row, for a part's own page. */
export const blockStyles = {
  nameRow: styles.nameRow,
  count: styles.count,
  blocks: styles.blocks,
} as const;

/** A pale field with a dashed grid, the drawing in the middle. A note's block uses a shorter one. */
export const Panel = ({
  group,
  short = false,
  children,
}: {
  group: Group;
  short?: boolean;
  children: ReactNode;
}) => {
  const id = useId();
  const colours = tone[group];
  return (
    <div
      {...stylex.props(
        styles.panel,
        short && styles.panelShort,
        colours.ground
      )}
    >
      <svg aria-hidden="true" {...stylex.props(styles.grid)}>
        <defs>
          <pattern height="28" id={id} patternUnits="userSpaceOnUse" width="28">
            <path
              d="M28 0H0V28"
              fill="none"
              strokeDasharray="3 3"
              strokeWidth="1"
              {...stylex.props(colours.grid)}
            />
          </pattern>
        </defs>
        <rect fill={`url(#${id})`} height="100%" width="100%" />
      </svg>
      <div {...stylex.props(styles.middle)}>{children}</div>
    </div>
  );
};

/* ── The home ─────────────────────────────────────────────────────────────────────────────────── */

/**
 * The company's page, the brain's home, as a Brain page's text: how the brain works in a few
 * sentences, then a section for each part of it, its name a link to the part's page, with how many
 * notes it holds. The company's own words stay plain: in its name a team such as Finance would
 * read as a link.
 */
export const useCompanyText = (brain: Brain): string => {
  const { t, i18n } = useLingui();
  const company = brain.notes.find((note) => note.kind === "company");
  const tree = folderTree(brain.notes);
  const sections = brainSections.flatMap((section) => {
    const folder = findFolder(tree, section.key);
    if (!folder) {
      return [];
    }
    const name = escapeMarkdown(i18n._(groupLabel[section.group]));
    const count = shownCount(folder);
    return [
      `## [${name}](/brain/sections/${section.slug})`,
      t`${plural(count, { one: "# note", other: "# notes" })}`,
    ];
  });
  return [...(company?.article ?? []).map(escapeMarkdown), ...sections].join(
    "\n\n"
  );
};
