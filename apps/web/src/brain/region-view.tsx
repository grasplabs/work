import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardDescription,
  CardLink,
  CardTitle,
} from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import type { Atlas, AtlasRegion, RegionId } from "./brain-atlas.ts";
import { isWaiting, TEAM_FOLDER } from "./brain-atlas.ts";
import { openUnder } from "./brain-counts.ts";
import { BrainDrawing } from "./brain-drawing.tsx";
import { DrawingLegend } from "./brain-legend.tsx";
import type { RegionMarks } from "./brain-marks.ts";
import type { Note } from "./brain.ts";
import { NotePreview } from "./note-preview.tsx";
import { Mark, OpenCount, StateLine } from "./region-marks.tsx";

// A region from inside (the product owner's decision 3, a small plate and
// the region unfolded): at the start the brain as a plate about 320 pixels
// wide, the region lit, with the chosen note's preview fixed under it; the
// rest of the page is the region, each team a heading with its work as
// tiles under it, the board's goals under its vision, what came in by the
// way of collecting that brought it. A team nobody has heard yet has a
// band of its own, with the one thing that fills it: an interview.
// Choosing a tile shows its note in the preview; nothing moves to make
// room and nothing is cut off. Its own page opens from the preview.

/** Narrower than this, the plate stands over the region rather than beside it. */
const NARROW = "@container brain-region (width < 44rem)";

const styles = stylex.create({
  // The plate's column and the region's, each scrolling by itself above the chat's bar; on a
  // narrow page one under the other, the page scrolling.
  view: {
    containerName: "brain-region",
    containerType: "inline-size",
    display: "flex",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 0,
  },
  parts: {
    display: "flex",
    flexDirection: { default: "row", [NARROW]: "column" },
    gap: space["6"],
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
    overflowY: { default: null, [NARROW]: "auto" },
  },
  side: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    flexShrink: 0,
    boxSizing: "border-box",
    width: { default: "20rem", [NARROW]: "100%" },
    maxWidth: "100%",
    overflowY: { default: "auto", [NARROW]: "visible" },
    // The preview's foot scrolls clear of what may stand over the chat's bar, as the region's tiles do.
    paddingBlockEnd: space["16"],
  },
  plate: { display: "flex", flexDirection: "column", gap: space["3"] },
  plateHead: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: space["2"],
  },
  region: {
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    overflowY: { default: "auto", [NARROW]: "visible" },
    // Its last tiles scroll clear of what may stand over the chat's bar, taller than the room kept for it.
    paddingBlockEnd: space["16"],
  },
  intro: { display: "flex", flexDirection: "column", gap: space["2"] },
  summary: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: space["3"],
    rowGap: space["1"],
  },
  section: { display: "flex", flexDirection: "column", gap: space["3"] },
  sectionHead: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    columnGap: space["4"],
    rowGap: space["1"],
    paddingBlockEnd: space["2"],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  headName: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  headLink: { color: "inherit", textDecoration: "none" },
  facts: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
  },
  tiles: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(13rem, 1fr))",
    gap: space["3"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  state: {
    display: "inline-flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space["3"],
  },
  band: { display: "flex", flexDirection: "column", gap: space["3"] },
  bandAction: { alignSelf: "flex-start" },
});

/** A team's work, as its tiles stand: by name. */
const workOf = (region: AtlasRegion, teamId: string): Note[] =>
  region.notes
    .filter(
      (note) =>
        note.kind === "candidate" &&
        note.path[0] === TEAM_FOLDER &&
        note.path[1] === teamId
    )
    .toSorted((a, b) => a.title.localeCompare(b.title));

/** The sources a way of collecting brought, as their tiles stand. */
const broughtBy = (region: AtlasRegion, way: Note): Note[] =>
  region.notes.filter(
    (note) => note.kind === "source" && note.path[1] === way.path[1]
  );

/** The notes of a region in the order the page shows them, each heading before its tiles: the order the arrow keys go through. */
export const shownInOrder = (region: AtlasRegion): string[] => {
  if (region.id === "frontal") {
    return [
      ...region.notes.filter((note) => note.kind === "vision"),
      ...region.notes.filter((note) => note.kind === "goal"),
    ].map((note) => note.id);
  }
  if (region.id === "stem") {
    return region.notes
      .filter((note) => note.kind === "channel")
      .flatMap((way) => [way, ...broughtBy(region, way)])
      .map((note) => note.id);
  }
  return (region.group?.teamIds ?? []).flatMap((teamId) =>
    region.notes.some((note) => note.id === teamId)
      ? [teamId, ...workOf(region, teamId).map((note) => note.id)]
      : []
  );
};

/** How many questions still open are about a note itself. */
const openAbout = (atlas: Atlas, noteId: string): number =>
  atlas.open.filter((question) => question.subjects.includes(noteId)).length;

