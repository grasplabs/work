import { isAdmin } from "@grasp-os/shared/roles";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import { Text } from "@grasp-os/ui/components/text";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  CatchBoundary,
  createFileRoute,
  Link,
  useNavigate,
  useRouteContext,
  useRouter,
} from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { ComponentProps } from "react";

import { atlasOf, isWaiting } from "../brain/brain-atlas.ts";
import type { Atlas, AtlasRegion, RegionId } from "../brain/brain-atlas.ts";
import { countRows, inCompanyOrder, TOOLS } from "../brain/brain-counts.ts";
import type { Lighting, Place } from "../brain/brain-counts.ts";
import { useBrainData } from "../brain/brain-data.ts";
import { BrainDrawing } from "../brain/brain-drawing.tsx";
import { DrawingLegend } from "../brain/brain-legend.tsx";
import { brainMarks } from "../brain/brain-marks.ts";
import type { RegionMarks } from "../brain/brain-marks.ts";
import { useLessMotion } from "../brain/less-motion.ts";
import { isRegion } from "../brain/region-id.ts";
import { RegionList } from "../brain/region-list.tsx";
import { noteLinkIn, RegionView, shownInOrder } from "../brain/region-view.tsx";
import { useBrainThinking } from "../brain/thinking/brain-thinking.ts";
import type { Thought } from "../brain/thinking/shapes.ts";
import { useChatLayout } from "../chat/chat-layout.ts";
import type { ChatLayout } from "../chat/chat-layout.ts";
import { reportError } from "../error-reports.ts";

// The brain's own address: the whole brain as a still drawing with the
// list of its regions beside it, or one region from inside, the brain a
// small plate beside it and a chosen note's preview under the plate (the
// product owner's decisions 1 to 3). The prototype's chat at its foot is
// the app's own chat here (chat/global-chat.tsx), the same on every page;
// the page lays itself out above the room its bar needs. While Grasp
// answers in it and shows its thinking, the brain plays it as a dive over
// the page (brain/thinking/*), which is fetched and drawn only then: at
// rest the page asks for no frame and runs no timer. "See it in the brain"
// plays an answer's thinking again (`?think=`).

/** What the dive keeps clear, in pixels: a little along the top, and the chat's bar along the bottom. */
const CLEAR = { top: 12, bottom: 64 };

/** The view in the address: a region, a note chosen in it, and an answer's thinking to play again. */
interface BrainView {
  region?: RegionId;
  note?: string;
}

/** A value of the address that reads as text. */
const textOf = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** The view in the address: only what reads as one; and an answer's thinking to play again. */
const validateSearch = (
  search: Record<string, unknown>
): BrainView & { think?: string } => {
  const note = textOf(search.note);
  const think = textOf(search.think);
  return {
    ...(isRegion(search.region) ? { region: search.region } : {}),
    ...(note === undefined ? {} : { note }),
    ...(think === undefined ? {} : { think }),
  };
};

/** A view as the address writes it: only what it has. */
const searchOf = (view: BrainView): BrainView => ({
  ...(view.region === undefined ? {} : { region: view.region }),
  ...(view.note === undefined ? {} : { note: view.note }),
});

/**
 * What the address shows: a region the company fills, and a note chosen in it. A note alone, as a
 * note's own page sends it ("Show in the brain"), opens its region with it chosen; one in no region
 * (a tool, a question) shows the whole brain.
 */
const viewOf = (
  search: BrainView,
  atlas: Atlas
): { region?: AtlasRegion; note?: string } => {
  const { note } = search;
  const id =
    search.region ?? (note === undefined ? undefined : atlas.home.get(note));
  const region = inCompanyOrder(atlas).find((each) => each.id === id);
  if (region === undefined) {
    return {};
  }
  return note !== undefined && atlas.home.get(note) === region.id
    ? { region, note }
    : { region };
};

/** How far in from the end the panels first set a floating window, in pixels (frame/panels/floating.ts). */
const floatingInset = 12;

/**
 * While Grasp thinks, its shape keeps clear of the chat floating over the
 * page, where the answer is written beside it: as wide as the chat, and as
 * far in from the end as it was moved. Open beside the page, the chat
 * narrows the page itself, so there is nothing to keep clear of.
 */
const diveClearOf = ({
  open,
  placement,
  width,
  position,
}: ChatLayout): number =>
  open && placement === "floating" ? width + (position?.x ?? floatingInset) : 0;

