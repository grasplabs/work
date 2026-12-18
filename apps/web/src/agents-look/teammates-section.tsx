import type {
  AppShellNavGroup,
  AppShellNavRow,
} from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import {
  BuildingIcon,
  PlusIcon,
  SearchIcon,
  UsersIcon,
  filledMark,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { Link, useMatch } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";

import type { SidebarSection } from "../frame/sidebar.tsx";
import { UnmarkedLink } from "../frame/unmarked-link.tsx";
import { WayOut } from "../frame/way-out.tsx";
import type { Outside } from "../frame/way-out.tsx";
import { inMode } from "./place.ts";
import type { View } from "./place.ts";
import type { TeammatesState } from "./teammates.ts";

// The teammates as a level of Grasp's own sidebar while `/agents-look` is
// open: the Chief of Staff and the person's own, then the pages about
// everyone's. It is part of the frame, so it takes nothing of the page but
// types: what it shows comes with the route (open-teammates.ts).

/** One waits for the person: a small dot, and the words for it. */
const dot: IconData = filledMark([
  [
    "circle",
    { cx: "12", cy: "12", r: "4.5", fill: "currentColor", key: "dot" },
  ],
]);

const unread: TeammatesState = { status: "loading" };
const never = () => () => {
  // Nothing to stop watching.
};

const pages: readonly { view: View; label: string; icon: IconData }[] = [
  { view: "company", label: "Company", icon: BuildingIcon },
  { view: "directory", label: "Directory", icon: SearchIcon },
  { view: "new", label: "New teammate", icon: PlusIcon },
];

export const useTeammatesSection = (
  outside: Outside | undefined
): SidebarSection | undefined => {
  const match = useMatch({ from: "/_shell/agents-look", shouldThrow: false });
  const opened = match?.loaderData;
  const state = useSyncExternalStore(
    opened?.port.subscribe ?? never,
    opened?.port.state ?? (() => unread)
  );
  if (match === undefined || opened === undefined) {
    return undefined;
  }
  const place = match.search;
  const page = state.status === "ready" ? state.page : undefined;
  const own = page?.teammates.filter(({ owner }) => owner === page.you) ?? [];
  const openId =
    place.view === undefined
      ? (place.item ?? own.find(({ chief }) => chief)?.id)
      : undefined;
  const yours: AppShellNavGroup = {
    id: "your-teammates",
    label: "Your teammates",
    rows: own.map((teammate): AppShellNavRow => {
      const { id, name, chief, role, waiting, mood } = teammate;
      return {
        id,
        label: name,
        icon: opened.iconOf(teammate),
        render: (
          <Link
            activeOptions={{ exact: true }}
            search={inMode(place, chief ? {} : { item: id })}
            to="/agents-look"
          />
        ),
        current: id === openId,
        ...(chief ? { detail: role } : {}),
        ...(waiting > 0 && mood !== "paused"
          ? { status: { icon: dot, label: "Needs your yes" } }
          : {}),
      };
    }),
  };
  return {
    id: "teammates",
    title: "Teammates",
    icon: UsersIcon,
    home: (lead, title) => (
      <UnmarkedLink search={inMode(place, {})} to="/agents-look">
        {lead}
        {title}
      </UnmarkedLink>
    ),
    back: { label: "Back", link: <WayOut outside={outside} /> },
    groups: [
      yours,
      {
        id: "all-teammates",
        rows: pages.map(({ view, label, icon }) => ({
          id: view,
          label,
          icon,
          render: (
            <Link
              activeOptions={{ exact: true }}
              search={inMode(place, { view })}
              to="/agents-look"
            />
          ),
          current: place.view === view,
        })),
      },
    ],
    navLabel: "Teammates",
  };
};
