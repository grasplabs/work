import type { AppOverview, AppReach } from "@grasp-os/shared/apps";
import { canBuild } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  Icon,
  LayoutGridIcon,
  ListIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { CalmPage } from "../frame/calm-page.tsx";
import { PillTabs } from "../frame/pill-tabs.tsx";
import { statusOf } from "./app-status.tsx";
import { AppTiles } from "./app-tiles.tsx";
import { useAppsView, usePinnedApps } from "./kept-apps.ts";

// The Apps page: every App the person can open. Its title, and at its end
// the search and, for who builds, New app (the New app workspace). Under
// it the views as soft pills, by how the person reaches each App
// (`AppOverview.reach`): their own, shared with them, the company's, and
// all; at that row's end, the filter by where an App stands and the switch
// between a grid of tiles and a list (app-tiles.tsx). Pinned Apps first,
// then the newest. With nothing to show, the same page says so in one line
// where the Apps would stand: a new account, a view or a search with none.

// The header's end under 40rem of it, as the Connectors page's: the search
// takes what New app leaves.
const PHONE = "@container page-header (width < 40rem)";

const styles = stylex.create({
  actions: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    width: { default: "auto", [PHONE]: "100cqi" },
  },
  search: {
    width: { default: "16rem", [PHONE]: "auto" },
    flexGrow: { default: 0, [PHONE]: 1 },
    flexShrink: { default: 0, [PHONE]: 1 },
    flexBasis: { default: "auto", [PHONE]: 0 },
    minWidth: 0,
  },
  bar: { marginBlockEnd: space[4] },
  tools: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space[2],
    flexShrink: 0,
  },
  none: {
    margin: 0,
    paddingBlock: space[16],
    textAlign: "center",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
});

/** Who looks at the Apps: what they may make and change follows from it. */
export type Viewer = Pick<Identity, "role" | "userId">;

/** The views, in order: the person's own, shared with them, the company's, all. */
type AppsTab = AppReach | "all";
const TABS: readonly AppsTab[] = ["mine", "shared", "company", "all"];

/** Where an App stands, as the filter offers it, or every App. */
type Standing = "any" | "live" | "draft" | "archived";
const STANDINGS: readonly Standing[] = ["any", "live", "draft", "archived"];
const standingOf = (value: unknown): Standing | undefined =>
  STANDINGS.find((each) => each === value);

/** The Apps pinned first, in the order pinned, then the newest first. */
const ordered = (
  apps: readonly AppOverview[],
  pinned: readonly string[]
): AppOverview[] => {
  const rank = (id: string): number => {
    const at = pinned.indexOf(id);
    return at === -1 ? pinned.length : at;
  };
  return apps.toSorted(
    (one, other) =>
      rank(one.app.id) - rank(other.app.id) ||
      other.app.createdAt.localeCompare(one.app.createdAt)
  );
};