/** Back from a thinking: to the part it is about, or the whole brain. */
const aboutView = (region: RegionId | undefined): BrainView =>
  region === undefined ? {} : { region };

/** One step out: from a note to its region, from a region to the whole brain. */
const stepOut = (view: BrainView): BrainView | undefined => {
  if (view.note !== undefined) {
    return { region: view.region };
  }
  return view.region === undefined ? undefined : {};
};

/** The next of `order` from `current`, or the one before, round and round; from none, the first or the last. */
const stepIn = <T,>(
  order: readonly T[],
  current: T | undefined,
  forward: boolean
): T | undefined => {
  const at = current === undefined ? -1 : order.indexOf(current);
  const from = at === -1 && !forward ? order.length : at;
  return order[(from + (forward ? 1 : -1) + order.length) % order.length];
};

/** Whether a key was meant for what is typed in, or for the browser. */
const keyIsElsewhere = (event: KeyboardEvent): boolean => {
  const typing =
    event.target instanceof Element &&
    event.target.closest('input, textarea, [contenteditable="true"]') !== null;
  return typing || event.metaKey || event.ctrlKey || event.altKey;
};

/** What lit the place lit: an arrow, the pointer or the focus. */
type LitBy = "keys" | "pointer" | "focus";

const ARROWS = new Set(["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"]);
/** Inside a region, Home and End go to its first and last note. */
const ENDS = new Set(["Home", "End"]);

/** Enter on a button or a link is that one's own. */
const keyOnControl = (event: KeyboardEvent): boolean =>
  event.target instanceof Element && event.target.closest("button, a") !== null;

/** The link of a region's note a key was pressed on (region-view.tsx). */
const noteLinkOf = (event: KeyboardEvent): HTMLElement | undefined =>
  (event.target instanceof Element
    ? event.target.closest<HTMLElement>("[data-note-link]")
    : null) ?? undefined;

/** Whether focus is on the page itself, on nothing in it. */
const onPage = (target: EventTarget | null): boolean =>
  target === null ||
  target === document.body ||
  target === document.documentElement;

/**
 * Whether a key is the Brain page's own: pressed on the page itself or in the page (`page`), not
 * handled already, and neither typed nor a shortcut. Escape that closes a dialog or a menu over the
 * page, or Enter on a menu's item, is that one's, never the brain's.
 */
const keyIsOurs = (event: KeyboardEvent, page: Element | null): boolean => {
  const { target } = event;
  const inPage =
    onPage(target) ||
    (target instanceof Node && page?.contains(target) === true);
  return inPage && !event.defaultPrevented && !keyIsElsewhere(event);
};

/** Whether a key moves through what the page holds: the arrows; inside a region also Home and End. */
const isMove = (key: string, inRegion: boolean): boolean =>
  ARROWS.has(key) || (inRegion && ENDS.has(key));

/**
 * Seen whole, the arrows are the page's only while focus is on the page itself or on the drawing,
 * and on no control: in the list or on a control they are that one's own. Inside a region they are
 * the page's only in the column of its notes, on its name and its notes' links, which they move
 * focus between; anywhere else, in the preview say, they scroll.
 */
const arrowIsElsewhere = (event: KeyboardEvent, inRegion: boolean): boolean => {
  const { target } = event;
  if (inRegion) {
    return !(
      target instanceof Element &&
      target.closest("[data-region-notes]") !== null &&
      (noteLinkOf(event) !== undefined || !keyOnControl(event))
    );
  }
  if (keyOnControl(event)) {
    return true;
  }
  if (!(target instanceof Element) || onPage(target)) {
    return false;
  }
  return target.closest("[data-brain-map]") === null;
};

/**
 * Grasp's thinking as a dive over the page (brain/thinking/dive.tsx), with the brain's dots it is
 * drawn in, fetched the first time there is a thought to show: the still page never loads it.
 */
const ThinkingDive = lazy(async () => {
  const [{ ThinkingDive: dive }, { brainCloudReady }] = await Promise.all([
    import("../brain/thinking/dive.tsx"),
    import("../brain/thinking/brain-cloud.ts"),
  ]);
  await brainCloudReady();
  return { default: dive };
});

/**
 * Grasp's thinking as a dive over the page. One that fails to load or draw is reported once, by
 * `onFail`, and the page leaves it out from then on.
 */
