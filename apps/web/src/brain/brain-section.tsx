import type { Workspace } from "@grasp-os/shared/brain";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { AppShellNavRow } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import {
  AppWindowIcon,
  BrainIcon,
  BuildingIcon,
  FolderIcon,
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
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useLocation, useMatch } from "@tanstack/react-router";
import { useState } from "react";

import type { SidebarSection } from "../frame/sidebar.tsx";
import { UnmarkedLink } from "../frame/unmarked-link.tsx";
import { WayOut } from "../frame/way-out.tsx";
import type { Outside } from "../frame/way-out.tsx";
import { atlasOf, spacePageCount, TEAM_FOLDER } from "./brain-atlas.ts";
import type { AtlasRegion, RegionId } from "./brain-atlas.ts";
import { BrainTree } from "./brain-tree.tsx";
import type { TreeNode } from "./brain-tree.tsx";
import type { Note } from "./brain.ts";
import { OrganizeSpacesDialog } from "./organize-spaces-dialog.tsx";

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

const partIcon = (id: RegionId): IconData =>
  id === "frontal" ? BuildingIcon : UsersIcon;

const noteItem = (note: Note): TreeNode => ({
  value: note.id,
  label: note.title,
  render: <UnmarkedLink params={{ noteId: note.id }} to="/brain/$noteId" />,
});

const partItems = (region: AtlasRegion): TreeNode[] => {
  const shown = region.notes.filter(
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
  const expanded = activeSpaceValues(items, current);

  return (
    <div {...stylex.props(styles.spacesWrap)}>
      <div {...stylex.props(styles.spacesHead)}>
        <span {...stylex.props(styles.spacesLabel)}>{t`Spaces`}</span>
        <span aria-hidden="true" {...stylex.props(styles.spacesLine)} />
        {canOrganize ? (
          <button
            onClick={() => {
              setOrganizeOpen(true);
            }}
            type="button"
            {...stylex.props(styles.organizeBtn, focusRing)}
          >
            {t`Organize`}
          </button>
        ) : null}
      </div>
      <BrainTree
        aria-label={t`Spaces`}
        current={current}
        defaultExpanded={expanded}
        items={items}
        key={expanded[0] ?? "collapsed"}
      />
      {canOrganize ? (
        <OrganizeSpacesDialog
          onOpenChange={setOrganizeOpen}
          open={organizeOpen}
          workspace={workspace}
        />
      ) : null}
    </div>
  );
};

const RESERVED_PATHS = new Set([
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
  stopped: number,
  stoppedText: string | undefined,
  admin: boolean,
  labels: {
    sources: string;
    memories: string;
    skills: string;
    opportunities: string;
  }
): AppShellNavRow[] => {
  const row = (
    label: string,
    icon: IconData,
    to:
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
    {
      ...row(
        labels.sources,
        FolderIcon,
        "/brain/sources",
        stopped > 0 ? undefined : sourceCount
      ),
      ...(stopped > 0
        ? {
            count: stopped,
            ...(stoppedText === undefined ? {} : { countText: stoppedText }),
          }
        : {}),
    },
    row(labels.memories, StickyNoteIcon, "/brain/memories"),
    row(labels.skills, ZapIcon, "/brain/skills"),
    ...(admin
      ? [row(labels.opportunities, SparklesIcon, "/brain/opportunities")]
      : []),
  ];
};

/**
 * The Brain's single drilled-in sidebar: Library references (Sources, Memories,
 * Skills, Opportunities) on top, followed by company Spaces below
 * (collapsed by default except the Space containing the active page, with
 * permission-gated Organize for admins).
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
  const { workspace, brain, syncs } = read;
  const stopped = (syncs ?? []).filter(
    ({ attention }) => attention !== null
  ).length;
  const stoppedText =
    stopped > 0
      ? t`${plural(stopped, {
          one: "# connection needs attention",
          other: "# connections need attention",
        })}`
      : undefined;
  const atlas = atlasOf(workspace, brain);
  const noteId = noteIdFromPath(pathname);

  const toolCount = brain.notes.filter(
    (note) => note.kind === "tool" || note.kind === "app"
  ).length;
  const sourceCount = brain.notes.filter(
    (note) => note.kind === "source"
  ).length;

  const spaces: TreeNode[] = atlas.regions
    .filter((region) => region.id !== "stem" && region.name !== "")
    .map((region) => {
      const count = spacePageCount(region);
      return {
        value: region.id,
        label: region.name,
        icon: partIcon(region.id),
        render: <UnmarkedLink search={{ region: region.id }} to="/brain" />,
        ...(count > 0
          ? { end: <span {...stylex.props(styles.count)}>{count}</span> }
          : {}),
        children: partItems(region),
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

  const regionShown =
    pathname === "/brain" && typeof search.region === "string"
      ? search.region
      : undefined;
  const isToolsSection = pathname === "/brain/sections/tools";
  const overview = pathname === "/brain" && regionShown === undefined;
  const activeTreeKey = isToolsSection
    ? "tools"
    : (noteId ?? regionShown ?? null);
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
          pathname,
          sourceCount,
          stopped,
          stoppedText,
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
