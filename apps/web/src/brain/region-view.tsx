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
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

import type { Atlas, AtlasRegion, RegionId } from "./brain-atlas.ts";
import { isWaiting, TEAM_FOLDER } from "./brain-atlas.ts";
import { openUnder } from "./brain-counts.ts";
import { BrainDrawing } from "./brain-drawing.tsx";
import { DrawingLegend } from "./brain-legend.tsx";
import type { RegionMarks } from "./brain-marks.ts";
import type { Note } from "./brain.ts";
import { focusIsFree } from "./focus-free.ts";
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
//
// For the keys the headings and tiles are the way through the region, and
// focus is the truth: the note links take focus one at a time (a roving
// focus: only the chosen one, or the first, is in the Tab order), the one
// with focus is the one chosen, the arrows move focus from one to the next
// in the page's order (`shownInOrder`), Home and End to the first and the
// last, and Enter on one opens its note. These keys are the region's only
// in its column (`data-region-notes`): in the preview the arrows scroll.
// Coming into a region, or stepping out of a note, focus goes to the
// region's name; the plate never holds it.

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
  headLink: {
    color: "inherit",
    textDecoration: "none",
    borderRadius: radius.sm,
  },
  // The heading chosen, as a tile chosen is filled: its name underlined.
  headChosen: {
    textDecorationLine: "underline",
    textDecorationThickness: size.lineStrong,
    textUnderlineOffset: space["1"],
  },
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

/** The region's notes as its headings and tiles link them: which one is chosen, which takes focus from Tab, and choosing one. */
interface NoteWays {
  region: RegionId;
  chosen: string | undefined;
  /** The one note link in the Tab order: the chosen, or the first. */
  current: string | undefined;
  choose: (noteId: string) => void;
}

/** A note's link, as a heading's or a tile's: choosing it, in place of the address (the preview's note is the page's place, not a step back). */
const noteLink = (noteId: string, ways: NoteWays) => ({
  "data-note-link": noteId,
  tabIndex: ways.current === noteId ? 0 : -1,
  to: "/brain" as const,
  search: { region: ways.region, note: noteId },
  replace: true,
  onFocus: () => {
    ways.choose(noteId);
  },
});

/** The link of a note in `within`, as `noteLink` marks it. */
export const noteLinkIn = (
  within: ParentNode | null,
  noteId: string
): HTMLElement | undefined =>
  [...(within?.querySelectorAll<HTMLElement>("[data-note-link]") ?? [])].find(
    (link) => link.dataset.noteLink === noteId
  );

/** How many questions still open are about a note itself. */
const openAbout = (atlas: Atlas, noteId: string): number =>
  atlas.open.filter((question) => question.subjects.includes(noteId)).length;

/** A tile: a note of the region, its name as the link that chooses it, its state, its questions. Picked out while it is the one chosen. */
const Tile = ({
  note,
  ways,
  atlas,
  stateless = false,
}: {
  note: Note;
  ways: NoteWays;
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
        variant={ways.chosen === note.id ? "default" : "outline"}
      >
        <Link {...noteLink(note.id, ways)}>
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
  ways,
  stateless = false,
}: {
  note: Note;
  ways: NoteWays;
  stateless?: boolean;
}) => (
  <Heading level={2} size="xs">
    <span {...stylex.props(styles.headName)}>
      {stateless ? null : (
        <Mark state={isWaiting(note) ? "waiting" : "known"} />
      )}
      <Link
        {...noteLink(note.id, ways)}
        {...stylex.props(
          styles.headLink,
          focusRingText,
          ways.chosen === note.id && styles.headChosen
        )}
      >
        {note.title}
      </Link>
    </span>
  </Heading>
);