const DiveOver = ({
  onFail,
  ...dive
}: ComponentProps<typeof ThinkingDive> & {
  onFail: (error: unknown) => void;
}) => (
  <CatchBoundary
    errorComponent={() => null}
    getResetKey={() => "dive"}
    onCatch={onFail}
  >
    <Suspense fallback={null}>
      <ThinkingDive {...dive} />
    </Suspense>
  </CatchBoundary>
);

/**
 * The thinking the dive shows, none once it failed; whether it is fetched and drawn, from the first
 * thought on (before that nothing of it is); and its failing, reported once.
 */
const useDive = ({ thought }: { thought?: Thought }) => {
  const [failed, setFailed] = useState(false);
  const [dove, setDove] = useState(false);
  const shown = failed ? undefined : thought;
  if (!dove && shown !== undefined) {
    setDove(true);
  }
  return {
    thought: shown,
    dove,
    failed,
    fail: (error: unknown) => {
      setFailed(true);
      void reportError("render", error);
    },
  };
};

/** Narrower than this, the list stands under the brain rather than beside it. */
const NARROW = "@container brain-whole (width < 60rem)";

const page = stylex.create({
  // The page; the dive is drawn over it while Grasp thinks.
  whole: {
    containerName: "brain-whole",
    containerType: "inline-size",
    position: "relative",
    display: "flex",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 0,
  },
  // The brain and the list: beside each other, each in a column of its own that stops above the
  // chat's bar; or on a narrow page the list under the brain, the page scrolling down to it.
  parts: {
    display: "flex",
    flexDirection: { default: "row", [NARROW]: "column" },
    overflowY: { default: null, [NARROW]: "auto" },
    gap: space["6"],
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
  },
  // The legend, the drawing filling the rest, and what it could not draw one by one.
  column: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    flexGrow: 1,
    flexShrink: { default: 1, [NARROW]: 0 },
    flexBasis: { default: 0, [NARROW]: "26rem" },
    minWidth: 0,
    minHeight: 0,
  },
  // Beside the brain a column of its own with a hairline before it, scrolling by itself; under it, as
  // long as its rows.
  list: {
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    flexShrink: 0,
    boxSizing: "border-box",
    width: { default: "28rem", [NARROW]: "100%" },
    overflowY: { default: "auto", [NARROW]: "visible" },
    paddingInlineStart: { default: space["6"], [NARROW]: 0 },
    paddingBlockStart: { default: 0, [NARROW]: space["4"] },
    // Its last row scrolls clear of what may stand over the chat's bar, taller than the room kept for it (a notice that no AI provider is connected).
    paddingBlockEnd: space["16"],
    borderStyle: "solid",
    borderColor: colors.border,
    borderWidth: 0,
    borderInlineStartWidth: { default: size.hairline, [NARROW]: 0 },
    borderBlockStartWidth: { default: 0, [NARROW]: size.hairline },
  },
  notice: { display: "flex", flexDirection: "column", gap: space["3"] },
  noticeAction: { alignSelf: "flex-start" },
});

/** A brain nobody has been heard in yet: what is missing, and the one thing that fills it, an interview. */
const NearlyEmpty = ({ teams, admin }: { teams: number; admin: boolean }) => (
  <Card padding="default" variant="outline">
    <div {...stylex.props(page.notice)}>
      <Text size="sm" weight="medium">
        <Trans>The brain fills as people are heard.</Trans>
      </Text>
      <Text size="sm">
        {teams === 0 ? (
          <Trans>
            No team is on the staff list yet, and nobody has been heard.
          </Trans>
        ) : (
          <Plural
            one="# team is on the staff list. Nobody in it has been heard yet."
            other="# teams are on the staff list. Nobody in them has been heard yet."
            value={teams}
          />
        )}
      </Text>
      {admin ? (
        <Button asChild size="sm" style={page.noticeAction}>
          <Link to="/settings/interviews">
            <Trans>Invite a team lead to an interview</Trans>
          </Link>
        </Button>
      ) : (
        <Text color="muted" size="sm">
          <Trans>
            An admin starts it by inviting a team lead to an interview.
          </Trans>
        </Text>
      )}
    </div>
  </Card>
);

/** The regions drawn as a sample, as they hold more than they have room for: said in words under the drawing. */
const Sampled = ({ marks, atlas }: { marks: RegionMarks[]; atlas: Atlas }) => {
  const { t } = useLingui();
  const sampled = marks.filter((each) => each.drawn < each.total);
  return sampled.map((each) => {
    const name =
      atlas.regions.find((region) => region.id === each.region)?.name ?? "";
    // What came in counts no sources in the list, only its questions still open: its sources are
    // all on the Sources page. What it draws a sample of may be either.
    return (
      <Text color="muted" key={each.region} size="xs">
        {each.region === "stem"
          ? t`${name} holds more than the drawing has room for, so it draws a sample of it. Sources lists every source, and the list of regions counts its questions still open.`
          : t`${name} holds more than the drawing has room for, so it draws a sample of it. The list of regions counts it all.`}
      </Text>
    );
  });
};