/** The filter by where an App stands: a round button and its menu. */
const StandingFilter = ({
  value,
  onChange,
}: {
  value: Standing;
  onChange: (value: Standing) => void;
}) => {
  const { t } = useLingui();
  const words: Record<Standing, string> = {
    any: t`Any status`,
    live: t({ message: "Published", context: "an App's status" }),
    draft: t`Draft`,
    archived: t({ message: "Archived", context: "an App put away" }),
  };
  const filtered = words[value];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={value === "any" ? t`Filter` : t`Filter: ${filtered}`}
          size="icon-sm"
          variant={value === "any" ? "ghost" : "secondary"}
        >
          <Icon icon={SlidersHorizontalIcon} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          onValueChange={(chosen: unknown) => {
            onChange(standingOf(chosen) ?? "any");
          }}
          value={value}
        >
          <DropdownMenuLabel>{t`Show`}</DropdownMenuLabel>
          {STANDINGS.map((each) => (
            <DropdownMenuRadioItem closeOnSelect key={each} value={each}>
              {words[each]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/**
 * The Apps page's body: `listed`, as core lists them for `viewer`; New app
 * for who builds.
 */
export const AppsOverview = ({
  listed,
  viewer,
}: {
  listed: readonly AppOverview[];
  viewer: Viewer;
}) => {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const [standing, setStanding] = useState<Standing>("any");
  const [revision, setRevision] = useState(0);
  const nextScope = () => {
    setRevision((count) => count + 1);
  };
  const { pinned, togglePin } = usePinnedApps(viewer.userId);
  const { view, choose } = useAppsView(viewer.userId);
  const builds = canBuild(viewer.role);
  const apps = ordered(listed, pinned);
  const reached = (tab: AppsTab) =>
    tab === "all" ? apps : apps.filter(({ reach }) => reach === tab);
  // The first view with Apps in it is shown first.
  const [tab, setTab] = useState<AppsTab>(
    () => TABS.find((each) => reached(each).length > 0) ?? "mine"
  );
  const asked = query.trim();
  const needle = asked.toLocaleLowerCase();
  const found = reached(tab).filter(
    ({ app }) => needle === "" || app.name.toLocaleLowerCase().includes(needle)
  );
  const shown = found.filter(
    ({ app }) => standing === "any" || statusOf(app) === standing
  );
  const tabName: Record<AppsTab, string> = {
    mine: t`My apps`,
    shared: t`Shared apps`,
    company: t`Company apps`,
    all: t`All apps`,
  };
  const none: Record<AppsTab, string> = {
    mine: t`You have no apps of your own yet.`,
    shared: t`No one has shared an app with you yet.`,
    company: t`Your company has no apps here yet.`,
    all: t`There are no apps yet.`,
  };
  // Said of what is true: no app by that name here at all, or apps by that
  // name the filter leaves out, or apps the filter leaves out.
  let empty = none[tab];
  if (asked !== "" && found.length === 0) {
    empty = t`No app here is called “${asked}”.`;
  } else if (asked !== "") {
    empty = t`The filter hides apps named “${asked}”: choose Any status.`;
  } else if (standing !== "any" && found.length > 0) {
    empty = t`No app here matches this filter.`;
  }
  return (
    <CalmPage>
      <PageHeader
        actions={
          <div {...stylex.props(styles.actions)}>
            <InputGroup style={styles.search}>
              <InputGroupAddon>
                <Icon icon={SearchIcon} />
              </InputGroupAddon>
              <InputGroupInput
                aria-label={t`Search apps`}
                onValueChange={(value: string) => {
                  setQuery(value);
                  nextScope();
                }}
                placeholder={t`Search`}
                type="search"
                value={query}
              />
            </InputGroup>
            {builds ? (
              <Button asChild variant="default">
                <Link to="/apps/new">
                  <Icon icon={PlusIcon} />
                  {t`New app`}
                </Link>
              </Button>
            ) : null}
          </div>
        }
        style={calmPageStyles.heading}
        title={t`Apps`}
      />
      <PillTabs
        label={t`Which apps`}
        onChange={(next) => {
          setTab(next);
          nextScope();
        }}
        style={styles.bar}
        tabs={TABS.map((each) => ({ value: each, label: tabName[each] }))}
        trailing={
          <div {...stylex.props(styles.tools)}>
            <StandingFilter
              onChange={(next) => {
                setStanding(next);
                nextScope();
              }}
              value={standing}
            />
            <ToggleGroup
              aria-label={t`Show apps as`}
              onValueChange={(value) => {
                const [next] = value;
                if (next === "grid" || next === "list") {
                  choose(next);
                }
              }}
              value={[view]}
            >
              <ToggleGroupItem
                aria-label={t({
                  message: "Grid",
                  context: "apps laid out as tiles",
                })}
                value="grid"
              >
                <Icon icon={LayoutGridIcon} />
              </ToggleGroupItem>
              <ToggleGroupItem
                aria-label={t({
                  message: "List",
                  context: "apps laid out as rows",
                })}
                value="list"
              >
                <Icon icon={ListIcon} />
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
        }
        value={tab}
      >
        <AppTiles
          apps={shown}
          empty={<p {...stylex.props(styles.none)}>{empty}</p>}
          onPin={(app) => {
            togglePin(app);
          }}
          pinned={pinned}
          scope={String(revision)}
          view={view}
          viewer={viewer}
        />
      </PillTabs>
    </CalmPage>
  );
};
