import {
  BrainIcon,
  BuildingIcon,
  FolderIcon,
  FolderKanbanIcon,
  InboxIcon,
  ListChecksIcon,
  LockIcon,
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
import { MountainIcon } from "@hugeicons/core-free-icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useLocation, useMatch } from "@tanstack/react-router";
import { useId } from "react";

import { BrainTree } from "../brain/brain-tree.tsx";
import type { TreeNode } from "../brain/brain-tree.tsx";
import type { SidebarSection } from "../frame/sidebar.tsx";
import { UnmarkedLink } from "../frame/unmarked-link.tsx";
import { WayOut } from "../frame/way-out.tsx";
import type { Outside } from "../frame/way-out.tsx";
import { useMediaQuery } from "../use-media-query.ts";
import type { Folder, LibraryScope } from "./contract.ts";
import { homes, islandShown, searchIn, SOURCES } from "./place.ts";
import type { Section } from "./place.ts";

// The library's level of the product's sidebar (frame/sidebar.tsx), its one
// navigation: the island, the company's sections and the reader's own
// folders, each a tree as the Brain's spaces are, then the sources and the
// skills. Only the section the reader is in is open, and one with more
// folders than a sidebar can list shows the open folder alone: its page
// lists them all.

const styles = stylex.create({
  shelf: { display: "flex", flexDirection: "column", gap: space["1"] },
  head: {
    alignSelf: "flex-start",
    paddingBlock: "2px",
    marginInline: `calc(${size.sidebarRowInline} - ${space["1"]})`,
    paddingInline: space["1"],
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    textDecoration: "none",
    color: {
      default: colors.sidebarSecondaryForeground,
      ':is([aria-current="page"])': colors.sidebarForeground,
      ":hover": { default: null, [media.hover]: colors.sidebarForeground },
    },
    transitionProperty: "color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
});

/** The company's sections' icons, by their stable ids. */
const icons: Readonly<Record<string, IconData>> = {
  teams: UsersIcon,
  customers: BuildingIcon,
  projects: FolderKanbanIcon,
  playbooks: ListChecksIcon,
};

const nodeOf = (
  scope: LibraryScope,
  folder: Folder,
  rest: Pick<TreeNode, "icon" | "children"> = {}
): TreeNode => ({
  value: folder.id,
  label: folder.title,
  render: (
    <UnmarkedLink
      search={searchIn(scope, { folder: folder.id })}
      to="/brain-look"
    />
  ),
  ...rest,
});

/** One store's rows, under its name, which opens its home. */
const Shelf = ({
  scope,
  home,
  items,
  path,
}: {
  scope: LibraryScope;
  home: Folder;
  items: TreeNode[];
  /** The folders open in this store, outermost first. */
  path: readonly Folder[];
}) => {
  const label = useId();
  const here = path.at(-1)?.id ?? null;
  const open = items.find(
    (item) => item.value === path[0]?.id && item.children !== undefined
  );
  return (
    <div {...stylex.props(styles.shelf)}>
      <Link
        activeOptions={{ exact: true }}
        aria-current={here === home.id ? "page" : undefined}
        id={label}
        search={searchIn(scope, { folder: home.id })}
        to="/brain-look"
        {...stylex.props(styles.head, focusRing)}
      >
        {home.title}
      </Link>
      <BrainTree
        aria-labelledby={label}
        current={here === home.id ? null : here}
        defaultExpanded={open === undefined ? [] : [open.value]}
        items={items}
        key={open?.value}
      />
    </div>
  );
};

/** The folders `section` shows: all of them, or of too many the open one. */
const childrenOf = (
  scope: LibraryScope,
  { folder, folders }: Section,
  path: readonly Folder[]
): TreeNode[] | undefined => {
  const [section, open] = path;
  const shown =
    folders ?? (section?.id === folder.id && open !== undefined ? [open] : []);
  return shown.length === 0
    ? undefined
    : shown.map((each) => nodeOf(scope, each));
};

/** `path` as a shelf shows it: the store's home is its name, not a row of its own. */
const onShelf = (
  path: readonly Folder[],
  scope: LibraryScope
): readonly Folder[] =>
  path.length > 1 && path[0]?.id === homes[scope] ? path.slice(1) : path;

export const useLookSection = (
  outside: Outside | undefined
): SidebarSection | undefined => {
  const { t } = useLingui();
  const { pathname } = useLocation();
  const phone = useMediaQuery("(width < 40rem)");
  const library = useMatch({
    from: "/_shell/brain-look",
    shouldThrow: false,
  })?.loaderData;
  const page = useMatch({ from: "/_shell/brain-look/", shouldThrow: false });
  if (pathname !== "/brain-look" || library === undefined) {
    return undefined;
  }
  const search = page?.search ?? {};
  const place =
    page?.loaderData?.state === "ready" ? page.loaderData.data : undefined;
  const whole =
    search.folder === undefined &&
    search.q === undefined &&
    islandShown(search, phone);
  const pathIn = (scope: LibraryScope): readonly Folder[] =>
    whole || place?.scope !== scope ? [] : place.path;
  const path = pathIn("company");
  const own = pathIn("personal");
  const company = library.company.find(
    ({ folder }) => folder.id === homes.company
  );
  const personal = library.personal.find(
    ({ folder }) => folder.id === homes.personal
  );
  const sources = library.company.find(({ folder }) => folder.id === SOURCES);
  // The company's own folders are its home's to list: the one open stands
  // first, as it has no section's row to be under.
  const inHome = path[0]?.id === homes.company ? path[1] : undefined;
  const sections: TreeNode[] = [
    ...(inHome === undefined
      ? []
      : [nodeOf("company", inHome, { icon: FolderIcon })]),
    ...library.company
      .filter((section) => section !== company && section !== sources)
      .map((section) =>
        nodeOf("company", section.folder, {
          icon: icons[section.folder.id] ?? FolderIcon,
          children: childrenOf("company", section, path),
        })
      ),
  ];
  return {
    id: "brain-look",
    title: t`Brain`,
    icon: BrainIcon,
    home: (lead, title) => (
      <UnmarkedLink search={{}} to="/brain-look">
        {lead}
        {title}
      </UnmarkedLink>
    ),
    back: { label: t`Back`, link: <WayOut outside={outside} /> },
    navLabel: t`The Brain's pages`,
    groups: [
      {
        id: "island",
        rows: [
          {
            id: "island",
            label: t({ message: "Island", context: "the Brain drawn as land" }),
            icon: MountainIcon,
            render: (
              <Link
                activeOptions={{ exact: true }}
                search={{ view: "island" }}
                to="/brain-look"
              />
            ),
            current: whole,
          },
        ],
      },
      ...(company === undefined
        ? []
        : [
            {
              id: "company",
              rows: [],
              content: (
                <Shelf
                  home={company.folder}
                  items={sections}
                  path={onShelf(path, "company")}
                  scope="company"
                />
              ),
            },
          ]),
      ...(personal === undefined
        ? []
        : [
            {
              id: "personal",
              rows: [],
              content: (
                <Shelf
                  home={personal.folder}
                  items={(personal.folders ?? own.slice(1)).map((folder) =>
                    nodeOf("personal", folder, { icon: LockIcon })
                  )}
                  path={onShelf(own, "personal")}
                  scope="personal"
                />
              ),
            },
          ]),
      {
        id: "more",
        rows: [
          ...(sources === undefined
            ? []
            : [
                {
                  id: SOURCES,
                  label: sources.folder.title,
                  icon: InboxIcon,
                  quiet: true,
                  render: (
                    <Link
                      activeOptions={{ exact: true }}
                      search={{ folder: SOURCES }}
                      to="/brain-look"
                    />
                  ),
                  current: path[0]?.id === SOURCES,
                },
              ]),
          {
            id: "skills",
            label: t({ message: "Skills", context: "the Brain's skills page" }),
            icon: ZapIcon,
            quiet: true,
            render: <Link to="/brain/skills" />,
          },
        ],
      },
    ],
  };
};
