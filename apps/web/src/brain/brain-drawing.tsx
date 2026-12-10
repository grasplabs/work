import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { MouseEvent } from "react";

import type { Atlas, RegionId } from "./brain-atlas.ts";
import { inCompanyOrder } from "./brain-counts.ts";
import type { Lighting } from "./brain-counts.ts";
import type { PlacedMark, RegionMarks } from "./brain-marks.ts";
import { BOX, NAME_PLACES, outlinePath } from "./brain-outline.ts";

// The brain as a still drawing: the six regions with a gap between them,
// one mark for each note (filled is Known, a ring is Still waiting, a tick
// a source, which has no state), an amber diamond for each question still
// open, and, seen whole, each region's name on a line beside the brain.
// Plain SVG that is drawn once and then rests: nothing moves, no frame is
// asked for, no timer runs. Pointing at a region lights it, as pointing at
// its row in the list beside it does, and a click goes into it.
//
// For the keys and a screen reader the list beside the brain is the way in
// to each region: the drawing is one picture, said in one sentence, and
// takes no focus. Inside a region it is a small plate, the region lit, and
// a chosen note ringed with lines to the notes it links to elsewhere.

/** What the drawing says with its marks, from the page: a sentence for a screen reader. */
export interface DrawingProps {
  atlas: Atlas;
  marks: RegionMarks[];
  /** Said for the whole drawing, in place of its marks. */
  label: string;
  /** The region lit: the one the page lights, or on the plate the one you are in. */
  lit?: RegionId;
  /** On the plate: the note chosen, and where its links to other regions run to. */
  chosen?: { noteId: string; to: string[] };
  /** Small, beside a region, its names left out. */
  plate?: boolean;
  /** Where a region's way in leads, and going there. */
  hrefOf: (region: RegionId) => string;
  onGo: (region: RegionId) => void;
  /** Seen whole: the pointer coming onto a region or leaving it. */
  onLight?: Lighting;
}

/** How large a mark of each kind is at a region's spacing, in the drawing's units. */
const sizeOf = (kind: PlacedMark["kind"], pitch: number): number => {
  if (kind === "team") {
    return Math.min(5.5, pitch * 0.3);
  }
  if (kind === "vision") {
    return Math.min(4.6, pitch * 0.26);
  }
  if (kind === "goal") {
    return Math.min(3.2, pitch * 0.19);
  }
  if (kind === "source") {
    return Math.min(2.6, pitch * 0.2);
  }
  return Math.min(3.2, pitch * 0.19);
};

const circle = (x: number, y: number, r: number): string =>
  `M${x - r},${y}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0`;
const square = (x: number, y: number, half: number): string =>
  `M${x - half},${y - half}h${2 * half}v${2 * half}h${-2 * half}z`;
const diamond = (x: number, y: number, half: number): string =>
  `M${x},${y - half}l${half},${half}l${-half},${half}l${-half},${-half}z`;
const tick = (x: number, y: number, half: number): string =>
  `M${x},${y - half}v${2 * half}`;

/** One mark as path data, by its kind's shape: a circle for a team or its work, a square for the board's, a tick for a source. */
const shapeOf = (mark: PlacedMark, pitch: number): string => {
  const size = sizeOf(mark.kind, pitch);
  if (mark.kind === "vision" || mark.kind === "goal") {
    return square(mark.x, mark.y, size);
  }
  return mark.kind === "source"
    ? tick(mark.x, mark.y, size)
    : circle(mark.x, mark.y, size);
};

/** The marks of every region, one path for each look: a few elements however many notes there are. */
const inkOf = (marks: RegionMarks[]) => {
  const known: string[] = [];
  const waiting: string[] = [];
  const sources: string[] = [];
  const open: string[] = [];
  for (const region of marks) {
    for (const mark of region.marks) {
      const shape = shapeOf(mark, region.pitch);
      if (mark.state === "known") {
        known.push(shape);
      } else if (mark.state === "waiting") {
        waiting.push(shape);
      } else {
        sources.push(shape);
      }
    }
    for (const question of region.questions) {
      open.push(
        diamond(question.x, question.y, Math.min(4.4, region.pitch * 0.26))
      );
    }
  }
  return {
    known: known.join(""),
    waiting: waiting.join(""),
    sources: sources.join(""),
    open: open.join(""),
  };
};

