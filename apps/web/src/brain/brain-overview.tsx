import type { Workspace } from "@grasp-os/shared/brain";
import {
  AppWindowIcon,
  BuildingIcon,
  FileDocIcon,
  FolderIcon,
  Icon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { formatDay } from "../format.ts";
import { spacePageCount } from "./brain-atlas.ts";
import type { Atlas, AtlasRegion } from "./brain-atlas.ts";
import type { Brain, Note } from "./brain.ts";

const styles = stylex.create({
  scroll: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
  },
  inner: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "56rem",
    marginInline: "auto",
    paddingBlockStart: `calc(${size.appShellBar} + ${space["3"]})`,
    paddingBlockEnd: space["24"],
    paddingInline: { default: space["8"], [media.maxSm]: space["4"] },
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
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
  switch: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    padding: "3px",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
    flexShrink: 0,
  },
  switchItem: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    height: size.controlXs,
    paddingInline: space["3"],
    borderWidth: 0,
    borderRadius: radius.md,
    cornerShape: radius.shape,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
    },
    backgroundColor: "transparent",
    cursor: "pointer",
    textDecoration: "none",
    transitionProperty: "color, background-color, box-shadow",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  switchActive: {
    backgroundColor: colors.card,
    color: colors.foreground,
    fontWeight: font.weightSemibold,
    boxShadow: shadow.sm,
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
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [media.maxSm]: "minmax(0, 1fr)",
    },
    gap: space["3"],
  },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    paddingBlock: space["4"],
    paddingInline: space["4"],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: {
      default: colors.card,
      ":hover": { default: null, [media.hover]: colors.muted },
    },
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
    textDecoration: "none",
    color: colors.foreground,
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  cardTop: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
  },
  cardTitleRow: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    color: colors.mutedForeground,
  },
  cardTitle: {
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightSemibold,
    color: colors.foreground,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  cardCount: {
    flexShrink: 0,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  cardMeta: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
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
  docTitle: {
    flex: 1,
    minWidth: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  docTag: {
    flexShrink: 0,
    maxWidth: "12rem",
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

const noteSpaceLabel = (
  note: Note,
  home: AtlasRegion["id"] | undefined,
  regionName: ReadonlyMap<AtlasRegion["id"], string>,
  toolsLabel: string
): string | undefined => {
  if (note.kind === "tool" || note.kind === "app") {
    return toolsLabel;
  }
  return home === undefined ? undefined : regionName.get(home);
};

const recentlyUpdated = (brain: Brain): Note[] =>
  brain.notes
    .filter(
      (note) =>
        note.kind !== "gap" &&
        note.kind !== "channel" &&
        note.kind !== "company" &&
        note.kind !== "source"
    )
    .toSorted((a, b) => latestDateOf(b).localeCompare(latestDateOf(a)))
    .slice(0, 8);

/** Segmented view switch shared between Overview/Pages and 3D Map/Map views. */
export const BrainViewSwitch = ({
  mode,
  browseLabel,
  mapLabel,
  onSelect,
}: {
  mode: "browse" | "map";
  browseLabel: string;
  mapLabel: string;
  onSelect: (next: "browse" | "map") => void;
}) => (
  <div role="tablist" {...stylex.props(styles.switch)}>
    <button
      aria-selected={mode === "browse"}
      onClick={() => {
        onSelect("browse");
      }}
      role="tab"
      type="button"
      {...stylex.props(
        styles.switchItem,
        mode === "browse" && styles.switchActive,
        focusRing
      )}
    >
      {browseLabel}
    </button>
    <button
      aria-selected={mode === "map"}
      onClick={() => {
        onSelect("map");
      }}
      role="tab"
      type="button"
      {...stylex.props(
        styles.switchItem,
        mode === "map" && styles.switchActive,
        focusRing
      )}
    >
      {mapLabel}
    </button>
  </div>
);

const SpaceCard = ({ region }: { region: AtlasRegion }) => {
  const count = spacePageCount(region);
  const icon = region.id === "frontal" ? BuildingIcon : UsersIcon;
  return (
    <Link
      search={{ region: region.id }}
      to="/brain"
      {...stylex.props(styles.card, focusRing)}
    >
      <div {...stylex.props(styles.cardTop)}>
        <div {...stylex.props(styles.cardTitleRow)}>
          <Icon icon={icon} />
          <span {...stylex.props(styles.cardTitle)}>{region.name}</span>
        </div>
        <span {...stylex.props(styles.cardCount)}>
          {plural(count, { one: "# page", other: "# pages" })}
        </span>
      </div>
      <p {...stylex.props(styles.cardMeta)}>{region.does}</p>
    </Link>
  );
};

/**
 * Notion-style Brain landing overview: company knowledge organized cleanly by
 * Spaces, Tools & Systems, Sources, and Recently updated pages — with a 1-click
 * switch into the full-bleed 3D Brain Map.
 */
export const BrainOverview = ({
  atlas,
  brain,
  workspace,
  onOpenMap,
}: {
  atlas: Atlas;
  brain: Brain;
  workspace: Workspace;
  onOpenMap: () => void;
}) => {
  const { t } = useLingui();
  const spaces = atlas.regions.filter(
    (region) => region.id !== "stem" && region.name !== ""
  );
  const tools = brain.notes.filter(
    (note) => note.kind === "tool" || note.kind === "app"
  );
  const sources = brain.notes.filter((note) => note.kind === "source");
  const knowledgeCount = brain.notes.filter(
    (note) =>
      note.kind !== "gap" &&
      note.kind !== "channel" &&
      note.kind !== "company" &&
      note.kind !== "source"
  ).length;
  const totalSpaces = spaces.length + (tools.length > 0 ? 1 : 0);
  const recent = recentlyUpdated(brain);
  const regionName = new Map(
    atlas.regions.map((region) => [region.id, region.name])
  );
  const toolPreview = tools
    .slice(0, 4)
    .map((tool) => tool.title)
    .join(", ");

  const spacesLabel = plural(totalSpaces, {
    one: "# space",
    other: "# spaces",
  });
  const pagesLabel = plural(knowledgeCount, {
    one: "# knowledge page",
    other: "# knowledge pages",
  });
  const sourcesLabel = plural(sources.length, {
    one: "# source",
    other: "# sources",
  });

  return (
    <div {...stylex.props(styles.scroll)}>
      <div {...stylex.props(styles.inner)}>
        <header {...stylex.props(styles.head)}>
          <div {...stylex.props(styles.headText)}>
            <h1 {...stylex.props(styles.title)}>
              {workspace.company.name || t`Company Knowledge`}
            </h1>
            <p {...stylex.props(styles.subtitle)}>
              {`${spacesLabel} · ${pagesLabel} · ${sourcesLabel}`}
            </p>
          </div>
          <BrainViewSwitch
            browseLabel={t`Overview`}
            mapLabel={t`3D Map`}
            mode="browse"
            onSelect={(next) => {
              if (next === "map") {
                onOpenMap();
              }
            }}
          />
        </header>

        <section {...stylex.props(styles.section)}>
          <h2 {...stylex.props(styles.sectionLabel)}>{t`Spaces`}</h2>
          <div {...stylex.props(styles.grid)}>
            {spaces.map((region) => (
              <SpaceCard key={region.id} region={region} />
            ))}
            {tools.length > 0 ? (
              <Link
                params={{ sectionId: "tools" }}
                to="/brain/sections/$sectionId"
                {...stylex.props(styles.card, focusRing)}
              >
                <div {...stylex.props(styles.cardTop)}>
                  <div {...stylex.props(styles.cardTitleRow)}>
                    <Icon icon={AppWindowIcon} />
                    <span {...stylex.props(styles.cardTitle)}>
                      {t`Tools & Systems`}
                    </span>
                  </div>
                  <span {...stylex.props(styles.cardCount)}>
                    {plural(tools.length, { one: "# tool", other: "# tools" })}
                  </span>
                </div>
                <p {...stylex.props(styles.cardMeta)}>
                  {toolPreview || t`Applications and systems across teams`}
                </p>
              </Link>
            ) : null}
            {sources.length > 0 ? (
              <Link
                to="/brain/sources"
                {...stylex.props(styles.card, focusRing)}
              >
                <div {...stylex.props(styles.cardTop)}>
                  <div {...stylex.props(styles.cardTitleRow)}>
                    <Icon icon={FolderIcon} />
                    <span
                      {...stylex.props(styles.cardTitle)}
                    >{t`Sources`}</span>
                  </div>
                  <span {...stylex.props(styles.cardCount)}>
                    {plural(sources.length, {
                      one: "# source",
                      other: "# sources",
                    })}
                  </span>
                </div>
                <p {...stylex.props(styles.cardMeta)}>
                  {t`Conversations, documents, and connected feeds`}
                </p>
              </Link>
            ) : null}
          </div>
        </section>

        {recent.length > 0 ? (
          <section {...stylex.props(styles.section)}>
            <h2 {...stylex.props(styles.sectionLabel)}>
              {t`Recently updated`}
            </h2>
            <div {...stylex.props(styles.docList)}>
              {recent.map((note) => {
                const home = atlas.home.get(note.id);
                const spaceLabel = noteSpaceLabel(
                  note,
                  home,
                  regionName,
                  t`Tools & Systems`
                );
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
                    <span {...stylex.props(styles.docTitle)}>{note.title}</span>
                    {spaceLabel === undefined ? null : (
                      <span {...stylex.props(styles.docTag)}>{spaceLabel}</span>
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
          </section>
        ) : null}
      </div>
    </div>
  );
};