/** A tile: a note of the region, its name as the link that chooses it, its state, its questions. Picked out while it is the one chosen. */
const Tile = ({
  note,
  region,
  chosen,
  atlas,
  stateless = false,
}: {
  note: Note;
  region: RegionId;
  chosen: boolean;
  atlas: Atlas;
  /** A source: it has no state to say. */
  stateless?: boolean;
}) => {
  const open = openAbout(atlas, note.id);
  return (
    <li>
      <CardLink
        asChild
        padding="default"
        variant={chosen ? "default" : "outline"}
      >
        <Link search={{ region, note: note.id }} to="/brain">
          <CardTitle level={3}>{note.title}</CardTitle>
          {stateless && open === 0 ? null : (
            <CardDescription>
              <span {...stylex.props(styles.state)}>
                {stateless ? null : <StateLine note={note} />}
                <OpenCount count={open} />
              </span>
            </CardDescription>
          )}
        </Link>
      </CardLink>
    </li>
  );
};

/** A section of the region: its heading, what it holds, and its tiles. */
const Section = ({
  heading,
  facts,
  children,
}: {
  heading: ReactNode;
  facts?: ReactNode;
  children: ReactNode;
}) => (
  <section {...stylex.props(styles.section)}>
    <div {...stylex.props(styles.sectionHead)}>
      {heading}
      {facts === undefined ? null : (
        <span {...stylex.props(styles.facts)}>{facts}</span>
      )}
    </div>
    {children}
  </section>
);

/** A section's heading: its note's name as the link that chooses it, with its state's mark. */
const SectionHeading = ({
  note,
  region,
  stateless = false,
}: {
  note: Note;
  region: RegionId;
  stateless?: boolean;
}) => (
  <Heading level={2} size="xs">
    <span {...stylex.props(styles.headName)}>
      {stateless ? null : (
        <Mark state={isWaiting(note) ? "waiting" : "known"} />
      )}
      <Link
        search={{ region, note: note.id }}
        to="/brain"
        {...stylex.props(styles.headLink)}
      >
        {note.title}
      </Link>
    </span>
  </Heading>
);

/** The tiles of `notes`, or that there are none yet. */
const Tiles = ({
  notes,
  region,
  chosen,
  atlas,
  stateless = false,
}: {
  notes: Note[];
  region: RegionId;
  chosen: string | undefined;
  atlas: Atlas;
  stateless?: boolean;
}) => {
  if (notes.length === 0) {
    return (
      <Text color="muted" size="sm">
        <Trans>Nothing yet.</Trans>
      </Text>
    );
  }
  return (
    <ul {...stylex.props(styles.tiles)}>
      {notes.map((note) => (
        <Tile
          atlas={atlas}
          chosen={chosen === note.id}
          key={note.id}
          note={note}
          region={region}
          stateless={stateless}
        />
      ))}
    </ul>
  );
};

/** A team nobody has heard yet: its band, and the one thing that fills it, an interview, which an admin sends. */
const Unheard = ({ admin }: { admin: boolean }) => (
  <Card padding="default" variant="outline">
    <div {...stylex.props(styles.band)}>
      <Text size="sm">
        <Trans>Nobody in this team has been heard yet.</Trans>
      </Text>
      {admin ? (
        <Button asChild size="sm" style={styles.bandAction} variant="outline">
          <Link to="/settings/interviews">
            <Trans>Invite them to an interview</Trans>
          </Link>
        </Button>
      ) : (
        <Text color="muted" size="sm">
          <Trans>An admin can invite them to an interview.</Trans>
        </Text>
      )}
    </div>
  </Card>
);

/** A lobe: each team of its group, in the company's order, with its work. */
const Teams = ({
  region,
  atlas,
  chosen,
  admin,
}: {
  region: AtlasRegion;
  atlas: Atlas;
  chosen: string | undefined;
  admin: boolean;
}) => (
  <>
    {(region.group?.teamIds ?? []).map((teamId) => {
      const team = region.notes.find(
        (note) => note.kind === "team" && note.id === teamId
      );
      if (team === undefined) {
        return null;
      }
      const work = workOf(region, teamId);
      return (
        <Section
          facts={
            <>
              <Text color="muted" size="sm">
                <Plural
                  _0="No pieces of work yet"
                  one="# piece of work"
                  other="# pieces of work"
                  value={work.length}
                />
              </Text>
              <OpenCount count={openUnder(atlas, teamId)} />
            </>
          }
          heading={<SectionHeading note={team} region={region.id} />}
          key={teamId}
        >
          {isWaiting(team) ? <Unheard admin={admin} /> : null}
          {isWaiting(team) && work.length === 0 ? null : (
            <Tiles
              atlas={atlas}
              chosen={chosen}
              notes={work}
              region={region.id}
            />
          )}
        </Section>
      );
    })}
  </>
);

/** The board: its vision, and the goals under it. */
const Board = ({
  region,
  atlas,
  chosen,
}: {
  region: AtlasRegion;
  atlas: Atlas;
  chosen: string | undefined;
}) => {
  const vision = region.notes.find((note) => note.kind === "vision");
  const goals = region.notes.filter((note) => note.kind === "goal");
  if (vision === undefined) {
    return null;
  }
  return (
    <Section
      facts={<OpenCount count={openUnder(atlas, vision.id)} />}
      heading={<SectionHeading note={vision} region={region.id} />}
    >
      <Tiles atlas={atlas} chosen={chosen} notes={goals} region={region.id} />
    </Section>
  );
};