/** Where a note's mark stands, in any region. */
const markOf = (
  marks: RegionMarks[],
  noteId: string
): { mark: PlacedMark; pitch: number } | undefined => {
  for (const region of marks) {
    const mark = region.marks.find((each) => each.noteId === noteId);
    if (mark !== undefined) {
      return { mark, pitch: region.pitch };
    }
  }
  return undefined;
};

/** A position in the box, as a share of it. */
const share = (value: number, from: number, span: number): string =>
  `${(((value - from) / span) * 100).toFixed(3)}%`;

/** The room kept either side of the brain for its names, and how wide a name may be in it: room for the longest fixed name in five languages ("Ce qui est arrivé"), and a company's own names wrap within it. */
const NAME_ROOM = "8rem";
const NAME_WIDTH = "7.5rem";

const styles = stylex.create({
  // Seen whole: the brain as large as the room allows, its names in the room kept either side of it.
  whole: {
    containerType: "size",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 0,
  },
  plate: { display: "block", width: "100%" },
  // The box the drawing's units fill: the same shape at every size.
  box: {
    position: "relative",
    // BOX's width and height (brain-outline.ts).
    aspectRatio: "520 / 440",
    flexShrink: 0,
  },
  boxWhole: {
    width: `min(calc(100cqw - 2 * ${NAME_ROOM}), calc(100cqh * 520 / 440))`,
  },
  boxPlate: { width: "100%" },
  svg: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    overflow: "visible",
  },
  region: {
    fill: colors.muted,
    stroke: colors.borderStrongColor,
    strokeWidth: 1.1,
    transitionProperty: {
      default: "fill, stroke",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  regionLit: {
    fill: colors.accent,
    stroke: colors.foreground,
    strokeWidth: 1.6,
  },
  // A region the company does not fill: its outline alone, dashed, to go into nowhere.
  regionEmpty: {
    fill: "none",
    stroke: colors.border,
    strokeDasharray: "4 4",
  },
  way: { cursor: "pointer", outline: "none" },
  leader: { stroke: colors.borderStrongColor, strokeWidth: 1, fill: "none" },
  known: { fill: colors.foreground },
  waiting: {
    fill: colors.background,
    stroke: colors.mutedForeground,
    strokeWidth: 1.2,
  },
  sources: {
    fill: "none",
    stroke: colors.subtleForeground,
    strokeWidth: 1.4,
    strokeLinecap: "round",
  },
  open: { fill: colors.warning },
  // On the plate, the marks of the regions you are not in step back.
  quiet: { opacity: 0.45 },
  chosenRing: { fill: "none", stroke: colors.foreground, strokeWidth: 1.6 },
  linkLine: {
    fill: "none",
    stroke: colors.foreground,
    strokeWidth: 1.2,
    strokeDasharray: "3 3",
  },
  // A name beside the brain, at its line's end: wrapped within the room kept for it, never cut.
  name: {
    position: "absolute",
    maxWidth: NAME_WIDTH,
    width: "max-content",
    translate: "0 -50%",
    paddingBlock: space["1"],
    paddingInline: space["1"],
    borderRadius: radius.sm,
    color: colors.bodyForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textDecoration: "none",
    overflowWrap: "anywhere",
    cursor: "pointer",
    transitionProperty: { default: "color", [media.reducedMotion]: "none" },
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  nameStart: { insetInlineEnd: "100%", textAlign: "end" },
  nameEnd: { insetInlineStart: "100%", textAlign: "start" },
  nameLifted: { color: colors.foreground, fontWeight: font.weightMedium },
  nameAt: (top: string) => ({ top }),
});

/** A plain click, which the page takes as going there; one with a key held, or another button, is the browser's (a new tab). */
const plainClick = (event: MouseEvent): boolean =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

/** The marks of `marks`, a path for each look; `quiet`, stepped back. */
const Ink = ({
  marks,
  quiet = false,
}: {
  marks: RegionMarks[];
  quiet?: boolean;
}) => {
  if (marks.length === 0) {
    return null;
  }
  const ink = inkOf(marks);
  return (
    <g {...stylex.props(quiet && styles.quiet)}>
      <path
        d={ink.sources}
        data-ink="sources"
        {...stylex.props(styles.sources)}
      />
      <path
        d={ink.waiting}
        data-ink="waiting"
        {...stylex.props(styles.waiting)}
      />
      <path d={ink.known} data-ink="known" {...stylex.props(styles.known)} />
      <path d={ink.open} data-ink="open" {...stylex.props(styles.open)} />
    </g>
  );
};

export const BrainDrawing = ({
  atlas,
  marks,
  label,
  lit,
  chosen,
  plate = false,
  hrefOf,
  onGo,
  onLight,
}: DrawingProps) => {
  const named = new Set(inCompanyOrder(atlas).map((region) => region.id));
  // On the plate the regions you are not in step back; seen whole, every region is drawn alike.
  const apart = plate && lit !== undefined;
  const quiet = apart ? marks.filter((each) => each.region !== lit) : [];
  const loud = apart ? marks.filter((each) => each.region === lit) : marks;
  const picked =
    chosen === undefined ? undefined : markOf(marks, chosen.noteId);
  const links =
    picked === undefined || chosen === undefined
      ? []
      : chosen.to.flatMap((noteId) => {
          const other = markOf(marks, noteId);
          return other === undefined ? [] : [other.mark];
        });
  // The way into a region: a link, which the page follows itself; the pointer on it lights it.
  const wayIn = (region: RegionId) => ({
    href: hrefOf(region),
    onClick: (event: MouseEvent) => {
      if (plainClick(event)) {
        event.preventDefault();
        onGo(region);
      }
    },
    ...(onLight === undefined
      ? {}
      : {
          onPointerEnter: () => {
            onLight(region, "pointer", true);
          },
          onPointerLeave: () => {
            onLight(region, "pointer", false);
          },
        }),
  });
  return (
    <figure
      data-brain-map=""
      {...stylex.props(plate ? styles.plate : styles.whole)}
    >
      <div
        {...stylex.props(styles.box, plate ? styles.boxPlate : styles.boxWhole)}
      >
        <svg
          aria-hidden="true"
          focusable="false"
          viewBox={`${BOX.x} ${BOX.y} ${BOX.width} ${BOX.height}`}
          {...stylex.props(styles.svg)}
        >
          {atlas.regions.map((region) =>
            named.has(region.id) ? (
              <a
                key={region.id}
                tabIndex={-1}
                {...wayIn(region.id)}
                {...stylex.props(styles.way)}
              >
                <path
                  d={outlinePath(region.id)}
                  data-region={region.id}
                  {...stylex.props(
                    styles.region,
                    lit === region.id && styles.regionLit
                  )}
                />
              </a>
            ) : (
              <path
                d={outlinePath(region.id)}
                data-region={region.id}
                key={region.id}
                {...stylex.props(styles.region, styles.regionEmpty)}
              />
            )
          )}
          {plate
            ? null
            : atlas.regions
                .filter((region) => named.has(region.id))
                .map((region) => {
                  const place = NAME_PLACES[region.id];
                  const edge =
                    place.side === "start" ? BOX.x : BOX.x + BOX.width;
                  return (
                    <path
                      d={`M${place.anchor.x},${place.anchor.y}L${edge},${place.y}`}
                      key={region.id}
                      {...stylex.props(styles.leader)}
                    />
                  );
                })}
          <Ink marks={quiet} quiet />
          <Ink marks={loud} />
          {picked === undefined ? null : (
            <g>
              {links.map((other) => (
                <path
                  d={`M${picked.mark.x},${picked.mark.y}L${other.x},${other.y}`}
                  key={other.noteId}
                  {...stylex.props(styles.linkLine)}
                />
              ))}
              <path
                d={circle(
                  picked.mark.x,
                  picked.mark.y,
                  sizeOf(picked.mark.kind, picked.pitch) + 3
                )}
                {...stylex.props(styles.chosenRing)}
              />
            </g>
          )}
        </svg>
        {plate ? null : (
          <div aria-hidden="true">
            {inCompanyOrder(atlas).map((region) => {
              const place = NAME_PLACES[region.id];
              return (
                <a
                  data-lifted={lit === region.id ? "" : undefined}
                  key={region.id}
                  tabIndex={-1}
                  {...wayIn(region.id)}
                  {...stylex.props(
                    styles.name,
                    place.side === "start" ? styles.nameStart : styles.nameEnd,
                    styles.nameAt(share(place.y, BOX.y, BOX.height)),
                    lit === region.id && styles.nameLifted
                  )}
                >
                  {region.name}
                </a>
              );
            })}
          </div>
        )}
      </div>
      <figcaption {...stylex.props(visuallyHidden)}>{label}</figcaption>
    </figure>
  );
};