/**
 * The whole brain, a still drawing, with the list of its regions beside it; or a region from inside.
 * The keys: seen whole, the arrows light the regions in the list's order and Enter goes into the one
 * lit; inside a region, the arrows choose its notes in the page's order and Enter opens the one
 * chosen; Escape steps out.
 */
const BrainPage = () => {
  const { t } = useLingui();
  const chatLayout = useChatLayout();
  const { workspace: ws, brain } = useBrainData();
  const { identity } = useRouteContext({ from: "/_shell" });
  const admin = isAdmin(identity.role);
  const search = Route.useSearch();
  const navigate = useNavigate({ from: "/brain/" });
  const router = useRouter();
  const reduce = useLessMotion();
  // Grasp's thinking, played over the page; none once the dive failed to load or draw.
  const atlas = atlasOf(ws, brain);
  const thinking = useBrainThinking({
    ws,
    brain,
    atlas,
    think: search.think,
    still: reduce,
  });
  const { thought, dove, failed: diveFailed, fail } = useDive(thinking);
  const marks = brainMarks(atlas);
  const { region, note } = viewOf(search, atlas);
  const view: BrainView = { region: region?.id, note };
  const notes = new Map(brain.notes.map((each) => [each.id, each]));
  // The regions in the list's order, which the keys step through on the whole brain.
  const order = inCompanyOrder(atlas).map((each) => each.id);
  // Seen whole, one place is lit on the drawing and in the list, and Enter goes into it: the one the
  // last event named, an arrow, the pointer or the focus coming onto a region or a row. Letting go
  // of it clears it only where what lit it lets go. Going into a region leaves nothing lit.
  const [lit, setLit] = useState<{ place: Place; by: LitBy }>();
  const [litIn, setLitIn] = useState(region?.id);
  if (litIn !== region?.id) {
    setLitIn(region?.id);
    setLit(undefined);
  }
  const litPlace = region === undefined ? lit?.place : undefined;
  const light: Lighting = (place, by, on) => {
    setLit((before) => {
      if (on) {
        return { place, by };
      }
      return before?.place === place && before.by === by ? undefined : before;
    });
  };

  // Going anywhere in the brain puts the picture of an answer's thinking away. A step that only lets
  // go of the note chosen takes its place in the history, as choosing one does.
  const go = (next: BrainView, replace = false) => {
    thinking.putAway();
    void navigate({ search: searchOf(next), replace });
  };
  const goInto = (id: RegionId) => {
    go({ region: id });
  };
  const hrefOf = (id: RegionId): string =>
    router.buildLocation({ to: "/brain", search: { region: id } }).href;
  const open = (noteId: string) => {
    void navigate({ to: "/brain/$noteId", params: { noteId } });
  };
  // A note of the region chosen by its link's focus: in place of the address, as the page's place.
  const choose = (noteId: string) => {
    if (region !== undefined && noteId !== note) {
      thinking.putAway();
      void navigate({
        search: searchOf({ region: region.id, note: noteId }),
        replace: true,
      });
    }
  };
  // Out of a region, focus goes to its row in the list, the keys' way back in.
  const was = useRef(region?.id);
  const inRegion = region?.id;
  useEffect(() => {
    const left = was.current;
    was.current = inRegion;
    if (inRegion === undefined && left !== undefined) {
      document
        .querySelector<HTMLElement>(`a[data-row-target][data-region="${left}"]`)
        ?.focus();
    }
  }, [inRegion]);

  // Enter goes into what is lit, or opens the note chosen.
  const enter = () => {
    if (litPlace === TOOLS) {
      void navigate({
        to: "/brain/sections/$sectionId",
        params: { sectionId: TOOLS },
      });
    } else if (litPlace !== undefined) {
      goInto(litPlace);
    } else if (note !== undefined) {
      open(note);
    }
  };

  // Right and Down both mean the next note and Left and Up the one before, in the page's order: a
  // grid of tiles is gone through row by row, not by where a tile stands above another.
  const arrow = (forward: boolean, onNote: string | undefined) => {
    if (region === undefined) {
      // From none lit (or the tools), forward is the first region and back the last.
      const next = stepIn(
        order,
        litPlace === TOOLS ? undefined : litPlace,
        forward
      );
      if (next !== undefined) {
        setLit({ place: next, by: "keys" });
      }
      return;
    }
    // Inside a region the arrows move focus from note link to note link; focus chooses.
    const from = onNote ?? note;
    const next = stepIn(shownInOrder(region), from, forward);
    if (next !== undefined) {
      noteLinkIn(document, next)?.focus();
    }
  };
  // Home and End inside a region: its first note and its last.
  const toEnd = (last: boolean) => {
    const notesInOrder = region === undefined ? [] : shownInOrder(region);
    const to = last ? notesInOrder.at(-1) : notesInOrder[0];
    if (to !== undefined) {
      noteLinkIn(document, to)?.focus();
    }
  };
  const move = (key: string, onNote: string | undefined) => {
    if (ENDS.has(key)) {
      toEnd(key === "End");
    } else {
      arrow(key === "ArrowRight" || key === "ArrowDown", onNote);
    }
  };
  // Escape steps out: of a thinking to what it is about, of a note to its region, of a region to
  // the whole brain.
  const escape = () => {
    const out =
      thought === undefined ? stepOut(view) : aboutView(thinking.about);
    if (out !== undefined) {
      go(out, thought === undefined && view.note !== undefined);
    }
  };
  // Enter on a note's link opens the note, which the link has chosen already.
  const enterOn = (event: KeyboardEvent, onNote: string | undefined) => {
    if (onNote !== undefined) {
      event.preventDefault();
      open(onNote);
    } else if (!keyOnControl(event)) {
      enter();
    }
  };

  const own = useRef<HTMLDivElement>(null);
  const onKey = (event: KeyboardEvent) => {
    if (!keyIsOurs(event, own.current)) {
      return;
    }
    const within = region !== undefined;
    const onNote = within ? noteLinkOf(event)?.dataset.noteLink : undefined;
    if (event.key === "Escape") {
      escape();
    } else if (event.key === "Enter") {
      enterOn(event, onNote);
    } else if (
      isMove(event.key, within) &&
      thought === undefined &&
      !arrowIsElsewhere(event, within)
    ) {
      event.preventDefault();
      move(event.key, onNote);
    }
  };
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  });

  const company = brain.notes.find((each) => each.kind === "company");
  const teams = brain.notes.filter((each) => each.kind === "team");
  const heard = teams.some((each) => !isWaiting(each));
  return (
    <div ref={own} {...stylex.props(page.whole)}>
      {region === undefined ? (
        <div {...stylex.props(page.parts)}>
          <div {...stylex.props(page.column)}>
            <DrawingLegend />
            <BrainDrawing
              atlas={atlas}
              hrefOf={hrefOf}
              label={t`A drawing of the brain's regions, one mark for each note in them. The list beside it counts them.`}
              marks={marks}
              onGo={goInto}
              onLight={light}
              {...(litPlace === undefined || litPlace === TOOLS
                ? {}
                : { lit: litPlace })}
            />
            <Sampled atlas={atlas} marks={marks} />
          </div>
          {/* The regions counted, beside the brain or under it. */}
          <div {...stylex.props(page.list)}>
            {heard ? null : <NearlyEmpty admin={admin} teams={teams.length} />}
            <RegionList
              lit={litPlace}
              onLight={light}
              rows={countRows(atlas)}
              title={company?.title ?? ""}
            />
          </div>
        </div>
      ) : (
        <RegionView
          admin={admin}
          atlas={atlas}
          chosen={region.notes.find((each) => each.id === note)}
          hrefOf={hrefOf}
          key={region.id}
          marks={marks}
          notes={notes}
          onChoose={choose}
          onGo={goInto}
          region={region}
        />
      )}
      {/*
        Grasp's thinking: a dive into the brain over the page, in one place whether the page shows
        the whole brain or a region, from the first thought on. One that fails to load or draw is
        reported once and not tried again until the page is loaded anew; the page stays as it is,
        its keys its own again.
      */}
      {dove && !diveFailed ? (
        <DiveOver
          clear={{ ...CLEAR, right: diveClearOf(chatLayout) }}
          onFail={fail}
          onOpen={open}
          still={reduce}
          thought={thought}
        />
      ) : null}
    </div>
  );
};

export const Route = createFileRoute("/_shell/brain/")({
  validateSearch,
  component: BrainPage,
});
