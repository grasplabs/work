// Ported from grasplabs/ui Draft (src/components/draft/day.tsx); to move into
// Damsko. Its tokens are mapped to Damsko's and its parts are Damsko's.
// DraftDay: the day around an event draft, small (inside the draft folder; not exported until a
// second part needs it). The hours down the side, one lane per person with their face and name,
// their busy time as a quiet hatch, and the event as one block across every lane. The day's date
// is the when row's (event.tsx), not said twice. An event past midnight runs to the day's foot,
// the window reaching the hour after it ends. Where the
// event meets someone's busy time the block says "Conflicts" in words, never by colour alone.

import { TriangleAlertIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { Pill } from "../pill.tsx";
import type { DraftPerson } from "./draft.tsx";
import { DraftFace, draftKeys, useDraftWords } from "./draft.tsx";

/** A stretch of busy time, ISO start and end. */
export interface DraftBusy {
  start: string;
  end: string;
}

/** A lane: a person and their busy time that day. */
export interface DraftLane {
  person: DraftPerson;
  busy?: readonly DraftBusy[];
}

const HOUR = 3_600_000;
/** The draft's own narrow width (draft.tsx): its body's inset is space-3 there. */
const NARROW = "@container draft (width < 30rem)";

/** The day's own measures: an hour's height, the hours' scale, a busy hatch. */
const DRAFT_HOUR = "4rem";
// Wide enough for a 12-hour clock ("10:00 AM") on one line.
const DRAFT_SCALE = "4.5rem";
const DRAFT_HATCH = "6px";

const styles = stylex.create({
  // Flush with the card's sides, between two hairlines: part of the draft, never a card inside it.
  root: {
    display: "grid",
    minWidth: 0,
    margin: 0,
    marginInline: {
      default: `calc(-1 * ${space["4"]})`,
      [NARROW]: `calc(-1 * ${space["3"]})`,
    },
    // First in the fields, the bar's own hairline is its top edge.
    borderBlockStartWidth: { default: size.hairline, ":first-child": 0 },
    borderBlockEndWidth: size.hairline,
    borderBlockStyle: "solid",
    borderBlockColor: colors.border,
    overflow: "clip",
  },
  grid: {
    display: "grid",
    minWidth: 0,
  },
  lanes: (count: number) => ({
    gridTemplateColumns: `${DRAFT_SCALE} repeat(${count}, minmax(0, 1fr))`,
  }),
  // A lane's head: the person's face and name, on the lane's centre.
  laneHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: space["1"],
    minWidth: 0,
    paddingBlock: space["1"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.foreground,
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  laneName: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  corner: {
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  // The hours: the scale, the lanes and the event's layer share one area.
  hours: {
    position: "relative",
    gridColumn: "1 / -1",
    display: "grid",
    gridTemplateColumns: "subgrid",
  },
  tall: (hours: number) => ({ height: `calc(${DRAFT_HOUR} * ${hours})` }),
  scale: { position: "relative" },
  tick: {
    position: "absolute",
    insetInlineEnd: space["2"],
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    transform: "translateY(-50%)",
    fontVariantNumeric: "tabular-nums",
  },
  // The first and the last hour stay inside the day, at its top and its foot.
  tickFirst: { transform: "none" },
  tickLast: { transform: "translateY(-100%)" },
  at: (fraction: number) => ({ top: `calc(${DRAFT_HOUR} * ${fraction})` }),
  lane: {
    position: "relative",
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  // An hour's line across the lanes.
  rule: {
    position: "absolute",
    insetInline: 0,
    height: 0,
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  // Busy time: quiet, the sign for "not free": a faint hatch of the line's colour on the soft
  // fill, inset from the lane's sides (Ruben, 18 November: the dense dots looked bad). The event
  // stays the one thing that stands out.
  busy: {
    position: "absolute",
    insetInline: space["1"],
    borderRadius: radius.sm,
    backgroundColor: { default: colors.muted, [media.forcedColors]: "Canvas" },
    backgroundImage: `repeating-linear-gradient(135deg, ${colors.border} 0 ${size.hairline}, transparent ${size.hairline} ${DRAFT_HATCH})`,
    outline: { default: "none", [media.forcedColors]: "1px dashed GrayText" },
  },
  span: (top: number, height: number) => ({
    top: `calc(${DRAFT_HOUR} * ${top})`,
    height: `calc(${DRAFT_HOUR} * ${height})`,
  }),
  // The event: one block across every lane, on the soft fill with the ink's edge at its start.
  event: {
    position: "absolute",
    insetInlineStart: `calc(${DRAFT_SCALE} + ${space["1"]})`,
    insetInlineEnd: space["1"],
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: space["2"],
    boxSizing: "border-box",
    minHeight: 0,
    paddingBlock: space["1"],
    paddingInline: space["2"],
    zIndex: 1,
    borderRadius: radius.sm,
    // Opaque: the soft fill over the card's own ground, so no lane's divider or hour shows through.
    backgroundColor: colors.card,
    backgroundImage: `linear-gradient(${colors.muted}, ${colors.muted})`,
    // The ink's mark at its start edge, which turns with the writing (a border, not a shadow).
    borderInlineStartWidth: `calc(${space["1"]} - ${size.hairline})`,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.foreground,
    boxShadow: size.borderStrong,
    overflow: "hidden",
    outline: { default: "none", [media.forcedColors]: "2px solid Highlight" },
  },
  // The title and its time on one line, so half an hour holds them.
  eventWords: {
    display: "flex",
    alignItems: "baseline",
    gap: space["2"],
    minWidth: 0,
    paddingInlineStart: space["1"],
  },
  eventTitle: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightNormal,
    color: colors.foreground,
  },
  eventTime: {
    flexShrink: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  // The event's old slot (a change, EventChangeDraft): a dashed outline under the new block, its
  // time quiet and struck. The new block, opaque, covers it where they meet.
  ghost: {
    position: "absolute",
    insetInlineStart: `calc(${DRAFT_SCALE} + ${space["1"]})`,
    insetInlineEnd: space["1"],
    boxSizing: "border-box",
    paddingBlock: space["1"],
    paddingInline: space["3"],
    borderRadius: radius.sm,
    borderWidth: size.hairline,
    borderStyle: "dashed",
    borderColor: colors.mutedForeground,
    overflow: "hidden",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    textDecorationLine: "line-through",
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  // Where it meets someone's busy time: Damsko's warning status, at the block's end.
  conflicts: { flexShrink: 0 },
});

/** Hours since the window's start, as a fraction of hours. */
const hoursFrom = (from: number, iso: string) =>
  (Date.parse(iso) - from) / HOUR;

/** The most hours the day shows to hold an old slot beside the new: past it, the when row says it. */
const GHOST_HOURS = 8;

/** The calendar day an ISO time falls on, in the zone given ("2026-11-20"). */
const dayOf = (iso: string, timeZone: string | undefined) =>
  new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  }).format(new Date(iso));

/** The old slot, kept beside the new when it is the same day and the two fit a short day. */
const ghostOf = (
  start: string,
  end: string,
  was: DraftBusy | undefined,
  timeZone: string | undefined
) => {
  const span =
    was === undefined
      ? 0
      : Math.max(Date.parse(end), Date.parse(was.end)) -
        Math.min(Date.parse(start), Date.parse(was.start));
  const kept =
    was !== undefined &&
    dayOf(was.start, timeZone) === dayOf(start, timeZone) &&
    span / HOUR <= GHOST_HOURS;
  return kept ? was : undefined;
};

/**
 * The event's day, around it: from the whole hour before it to the whole hour half an hour after.
 * With `was` (a change), the old slot too, as a dashed ghost, when it is the same day.
 */
export const DraftDay = ({
  title,
  start,
  end,
  lanes,
  timeZone,
  was,
}: {
  title: string;
  start: string;
  end: string;
  lanes: readonly DraftLane[];
  timeZone?: string;
  was?: DraftBusy;
}) => {
  const words = useDraftWords("event");
  const frame = useDraftWords("frame");
  const change = useDraftWords("eventChange");
  const ghost = ghostOf(start, end, was, timeZone);
  const first =
    ghost === undefined
      ? Date.parse(start)
      : Math.min(Date.parse(start), Date.parse(ghost.start));
  const last =
    ghost === undefined
      ? Date.parse(end)
      : Math.max(Date.parse(end), Date.parse(ghost.end));
  const from = Math.floor(first / HOUR) * HOUR - HOUR;
  const to = Math.ceil((last + HOUR / 2) / HOUR) * HOUR;
  const hours = Math.round((to - from) / HOUR);
  const top = hoursFrom(from, start);
  const height = hoursFrom(from, end) - top;
  const minutes = Math.round((Date.parse(end) - Date.parse(start)) / 60_000);
  const keys = draftKeys(lanes.map((lane) => lane.person));
  const meets = lanes.some((lane) =>
    (lane.busy ?? []).some(
      (busy) =>
        Date.parse(busy.start) < Date.parse(end) &&
        Date.parse(busy.end) > Date.parse(start)
    )
  );
  return (
    <figure
      aria-label={words.day}
      data-slot="draft-day"
      {...stylex.props(styles.root)}
    >
      <div {...stylex.props(styles.grid, styles.lanes(lanes.length))}>
        <span aria-hidden="true" {...stylex.props(styles.corner)} />
        {lanes.map((lane, index) => (
          <span key={keys[index]} {...stylex.props(styles.laneHead)}>
            <DraftFace person={lane.person} />
            <span {...stylex.props(styles.laneName)}>
              {lane.person.you === true ? frame.you : lane.person.name}
            </span>
          </span>
        ))}
        <div {...stylex.props(styles.hours, styles.tall(hours))}>
          <div aria-hidden="true" {...stylex.props(styles.scale)}>
            {Array.from({ length: hours + 1 }, (_, index) => (
              <p
                key={index}
                {...stylex.props(
                  styles.tick,
                  styles.at(index),
                  index === 0 && styles.tickFirst,
                  index === hours && styles.tickLast
                )}
              >
                {words.time(
                  new Date(from + index * HOUR).toISOString(),
                  timeZone
                )}
              </p>
            ))}
          </div>
          {lanes.map((lane, laneIndex) => {
            const name =
              lane.person.you === true ? frame.you : lane.person.name;
            return (
              <div key={keys[laneIndex]} {...stylex.props(styles.lane)}>
                {Array.from({ length: hours - 1 }, (_, index) => (
                  <span
                    key={index}
                    aria-hidden="true"
                    {...stylex.props(styles.rule, styles.at(index + 1))}
                  />
                ))}
                {(lane.busy ?? []).map((busy, busyIndex) => {
                  const at = Math.max(0, hoursFrom(from, busy.start));
                  const until = Math.min(hours, hoursFrom(from, busy.end));
                  return until <= at ? null : (
                    <span
                      key={`${busy.start}#${busyIndex}`}
                      {...stylex.props(
                        styles.busy,
                        styles.span(at, until - at)
                      )}
                    >
                      <span {...stylex.props(visuallyHidden)}>
                        {words.busy(
                          name,
                          words.time(busy.start, timeZone),
                          words.time(busy.end, timeZone)
                        )}
                      </span>
                    </span>
                  );
                })}
              </div>
            );
          })}
          {ghost === undefined ? null : (
            <div
              data-slot="draft-day-was"
              {...stylex.props(
                styles.ghost,
                styles.span(
                  hoursFrom(from, ghost.start),
                  hoursFrom(from, ghost.end) - hoursFrom(from, ghost.start)
                )
              )}
            >
              <span {...stylex.props(visuallyHidden)}>{`${change.was}: `}</span>
              {words.lasts(
                ghost.start,
                Math.round(
                  (Date.parse(ghost.end) - Date.parse(ghost.start)) / 60_000
                ),
                timeZone
              )}
            </div>
          )}
          <div
            data-slot="draft-day-event"
            {...stylex.props(styles.event, styles.span(top, height))}
          >
            <span {...stylex.props(styles.eventWords)}>
              <span {...stylex.props(styles.eventTitle)}>{title}</span>
              <span {...stylex.props(styles.eventTime)}>
                {words.lasts(start, minutes, timeZone)}
              </span>
            </span>
            {meets ? (
              <Pill
                lead={{ icon: TriangleAlertIcon }}
                size="sm"
                style={styles.conflicts}
                tone="warning"
              >
                {words.conflicts}
              </Pill>
            ) : null}
          </div>
        </div>
      </div>
    </figure>
  );
};
