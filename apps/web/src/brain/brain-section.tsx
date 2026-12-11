import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { AppShellNavRow } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import { SidebarGroupLabel } from "@grasp-os/ui/components/sidebar";
import {
  AppWindowIcon,
  BrainIcon,
  BuildingIcon,
  FolderIcon,
  InboxIcon,
  MessageCircleIcon,
  RocketIcon,
  SparklesIcon,
  StickyNoteIcon,
  UsersIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useLocation, useMatch } from "@tanstack/react-router";
import { useId } from "react";

import type { SidebarSection } from "../frame/sidebar.tsx";
import { UnmarkedLink } from "../frame/unmarked-link.tsx";
import { WayOut } from "../frame/way-out.tsx";
import type { Outside } from "../frame/way-out.tsx";
import { atlasOf, TEAM_FOLDER } from "./brain-atlas.ts";
import type { Atlas, AtlasRegion, RegionId } from "./brain-atlas.ts";
import { inCompanyOrder, openUnder, TOOLS } from "./brain-counts.ts";
import { findFolder } from "./brain-sections.ts";
import { BrainTree } from "./brain-tree.tsx";
import type { TreeNode } from "./brain-tree.tsx";
import { folderTree } from "./brain.ts";
import type { Folder, Note } from "./brain.ts";
import { Mark, OpenCount } from "./region-marks.tsx";

// The Brain as the sidebar's section while the person is in it, as Settings
// and an agent are (frame/app-sidebar.tsx): its name first, a press
// of its own that opens the Brain's overview, then Back to the page they
// came from, the Brain's own pages, and each part of the brain as the
// reference's sidebar tree (brain-tree.tsx), what it holds a branch under it. The sidebar
// draws it, in place of a second column of the Brain's own. An admin
// renames a part and moves a team on the map. What it shows is what the
// brain's layout read: no read of its own.

/** Each part's icon: the board's goals, the teams in a lobe, and what came in. */
const partIcon = (id: RegionId): IconData => {
  if (id === "frontal") {
    return RocketIcon;
  }
  return id === "stem" ? InboxIcon : UsersIcon;
};

/** A note as an item under its part: it opens the note's page. At its end, the questions still open under it. */
const noteItem = (note: Note, atlas: Atlas): TreeNode => {
  const open = openUnder(atlas, note.id);
  return {
    value: note.id,
    label: note.title,
    render: <UnmarkedLink params={{ noteId: note.id }} to="/brain/$noteId" />,
    ...(open > 0 ? { end: <OpenCount count={open} /> } : {}),
  };
};

/**
 * What a part holds, as its items: in front, the vision and the goals; in a
 * lobe, each team; at the stem, the folders of what came in, each opening
 * its own page where it has one.
 */
const partItems = (
  region: AtlasRegion,
  tree: Folder,
  atlas: Atlas
): TreeNode[] => {
  if (region.id === "stem") {
    const folders = findFolder(tree, "Sources")?.folders ?? [];
    return folders.flatMap((folder) =>
      folder.note === undefined ? [] : [noteItem(folder.note, atlas)]
    );
  }
  const shown = region.notes.filter(
    (note) => note.kind === "team" || note.path[0] !== TEAM_FOLDER
  );
  return shown.map((note) => noteItem(note, atlas));
};

const styles = stylex.create({
  words: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  key: { display: "inline-flex", alignItems: "center", gap: space["1"] },
});

/** The parts of the brain, under their label, which names once what the count at a row's end is: questions still open. */
const InTheBrain = ({
  parts,
  current,
}: {
  parts: TreeNode[];
  current: string | null;
}) => {
  const { t } = useLingui();
  const labelId = useId();
  return (
    <>
      <SidebarGroupLabel id={labelId}>
        <span {...stylex.props(styles.words)}>{t`In the brain`}</span>
        <span aria-hidden="true" {...stylex.props(styles.key)}>
          <Mark state="open" />
          {t({
            message: "still open",
            context: "the sidebar's key: the count at a row's end",
          })}
        </span>
      </SidebarGroupLabel>
      <BrainTree
        aria-labelledby={labelId}
        current={current}
        defaultExpanded={parts.map((part) => part.value)}
        items={parts}
      />
    </>
  );
};

/**
 * The Brain's pages and parts, as the sidebar's section; undefined outside
 * the Brain. Opportunities (GRA-1750) and the onboarding's interviews are
 * an admin's: nobody else gets their rows.
 */
