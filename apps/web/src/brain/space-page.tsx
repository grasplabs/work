import type { Workspace } from "@grasp-os/shared/brain";
import { Button } from "@grasp-os/ui/components/button";
import {
  FileDocIcon,
  Icon,
  PencilIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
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
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { AppLogo } from "../connections/app-logo.tsx";
import { formatDay } from "../format.ts";
import { PageCrumbs } from "../frame/page-crumbs.tsx";
import { TEAM_FOLDER } from "./brain-atlas.ts";
import type { BrainSpace } from "./brain-atlas.ts";
import { BrainViewSwitch } from "./brain-view-switch.tsx";
import type { Brain, Note } from "./brain.ts";
import { OrganizeSpacesDialog } from "./organize-spaces-dialog.tsx";

const styles = stylex.create({
  inner: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "56rem",
    marginInline: "auto",
    paddingBlockEnd: space["16"],
    display: "flex",
    flexDirection: "column",
    gap: space["7"],
  },
  headWrap: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
  },
  head: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: space["4"],
  },
  headText: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    minWidth: 0,
  },
  title: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.headingLg,
    lineHeight: font.headingLgLine,
    fontWeight: font.weightSemibold,
    letterSpacing: "-0.02em",
    color: colors.foreground,
  },
  subtitle: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  headActions: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    flexShrink: 0,
  },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
  },
  sectionLabel: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightSemibold,
    textTransform: "uppercase",
    letterSpacing: "0.05em",
    color: colors.mutedForeground,
  },
  chipRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["2"],
  },
  teamChip: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: {
      default: colors.card,
      ":hover": { default: null, [media.hover]: colors.muted },
    },
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    textDecoration: "none",
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  chipIcon: {
    display: "inline-flex",
    color: colors.mutedForeground,
  },
  chipCount: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
    fontWeight: font.weightNormal,
  },
  docList: {
    display: "flex",
    flexDirection: "column",
    borderTopWidth: size.hairline,
    borderTopStyle: "solid",
    borderTopColor: colors.border,
  },
  docRow: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["3"],
    paddingInline: space["2"],
    borderBottomWidth: size.hairline,
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
    borderRadius: radius.md,
    cornerShape: radius.shape,
    textDecoration: "none",
    color: colors.foreground,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.muted },
    },
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  docIcon: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  docText: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  docTitle: {
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  docSummary: {
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  docTag: {
    flexShrink: 0,
    maxWidth: "11rem",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    paddingBlock: "2px",
    paddingInline: space["2"],
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  docDate: {
    flexShrink: 0,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  toolPill: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    paddingBlock: space["1"],
    paddingInline: space["3"],
    borderRadius: radius.full,
    backgroundColor: {
      default: colors.card,
      ":hover": { default: null, [media.hover]: colors.muted },
    },
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    textDecoration: "none",
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  empty: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  assign: { alignSelf: "flex-start" },
});

const latestDateOf = (note: Note): string => {
  let latest = "";
  for (const event of note.timeline) {
    if (event.date > latest) {
      latest = event.date;
    }
  }
  return latest;
};

/**
 * Notion-style Space page: shows teams in the space, scannable pages &
 * playbooks, tools used by those teams, and a 1-click switch to the space's
 * visual connection map.
 */
export const SpacePage = ({
  space: region,
  brain,
  workspace,
  canOrganize,
  onOpenMap,
}: {
  space: BrainSpace;
  brain: Brain;
  workspace: Workspace;
  canOrganize: boolean;
  onOpenMap: () => void;
}) => {
  const { t } = useLingui();
  const [organizeOpen, setOrganizeOpen] = useState(false);

  const visibleNotes = region.notes.filter(
    (note) => note.kind !== "gap" && note.kind !== "channel"
  );
  const teamNotes = visibleNotes.filter((note) => note.kind === "team");
  const teamById = new Map(teamNotes.map((team) => [team.id, team]));
  const pages = visibleNotes.filter((note) => note.kind !== "team");

  const pageCountByTeam = new Map<string, number>();
  for (const note of pages) {
    const teamId = note.path[0] === TEAM_FOLDER ? note.path[1] : undefined;
    if (teamId !== undefined) {
      pageCountByTeam.set(teamId, (pageCountByTeam.get(teamId) ?? 0) + 1);
    }
  }

  const teamIds = new Set(teamNotes.map((team) => team.id));
  const usedTools =
    teamIds.size === 0
      ? []
      : workspace.tools
          .filter((tool) => tool.teamIds.some((id) => teamIds.has(id)))
          .filter((tool) => brain.notes.some((note) => note.id === tool.id));

  const subtitleParts: string[] = [];
  if (region.does !== "") {
    subtitleParts.push(region.does);
  }
  if (teamNotes.length > 0) {
    subtitleParts.push(
      plural(teamNotes.length, { one: "# team", other: "# teams" })
    );
  }
  subtitleParts.push(
    plural(visibleNotes.length, { one: "# page", other: "# pages" })
  );

  const showOrganize = canOrganize && region.group !== undefined;

  return (
    <div {...stylex.props(styles.inner)}>
      <div {...stylex.props(styles.headWrap)}>
        <PageCrumbs crumbs={[{ label: t`Brain`, to: "/brain" }]} />
        <header {...stylex.props(styles.head)}>
          <div {...stylex.props(styles.headText)}>
            <h1 {...stylex.props(styles.title)}>{region.name}</h1>
            <p {...stylex.props(styles.subtitle)}>
              {subtitleParts.join(" · ")}
            </p>
          </div>
          <div {...stylex.props(styles.headActions)}>
            {showOrganize ? (
              <Button
                onClick={() => {
                  setOrganizeOpen(true);
                }}
                size="sm"
                variant="ghost"
              >
                <Icon icon={PencilIcon} />
                {t`Organize`}
              </Button>
            ) : null}
            <BrainViewSwitch
              browseLabel={t`Pages`}
              mapLabel={t`Map`}
              mode="browse"
              onSelect={(next) => {
                if (next === "map") {
                  onOpenMap();
                }
              }}
            />
          </div>
        </header>
      </div>

      {region.group !== undefined && teamNotes.length === 0 ? (
        <section {...stylex.props(styles.section)}>
          <h2 {...stylex.props(styles.sectionLabel)}>
            {t`Teams in this space`}
          </h2>
          <p {...stylex.props(styles.empty)}>
            {t`No teams in this space yet.`}
          </p>
          {showOrganize ? (
            <Button
              onClick={() => {
                setOrganizeOpen(true);
              }}
              size="sm"
              style={styles.assign}
              variant="outline"
            >
              {t`Assign teams`}
            </Button>
          ) : null}
        </section>
      ) : null}

      {teamNotes.length > 0 ? (
        <section {...stylex.props(styles.section)}>
          <h2 {...stylex.props(styles.sectionLabel)}>
            {t`Teams in this space`}
          </h2>
          <div {...stylex.props(styles.chipRow)}>
            {teamNotes.map((team) => {
              const count = pageCountByTeam.get(team.id) ?? 0;
              return (
                <Link
                  key={team.id}
                  params={{ noteId: team.id }}
                  to="/brain/$noteId"
                  {...stylex.props(styles.teamChip, focusRing)}
                >
                  <span aria-hidden="true" {...stylex.props(styles.chipIcon)}>
                    <Icon icon={UsersIcon} />
                  </span>
                  <span>{team.title}</span>
                  {count > 0 ? (
                    <span {...stylex.props(styles.chipCount)}>
                      {plural(count, { one: "# page", other: "# pages" })}
                    </span>
                  ) : null}
                </Link>
              );
            })}
          </div>
        </section>
      ) : null}

      <section {...stylex.props(styles.section)}>
        <h2 {...stylex.props(styles.sectionLabel)}>
          {teamNotes.length > 0 ? t`Pages & playbooks` : t`Pages`}
        </h2>
        {pages.length === 0 ? (
          <p {...stylex.props(styles.empty)}>
            {t`No pages in this space yet.`}
          </p>
        ) : (
          <div {...stylex.props(styles.docList)}>
            {pages.map((note) => {
              const teamId =
                note.path[0] === TEAM_FOLDER ? note.path[1] : undefined;
              const team =
                teamId === undefined ? undefined : teamById.get(teamId);
              const updated = latestDateOf(note);
              return (
                <Link
                  key={note.id}
                  params={{ noteId: note.id }}
                  to="/brain/$noteId"
                  {...stylex.props(styles.docRow, focusRing)}
                >
                  <span aria-hidden="true" {...stylex.props(styles.docIcon)}>
                    <Icon icon={FileDocIcon} />
                  </span>
                  <div {...stylex.props(styles.docText)}>
                    <span {...stylex.props(styles.docTitle)}>{note.title}</span>
                    {note.summary === "" ? null : (
                      <span {...stylex.props(styles.docSummary)}>
                        {note.summary}
                      </span>
                    )}
                  </div>
                  {team === undefined ? null : (
                    <span {...stylex.props(styles.docTag)}>{team.title}</span>
                  )}
                  {updated === "" ? null : (
                    <span {...stylex.props(styles.docDate)}>
                      {formatDay(updated)}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        )}
      </section>

      {usedTools.length > 0 ? (
        <section {...stylex.props(styles.section)}>
          <h2 {...stylex.props(styles.sectionLabel)}>{t`Tools used here`}</h2>
          <div {...stylex.props(styles.chipRow)}>
            {usedTools.map((tool) => (
              <Link
                key={tool.id}
                params={{ noteId: tool.id }}
                to="/brain/$noteId"
                {...stylex.props(styles.toolPill, focusRing)}
              >
                <AppLogo name={tool.name} size="xs" />
                <span>{tool.name}</span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {showOrganize ? (
        <OrganizeSpacesDialog
          onOpenChange={setOrganizeOpen}
          open={organizeOpen}
          workspace={workspace}
        />
      ) : null}
    </div>
  );
};