/** The tiles of `notes`, or that there are none yet. */
const Tiles = ({
  notes,
  ways,
  atlas,
  stateless = false,
}: {
  notes: Note[];
  ways: NoteWays;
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
          key={note.id}
          note={note}
          stateless={stateless}
          ways={ways}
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
  ways,
  admin,
}: {
  region: AtlasRegion;
  atlas: Atlas;
  ways: NoteWays;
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
      const pieces = work.length;
      return (
        <Section
          facts={
            <>
              <Text color="muted" size="sm">
                <Plural
                  _0="No pieces of work yet"
                  one="# piece of work"
                  other="# pieces of work"
                  value={pieces}
                />
              </Text>
              <OpenCount count={openUnder(atlas, teamId)} />
            </>
          }
          heading={<SectionHeading note={team} ways={ways} />}
          key={teamId}
        >
          {isWaiting(team) ? <Unheard admin={admin} /> : null}
          {isWaiting(team) && work.length === 0 ? null : (
            <Tiles atlas={atlas} notes={work} ways={ways} />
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
  ways,
}: {
  region: AtlasRegion;
  atlas: Atlas;
  ways: NoteWays;
}) => {
  const vision = region.notes.find((note) => note.kind === "vision");
  const goals = region.notes.filter((note) => note.kind === "goal");
  if (vision === undefined) {
    return null;
  }
  return (
    <Section
      facts={<OpenCount count={openUnder(atlas, vision.id)} />}
      heading={<SectionHeading note={vision} ways={ways} />}
    >
      <Tiles atlas={atlas} notes={goals} ways={ways} />
    </Section>
  );
};

/** What came in: each way of collecting, with the sources it brought. Neither has a state. */
const CameIn = ({
  region,
  atlas,
  ways,
}: {
  region: AtlasRegion;
  atlas: Atlas;
  ways: NoteWays;
}) => (
  <>
    {region.notes
      .filter((note) => note.kind === "channel")
      .map((way) => {
        const sources = broughtBy(region, way);
        const brought = sources.length;
        return (
          <Section
            facts={
              <Text color="muted" size="sm">
                <Plural
                  _0="No sources yet"
                  one="# source"
                  other="# sources"
                  value={brought}
                />
              </Text>
            }
            heading={<SectionHeading note={way} stateless ways={ways} />}
            key={way.id}
          >
            <Tiles atlas={atlas} notes={sources} stateless ways={ways} />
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
  const named = teams.length;
  const open = region.open.length;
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
              <Plural one="# team" other="# teams" value={named} />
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
            value={open}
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
  covered,
  notes,
  admin,
  hrefOf,
  onGo,
  onChoose,
}: {
  atlas: Atlas;
  region: AtlasRegion;
  marks: RegionMarks[];
  /** The note chosen in the region, shown in the preview. */
  chosen: Note | undefined;
  /** Grasp's thinking shows over the region, which is inert under it. */
  covered: boolean;
  /** Choosing a note of the region: its link has focus. */
  onChoose: (noteId: string) => void;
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
  const ways: NoteWays = {
    region: region.id,
    chosen: chosen?.id,
    current: chosen?.id ?? shownInOrder(region)[0],
    choose: onChoose,
  };
  // Focus follows the note chosen: on its link, in view, or with none chosen on the region's name;
  // each region is drawn anew (the page keys it), so coming into one puts focus on its name. A note
  // chosen by its link's focus has it already. Covered by Grasp's thinking, it waits until that ends.
  const column = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const at = chosen?.id;
  useEffect(() => {
    if (covered || !focusIsFree(column.current?.closest("[data-brain-page]"))) {
      return;
    }
    const link = at === undefined ? undefined : noteLinkIn(column.current, at);
    const target = link ?? heading.current;
    if (target !== null && document.activeElement !== target) {
      target.focus({ preventScroll: true });
    }
    target?.scrollIntoView({ block: "nearest" });
  }, [at, covered]);
  return (
    <div data-region-view="" {...stylex.props(styles.view)}>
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
        <div data-region-notes="" ref={column} {...stylex.props(styles.region)}>
          <div {...stylex.props(styles.intro)}>
            <Heading level={1} ref={heading} size="lg" tabIndex={-1}>
              {region.name}
            </Heading>
            <Summary region={region} />
          </div>
          {region.id === "frontal" ? (
            <Board atlas={atlas} region={region} ways={ways} />
          ) : null}
          {region.id === "stem" ? (
            <CameIn atlas={atlas} region={region} ways={ways} />
          ) : null}
          {region.group === undefined ? null : (
            <Teams admin={admin} atlas={atlas} region={region} ways={ways} />
          )}
        </div>
      </div>
    </div>
  );
};
