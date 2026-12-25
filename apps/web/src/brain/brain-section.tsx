import type { Workspace } from "@grasp-os/shared/brain";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { AppShellNavRow } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import {
  AppWindowIcon,
  BrainIcon,
  BuildingIcon,
  FolderIcon,
  MessageCircleIcon,
  SparklesIcon,
  StickyNoteIcon,
  UsersIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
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
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useLocation, useMatch } from "@tanstack/react-router";
import { lazy, Suspense, useId, useState } from "react";

import type { SidebarSection } from "../frame/sidebar.tsx";
import { UnmarkedLink } from "../frame/unmarked-link.tsx";
import { WayOut } from "../frame/way-out.tsx";
import type { Outside } from "../frame/way-out.tsx";
import {
  atlasOf,
  spaceNamed,
  spacePageCount,
  spacesOf,
  TEAM_FOLDER,
} from "./brain-atlas.ts";
import { BrainTree } from "./brain-tree.tsx";
import type { TreeNode } from "./brain-tree.tsx";
import type { Note } from "./brain.ts";

// Loads the first time it opens: this section is in the sidebar of every page.
const OrganizeSpacesDialog = lazy(async () => {
  const { OrganizeSpacesDialog: dialog } =
    await import("./organize-spaces-dialog.tsx");
  return { default: dialog };
});

const styles = stylex.create({
  spacesWrap: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
  },
  spacesHead: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    paddingBlockEnd: space["1"],
    paddingInline: size.sidebarRowInline,
  },
  spacesLabel: {
    flexShrink: 0,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: colors.sidebarSecondaryForeground,
  },
  spacesLine: {
    flexGrow: 1,
    minWidth: space["3"],
    height: size.hairline,
    backgroundColor: {
      default: colors.sidebarBorder,
      [media.forcedColors]: "CanvasText",
    },
  },
  organizeBtn: {
    flexShrink: 0,
    borderWidth: 0,
    paddingBlock: "2px",
    paddingInline: space["1"],
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: {
      default: colors.sidebarSecondaryForeground,
      ":hover": { default: null, [media.hover]: colors.sidebarForeground },
    },
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.sidebarAccent },
    },
    cursor: "pointer",
    transitionProperty: "color, background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  count: {
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: 1,
    color: colors.sidebarSecondaryForeground,
    fontVariantNumeric: "tabular-nums",
    fontWeight: font.weightNormal,
  },
});

const partIcon = (id: string): IconData =>
  id === "frontal" ? BuildingIcon : UsersIcon;

const noteItem = (note: Note): TreeNode => ({
  value: note.id,
  label: note.title,
  render: <UnmarkedLink params={{ noteId: note.id }} to="/brain/$noteId" />,
});

const partItems = (part: { notes: readonly Note[] }): TreeNode[] => {
  const shown = part.notes.filter(
    (note) =>
      note.kind !== "gap" &&
      note.kind !== "channel" &&
      (note.kind === "team" || note.path[0] !== TEAM_FOLDER)
  );
  return shown.map((note) => noteItem(note));
};

const activeSpaceValues = (
  items: readonly TreeNode[],
  current: string | null
): string[] => {
  if (current === null) {
    return [];
  }
  const match = items.find(
    (item) =>
      (item.children?.length ?? 0) > 0 &&
      (item.value === current ||
        item.children?.some((child) => child.value === current) === true)
  );
  return match === undefined ? [] : [match.value];
};

const SpacesTreeBlock = ({
  items,
  current,
  canOrganize,
  workspace,
}: {
  items: TreeNode[];
  current: string | null;
  canOrganize: boolean;
  workspace: Workspace;
}) => {
  const { t } = useLingui();
  const [organizeOpen, setOrganizeOpen] = useState(false);
  // Kept once opened, so it closes as a dialog does, not all at once.
  const [organized, setOrganized] = useState(false);
  const expanded = activeSpaceValues(items, current);
  const label = useId();

  return (
    <div {...stylex.props(styles.spacesWrap)}>
      <div {...stylex.props(styles.spacesHead)}>
        <span id={label} {...stylex.props(styles.spacesLabel)}>
          {t`Spaces`}
        </span>
        <span aria-hidden="true" {...stylex.props(styles.spacesLine)} />
        {canOrganize ? (
          <button
            onClick={() => {
              setOrganizeOpen(true);
              setOrganized(true);
            }}
            type="button"
            {...stylex.props(styles.organizeBtn, focusRing)}
          >
            {t`Organize`}
          </button>
        ) : null}
      </div>
      <BrainTree
        aria-labelledby={label}
        current={current}
        defaultExpanded={expanded}
        items={items}
        key={expanded[0] ?? "collapsed"}
      />
      {canOrganize && organized ? (
        <Suspense fallback={null}>
          <OrganizeSpacesDialog
            onOpenChange={setOrganizeOpen}
            open={organizeOpen}
            workspace={workspace}
          />
        </Suspense>
      ) : null}
    </div>
  );
};

const RESERVED_PATHS = new Set([
  "/brain/interviews",
  "/brain/memories",
  "/brain/opportunities",
  "/brain/skills",
  "/brain/sources",
]);

const noteIdFromPath = (pathname: string): string | undefined => {
  if (
    !pathname.startsWith("/brain/") ||
    pathname.startsWith("/brain/sections/") ||
    RESERVED_PATHS.has(pathname)
  ) {
    return undefined;
  }
  return decodeURIComponent(pathname.slice("/brain/".length));
};