/** What came in: each way of collecting, with the sources it brought. Neither has a state. */
const CameIn = ({
  region,
  atlas,
  chosen,
}: {
  region: AtlasRegion;
  atlas: Atlas;
  chosen: string | undefined;
}) => (
  <>
    {region.notes
      .filter((note) => note.kind === "channel")
      .map((way) => {
        const sources = broughtBy(region, way);
        return (
          <Section
            facts={
              <Text color="muted" size="sm">
                <Plural
                  _0="No sources yet"
                  one="# source"
                  other="# sources"
                  value={sources.length}
                />
              </Text>
            }
            heading={<SectionHeading note={way} region={region.id} stateless />}
            key={way.id}
          >
            <Tiles
              atlas={atlas}
              chosen={chosen}
              notes={sources}
              region={region.id}
              stateless
            />
          </Section>
        );
      })}
  </>
);

/** What the region holds, in a line: its teams and work, or its goals, or its sources; and its questions still open. */
const Summary = ({ region }: { region: AtlasRegion }) => {
  const teams = region.notes.filter((note) => note.kind === "team");
  const unheard = teams.filter((note) => isWaiting(note)).length;
  const work = region.notes.filter((note) => note.kind === "candidate").length;
  const goals = region.notes.filter((note) => note.kind === "goal").length;
  const sources = region.notes.filter((note) => note.kind === "source").length;
  return (
    <Text as="div" color="muted" size="sm">
      <span {...stylex.props(styles.summary)}>
        {region.id === "frontal" ? (
          <span>
            <Plural one="# goal" other="# goals" value={goals} />
          </span>
        ) : null}
        {region.id === "stem" ? (
          <span>
            <Plural one="# source" other="# sources" value={sources} />
          </span>
        ) : null}
        {teams.length > 0 ? (
          <>
            <span>
              <Plural one="# team" other="# teams" value={teams.length} />
            </span>
            <span>
              <Plural
                one="# piece of work"
                other="# pieces of work"
                value={work}
              />
            </span>
          </>
        ) : null}
        {unheard > 0 ? (
          <span>
            <Plural
              one="# team not heard yet"
              other="# teams not heard yet"
              value={unheard}
            />
          </span>
        ) : null}
        <span>
          <Plural
            _0="No questions still open"
            one="# question still open"
            other="# questions still open"
            value={region.open.length}
          />
        </span>
      </span>
    </Text>
  );
};

export const RegionView = ({
  atlas,
  region,
  marks,
  chosen,
  notes,
  admin,
  hrefOf,
  onGo,
}: {
  atlas: Atlas;
  region: AtlasRegion;
  marks: RegionMarks[];
  /** The note chosen in the region, shown in the preview. */
  chosen: Note | undefined;
  /** Every note by id, for what a preview names. */
  notes: ReadonlyMap<string, Note>;
  admin: boolean;
  hrefOf: (region: RegionId) => string;
  onGo: (region: RegionId) => void;
}) => {
  const { t } = useLingui();
  const { name } = region;
  const linked =
    chosen === undefined
      ? []
      : atlas.nerves.flatMap((nerve) => {
          if (nerve.a === chosen.id) {
            return [nerve.b];
          }
          return nerve.b === chosen.id ? [nerve.a] : [];
        });
  const elsewhere = [...new Set(linked)].filter(
    (id) => atlas.home.get(id) !== region.id
  );
  return (
    <div {...stylex.props(styles.view)}>
      <div {...stylex.props(styles.parts)}>
        <div {...stylex.props(styles.side)}>
          <Card padding="default">
            <div {...stylex.props(styles.plate)}>
              <div {...stylex.props(styles.plateHead)}>
                <TextLink asChild variant="plain">
                  <Link to="/brain">
                    <Trans>The whole brain</Trans>
                  </Link>
                </TextLink>
              </div>
              <BrainDrawing
                atlas={atlas}
                {...(chosen === undefined
                  ? {}
                  : { chosen: { noteId: chosen.id, to: elsewhere } })}
                hrefOf={hrefOf}
                label={t`The brain, with ${name} lit.`}
                lit={region.id}
                marks={marks}
                onGo={onGo}
                plate
              />
              <DrawingLegend />
            </div>
          </Card>
          <NotePreview
            atlas={atlas}
            elsewhere={elsewhere}
            note={chosen}
            notes={notes}
          />
        </div>
        <div {...stylex.props(styles.region)}>
          <div {...stylex.props(styles.intro)}>
            <Heading level={1} size="lg">
              {region.name}
            </Heading>
            <Summary region={region} />
          </div>
          {region.id === "frontal" ? (
            <Board atlas={atlas} chosen={chosen?.id} region={region} />
          ) : null}
          {region.id === "stem" ? (
            <CameIn atlas={atlas} chosen={chosen?.id} region={region} />
          ) : null}
          {region.group === undefined ? null : (
            <Teams
              admin={admin}
              atlas={atlas}
              chosen={chosen?.id}
              region={region}
            />
          )}
        </div>
      </div>
    </div>
  );
};
