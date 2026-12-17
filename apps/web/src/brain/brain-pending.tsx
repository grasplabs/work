import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import {
  media,
  radius,
  size,
  space,
  colors,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

import { useOpenedAt } from "../current-page.ts";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { useSkeletonReveal } from "../frame/delayed-skeleton.ts";
import { BrainCrumb } from "./brain-crumb.tsx";
import { brainStyles } from "./brain-styles.ts";
import { InterviewsLoading } from "./interviews-loading.tsx";
import { OpportunitiesPending } from "./opportunities-frame.tsx";
import { PageSkeletonCards, PageSkeletonList } from "./page-skeletons.tsx";
import { MemoriesHead, SkillsHead, SourcesHead } from "./shelf-head.tsx";

// The Brain while its records are read on the way in (the layout's
// loader, which every page of it waits for): the page the address names,
// its title as it will stand where it is known, and the rest in the shape
// it will have, so nothing moves when it arrives. The map is a canvas: it
// waits blank.

const styles = stylex.create({
  // A shelf's parts a calm step apart, as shelf-parts.tsx's page.
  shelf: { gap: space["6"] },
  // A note's page, in its reading column with room before it for a gutter.
  notePage: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: {
      default: `calc(44rem + ${space["16"]})`,
      [media.maxSm]: "44rem",
    },
    marginInline: "auto",
    paddingBlockStart: { default: space["8"], [media.maxSm]: space["2"] },
    paddingInlineStart: { default: space["16"], [media.maxSm]: 0 },
  },
  // Its text, as paragraphs of lines, the last line of each shorter.
  paragraphs: {
    display: "grid",
    gap: space["4"],
    maxWidth: "42rem",
    marginBlockStart: space["6"],
  },
  paragraph: { display: "grid" },
  last: { width: "60%" },
  // The search field, empty.
  search: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    display: "flex",
    alignItems: "center",
    boxSizing: "border-box",
    width: "100%",
    height: size.controlDefault,
    paddingInlineStart: space["3"],
    borderRadius: radius.full,
    cornerShape: "round",
    boxShadow: `inset 0 0 0 1px ${colors.input}`,
    color: colors.mutedForeground,
  },
  // A shelf's search, at the end of its row: the width it has beside the pills.
  searchAtEnd: { maxWidth: "21rem", marginInlineStart: "auto" },
});

/** Lines a paragraph of a note's text takes while it waits. */
const LINES = [3, 2];

/** The Brain's page the address names, as the layout lays it out. */
type BrainPage =
  | "map"
  | "memories"
  | "skills"
  | "opportunities"
  | "interviews"
  | "sources"
  | "section"
  | "note";

/**
 * Which of the Brain's pages the address names: the page being opened,
 * whose skeleton this is, as the page shown is still the last one until
 * the brain is read.
 */
const useBrainPage = (): BrainPage => {
  const opened = useOpenedAt();
  const at = (to: string) => opened({ to }) !== false;
  if (at("/brain/memories")) {
    return "memories";
  }
  if (at("/brain/skills")) {
    return "skills";
  }
  if (at("/brain/opportunities")) {
    return "opportunities";
  }
  if (at("/brain/interviews")) {
    return "interviews";
  }
  if (at("/brain/sources")) {
    return "sources";
  }
  if (opened({ to: "/brain/sections/$sectionId" }) !== false) {
    return "section";
  }
  return at("/brain") ? "map" : "note";
};

/** A note's page before it arrives: its title, then its text. */
const NotePending = () => (
  <div {...stylex.props(brainStyles.pane)}>
    <div
      aria-busy="true"
      {...stylex.props(styles.notePage, useSkeletonReveal("brain"))}
    >
      <PageHeader loading title="" />
      <div aria-hidden="true" {...stylex.props(styles.paragraphs)}>
        {LINES.map((lines, index) => (
          <div key={index} {...stylex.props(styles.paragraph)}>
            {Array.from({ length: lines }, (_, line) => (
              <Skeleton
                key={line}
                {...(line === lines - 1 ? { style: styles.last } : {})}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  </div>
);

/** The heads of the shelves, known before the Brain is read. */
const HEADS = {
  memories: MemoriesHead,
  skills: SkillsHead,
  sources: SourcesHead,
};

/** A shelf before its cards: its real head, its search's room, and its cards' own boxes. */
const ShelfPending = ({ page }: { page: keyof typeof HEADS }) => {
  const Head = HEADS[page];
  const reveal = useSkeletonReveal("brain");
  return (
    <div {...stylex.props(brainStyles.pane)}>
      <div {...stylex.props(brainStyles.wideColumn, styles.shelf)}>
        <Head />
        <div
          aria-hidden="true"
          {...stylex.props(styles.search, styles.searchAtEnd, reveal)}
        >
          <Icon icon={SearchIcon} />
        </div>
        <PageSkeletonCards />
      </div>
    </div>
  );
};

/** The page's own placeholder, in its column; the map is a canvas, drawn when it comes. */
const BrainBody = ({ page }: { page: BrainPage }) => {
  switch (page) {
    case "map": {
      return null;
    }
    case "note": {
      return <NotePending />;
    }
    case "interviews": {
      return <InterviewsLoading />;
    }
    case "opportunities": {
      return <OpportunitiesPending />;
    }
    case "section": {
      // A list's search under its title, then its rows.
      return (
        <div {...stylex.props(brainStyles.pane)}>
          <div {...stylex.props(brainStyles.wideColumn)}>
            <PageSkeletonList
              rows={8}
              toolbar={
                <div aria-hidden="true" {...stylex.props(styles.search)}>
                  <Icon icon={SearchIcon} />
                </div>
              }
            />
          </div>
        </div>
      );
    }
    case "memories":
    case "skills":
    case "sources": {
      return <ShelfPending page={page} />;
    }
    default: {
      return page satisfies never;
    }
  }
};

/**
 * The Brain while its records are read on the way in: the page the
 * address names, calmly inset without a top bar.
 */
export const BrainPending = () => {
  const page = useBrainPage();
  return (
    <div
      {...stylex.props(
        page === "map"
          ? brainStyles.canvasBody
          : [brainStyles.body, calmPageStyles.clearance]
      )}
    >
      <div {...stylex.props(brainStyles.page)}>
        {page === "note" || page === "map" ? null : <BrainCrumb />}
        <BrainBody page={page} />
      </div>
    </div>
  );
};