const buildLibraryRows = (
  pathname: string,
  sourceCount: number,
  admin: boolean,
  labels: {
    sources: string;
    memories: string;
    skills: string;
    opportunities: string;
    interviews: string;
  }
): AppShellNavRow[] => {
  const row = (
    label: string,
    icon: IconData,
    to:
      | "/brain/interviews"
      | "/brain/memories"
      | "/brain/opportunities"
      | "/brain/skills"
      | "/brain/sources",
    badge?: number
  ): AppShellNavRow => ({
    id: to,
    label,
    icon,
    render: <Link to={to} />,
    current: pathname === to,
    ...(badge !== undefined && badge > 0 ? { badge: String(badge) } : {}),
  });
  return [
    row(labels.sources, FolderIcon, "/brain/sources", sourceCount),
    row(labels.memories, StickyNoteIcon, "/brain/memories"),
    row(labels.skills, ZapIcon, "/brain/skills"),
    ...(admin
      ? [
          row(labels.opportunities, SparklesIcon, "/brain/opportunities"),
          row(labels.interviews, MessageCircleIcon, "/brain/interviews"),
        ]
      : []),
  ];
};

/**
 * The Brain's single drilled-in sidebar: Library references (Sources, Memories,
 * Skills, and for an admin Opportunities and the onboarding's Interviews) on
 * top, followed by company Spaces below (collapsed by default except the Space
 * containing the active page, with permission-gated Organize for admins).
 */
export const useBrainSection = (
  identity: Identity,
  outside: Outside | undefined
): SidebarSection | undefined => {
  const { t } = useLingui();
  const { pathname, search } = useLocation();
  const match = useMatch({ from: "/_shell/brain", shouldThrow: false });
  if (pathname !== "/brain" && !pathname.startsWith("/brain/")) {
    return undefined;
  }
  const loaded = match?.loaderData;
  const read = loaded?.state === "ready" ? loaded.data : undefined;
  if (read === undefined) {
    return undefined;
  }
  const { workspace, brain } = read;
  const atlas = atlasOf(workspace, brain);
  const noteId = noteIdFromPath(pathname);

  const toolCount = brain.notes.filter(
    (note) => note.kind === "tool" || note.kind === "app"
  ).length;
  const sourceCount = brain.notes.filter(
    (note) => note.kind === "source"
  ).length;

  // Every space by its own id, an empty one too: the atlas's four lobes are its own alone.
  const spaces: TreeNode[] = spacesOf(workspace, atlas)
    .filter((each) => each.id !== "stem" && each.name !== "")
    .map((each) => {
      const count = spacePageCount(each);
      return {
        value: each.id,
        label: each.name,
        icon: partIcon(each.id),
        render: <UnmarkedLink search={{ space: each.id }} to="/brain" />,
        ...(count > 0
          ? { end: <span {...stylex.props(styles.count)}>{count}</span> }
          : {}),
        children: partItems(each),
      };
    });

  if (toolCount > 0) {
    spaces.push({
      value: "tools",
      label: t`Tools & Systems`,
      icon: AppWindowIcon,
      render: (
        <UnmarkedLink
          params={{ sectionId: "tools" }}
          to="/brain/sections/$sectionId"
        />
      ),
      end: <span {...stylex.props(styles.count)}>{toolCount}</span>,
    });
  }

  // The space the page shows: an id no space has shows the overview, so the overview is marked.
  const spaceShown =
    pathname === "/brain"
      ? spaceNamed(workspace, atlas, search.space)?.id
      : undefined;
  const isToolsSection = pathname === "/brain/sections/tools";
  const overview = pathname === "/brain" && spaceShown === undefined;
  // The stem is the sources' space, which the tree leaves out: its address marks Sources.
  const inStem = spaceShown === "stem";
  const activeTreeKey = isToolsSection
    ? "tools"
    : (noteId ?? (inStem ? undefined : spaceShown) ?? null);
  const admin = isAdmin(identity.role);

  return {
    id: "brain",
    title: t`Brain`,
    icon: BrainIcon,
    home: (lead, title) => (
      <Link activeOptions={{ exact: true }} to="/brain">
        {lead}
        {title}
      </Link>
    ),
    homeCurrent: overview,
    back: {
      label: t`Back`,
      link: <WayOut outside={outside} />,
    },
    groups: [
      {
        id: "library",
        rows: buildLibraryRows(
          inStem ? "/brain/sources" : pathname,
          sourceCount,
          admin,
          {
            sources: t({
              message: "Sources",
              context: "the Brain's sources page",
            }),
            memories: t({
              message: "Memories",
              context: "the Brain's memories page",
            }),
            skills: t({
              message: "Skills",
              context: "the Brain's skills page",
            }),
            opportunities: t({
              message: "Opportunities",
              context: "the Brain's opportunities page",
            }),
            interviews: t`Interviews`,
          }
        ),
      },
      {
        id: "spaces",
        rows: [],
        content: (
          <SpacesTreeBlock
            canOrganize={admin}
            current={activeTreeKey}
            items={spaces}
            workspace={workspace}
          />
        ),
      },
    ],
    navLabel: t`The Brain's pages`,
  };
};
