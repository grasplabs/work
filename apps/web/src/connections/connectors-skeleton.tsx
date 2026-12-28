import { catalogGroups } from "@grasp-os/shared/connect-names";
import { isAdmin } from "@grasp-os/shared/roles";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { font, media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouteContext, useSearch } from "@tanstack/react-router";

import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { CalmPage } from "../frame/calm-page.tsx";
import { useSkeletonReveal } from "../frame/delayed-skeleton.ts";
import { PillTabs } from "../frame/pill-tabs.tsx";
import { runStyles } from "./connector-row-styles.ts";
import { groupLabel } from "./groups.ts";
import {
  AddButton,
  BackToAll,
  RequestButton,
  useOverviewTabs,
} from "./overview-head.tsx";
import { overviewStyles } from "./overview-styles.ts";

// The Connectors page and an app's own page before they arrive: what is
// known already as it will stand (the overview's title, search, button and
// pills), and the rest in the loaded page's own boxes, so nothing moves.

const styles = stylex.create({
  // A connector's 40px mark, then its name and its one line.
  mark: { width: size.avatarDefault, height: size.avatarDefault },
  name: { width: "8rem", maxWidth: "100%" },
  line: { width: "16rem", maxWidth: "100%" },
  // A section's title, and the line Recommended has under it.
  heading: { width: "7rem" },
  note: { width: "min(100%, 22rem)" },
  // An app's own page, as ConnectorLayout lays it
  // (connections/connector-page/layout.tsx): one centred 46rem column, its head
  // on the page's ground.
  app: {
    display: "grid",
    gap: space["8"],
    width: "100%",
    maxWidth: "46rem",
    marginInline: "auto",
    minWidth: 0,
  },
  appHead: {
    display: "grid",
    gridTemplateColumns: {
      default: "auto minmax(0, 1fr) auto",
      [media.maxSm]: "auto minmax(0, 1fr)",
    },
    columnGap: space["4"],
    rowGap: space["4"],
    alignItems: "center",
  },
  appMark: { width: size.avatarLg, height: size.avatarLg },
  appWords: { display: "grid", gap: space["1"], minWidth: 0 },
  appName: { width: "9rem", maxWidth: "100%", height: font.headingMdLine },
  appAction: {
    width: "7rem",
    height: size.controlSm,
    gridColumn: { default: "auto", [media.maxSm]: "1 / -1" },
  },
  // Its three questions (connector-hero.tsx), each a line of small words in
  // its pane, 12px apart, 32px of the hero's ground over and under them.
  hero: {
    height: `calc(3 * (${font.textSmLine} + 2 * ${space["3"]}) + 2 * ${space["3"]} + 2 * ${space["8"]})`,
  },
  text: { display: "grid" },
  last: { width: "60%" },
});

/** One run of connectors waiting: its title, its line where it has one, and its rows. */
const WaitingRun = ({ rows, note }: { rows: number; note: boolean }) => (
  <div {...stylex.props(runStyles.section)}>
    <div {...stylex.props(runStyles.head)}>
      <Skeleton size="default" style={styles.heading} />
      {note ? <Skeleton style={styles.note} /> : null}
    </div>
    <div {...stylex.props(runStyles.room)}>
      <div {...stylex.props(runStyles.grid)}>
        {Array.from({ length: rows }, (_, index) => (
          <span
            key={index}
            {...stylex.props(runStyles.open, runStyles.openFull)}
          >
            <Skeleton style={styles.mark} variant="rectangular" />
            <span {...stylex.props(runStyles.words)}>
              <Skeleton style={styles.name} />
              <Skeleton style={styles.line} />
            </span>
          </span>
        ))}
      </div>
    </div>
  </div>
);

/** The runs waiting: on the overview what is connected, Recommended and a kind; else the one run it is narrowed to. */
const WaitingRuns = ({ overview }: { overview: boolean }) => {
  const { t } = useLingui();
  return (
    <output
      aria-busy="true"
      aria-label={t`Loading connectors`}
      {...stylex.props(overviewStyles.lists, useSkeletonReveal())}
    >
      {overview ? (
        <>
          <WaitingRun note={false} rows={2} />
          <WaitingRun note rows={4} />
          <WaitingRun note={false} rows={6} />
        </>
      ) : (
        <WaitingRun note={false} rows={8} />
      )}
    </output>
  );
};

const noop = (): void => {
  // The pills stand in place while the page loads.
};

/** The overview, waiting under its own head. */
export const ConnectorsSkeleton = () => {
  const { t, i18n } = useLingui();
  const { identity } = useRouteContext({ from: "/_shell" });
  const { group, q, show } = useSearch({ from: "/_shell/connectors/" });
  const tabs = useOverviewTabs();
  const kind = catalogGroups.find((each) => each === group);
  const runs = (
    <WaitingRuns
      overview={kind === undefined && q === undefined && show === undefined}
    />
  );
  return (
    <CalmPage>
      <div {...stylex.props(overviewStyles.column)}>
        <PageHeader
          style={calmPageStyles.heading}
          // As they will stand, and nothing to press until there is something to search.
          actions={
            <div
              aria-hidden="true"
              inert
              {...stylex.props(overviewStyles.actions)}
            >
              <InputGroup style={overviewStyles.search}>
                <InputGroupAddon>
                  <Icon icon={SearchIcon} />
                </InputGroupAddon>
                <InputGroupInput
                  aria-label={t`Search connectors`}
                  defaultValue={q ?? ""}
                  disabled
                  placeholder={t`Search connectors`}
                  type="search"
                />
              </InputGroup>
              {isAdmin(identity.role) ? <AddButton /> : <RequestButton />}
            </div>
          }
          breadcrumb={kind === undefined ? undefined : <BackToAll />}
          size="sm"
          title={kind === undefined ? t`Connectors` : i18n._(groupLabel[kind])}
        />
        {kind === undefined ? (
          <div aria-hidden="true" inert>
            <PillTabs
              label={t`Which connectors`}
              onChange={noop}
              style={overviewStyles.tabs}
              tabs={tabs}
              value={show ?? "all"}
            >
              {runs}
            </PillTabs>
          </div>
        ) : (
          runs
        )}
      </div>
    </CalmPage>
  );
};

/**
 * An app's own page, waiting: its mark, name and line with its action at the
 * end, then what to ask of it and what it is for. Shown at once when the
 * router switches to pending, since no heading is known before the read.
 */
export const ConnectorSkeleton = () => {
  const { t } = useLingui();
  return (
    <CalmPage>
      <output
        aria-busy="true"
        aria-label={t`Loading the app`}
        {...stylex.props(styles.app)}
      >
        <div {...stylex.props(styles.appHead)}>
          <Skeleton style={styles.appMark} variant="rectangular" />
          <div {...stylex.props(styles.appWords)}>
            <Skeleton size="lg" style={styles.appName} />
            <Skeleton style={styles.line} />
          </div>
          <Skeleton style={styles.appAction} variant="rectangular" />
        </div>
        <Skeleton style={styles.hero} variant="rectangular" />
        <div {...stylex.props(styles.text)}>
          <Skeleton size="default" />
          <Skeleton size="default" style={styles.last} />
        </div>
      </output>
    </CalmPage>
  );
};