export const useBrainSection = (
  identity: Identity,
  outside: Outside | undefined
): SidebarSection | undefined => {
  const { t } = useLingui();
  const { pathname, search } = useLocation();
  const match = useMatch({ from: "/_shell/brain", shouldThrow: false });
  // Only while a page of the Brain is being opened or shows: leaving it,
  // the sidebar's own list marks the page being opened.
  if (pathname !== "/brain" && !pathname.startsWith("/brain/")) {
    return undefined;
  }
  const loaded = match?.loaderData;
  const read = loaded?.state === "ready" ? loaded.data : undefined;
  if (read === undefined) {
    return undefined;
  }
  const { workspace, brain, syncs } = read;
  // The connections whose sync stopped on something a person has to do
  // (connect it again, have it allowed): the Sources page says what.
  const stopped = (syncs ?? []).filter(
    ({ attention }) => attention !== null
  ).length;
  const atlas = atlasOf(workspace, brain);
  const tree = folderTree(brain.notes);
  const noteId = pathname.startsWith("/brain/")
    ? decodeURIComponent(pathname.slice("/brain/".length))
    : undefined;
  const company = brain.notes.find((note) => note.kind === "company");
  const page = (
    label: string,
    icon: IconData,
    to:
      | "/brain/interviews"
      | "/brain/memories"
      | "/brain/opportunities"
      | "/brain/skills"
      | "/brain/sources"
  ): AppShellNavRow => ({
    id: to,
    label,
    icon,
    render: <Link to={to} />,
    current: pathname === to,
  });
  const parts: TreeNode[] = [
    ...inCompanyOrder(atlas)
      .filter((region) => region.notes.length > 0 || region.id === "stem")
      .map((region) => ({
        value: region.id,
        label: region.name,
        icon: partIcon(region.id),
        render: <UnmarkedLink search={{ region: region.id }} to="/brain" />,
        ...(region.open.length > 0
          ? { end: <OpenCount count={region.open.length} /> }
          : {}),
        children: partItems(region, tree, atlas),
      })),
    // The questions about tools alone, which belong to no region: counted on a row of their own, as beside the brain, leading to the list of tools.
    ...(atlas.tools.open.length > 0
      ? [
          {
            value: TOOLS,
            label: t`Tools`,
            icon: AppWindowIcon,
            render: (
              <UnmarkedLink
                params={{ sectionId: TOOLS }}
                to="/brain/sections/$sectionId"
              />
            ),
            end: <OpenCount count={atlas.tools.open.length} />,
          },
        ]
      : []),
  ];
  const regionShown =
    pathname === "/brain" && typeof search.region === "string"
      ? search.region
      : undefined;
  const overview = pathname === "/brain" && regionShown === undefined;
  const toolsShown =
    pathname === `/brain/sections/${TOOLS}` ? TOOLS : undefined;
  return {
    id: "brain",
    title: t`Brain`,
    icon: BrainIcon,
    // Its name opens the Brain's overview: no Overview row of its own.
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
        id: "pages",
        rows: [
          ...(company === undefined
            ? []
            : [
                {
                  label: company.title,
                  id: company.id,
                  icon: BuildingIcon,
                  render: (
                    <Link params={{ noteId: company.id }} to="/brain/$noteId" />
                  ),
                  current: noteId === company.id,
                },
              ]),
          {
            ...page(
              t({ message: "Sources", context: "the Brain's sources page" }),
              FolderIcon,
              "/brain/sources"
            ),
            ...(stopped > 0
              ? {
                  count: stopped,
                  countText: t`${plural(stopped, {
                    one: "# connection needs attention",
                    other: "# connections need attention",
                  })}`,
                }
              : {}),
          },
          page(
            t({ message: "Memories", context: "the Brain's memories page" }),
            StickyNoteIcon,
            "/brain/memories"
          ),
          page(
            t({ message: "Skills", context: "the Brain's skills page" }),
            ZapIcon,
            "/brain/skills"
          ),
          ...(isAdmin(identity.role)
            ? [
                page(
                  t({
                    message: "Opportunities",
                    context: "the Brain's opportunities page",
                  }),
                  SparklesIcon,
                  "/brain/opportunities"
                ),
                page(t`Interviews`, MessageCircleIcon, "/brain/interviews"),
              ]
            : []),
        ],
      },
      {
        id: "tree",
        rows: [],
        content: (
          <InTheBrain
            current={toolsShown ?? noteId ?? regionShown ?? null}
            parts={parts}
          />
        ),
      },
    ],
    navLabel: t`The Brain's pages`,
  };
};
