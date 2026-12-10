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
 * The arrows are the page's only while focus is on the page itself or on the drawing, and on no
 * control (a link, the thinking's): in the list, the sidebar or any other widget, and on a control,
 * they are that one's own, as they are once handled. Inside a region they are also the page's on
 * the region's name and on its notes' links, which they move focus between.
 */
const arrowIsElsewhere = (event: KeyboardEvent, inRegion: boolean): boolean => {
  const { target } = event;
  if (event.defaultPrevented) {
    return true;
  }
  if (inRegion && noteLinkOf(event) !== undefined) {
    return false;
  }
  if (keyOnControl(event)) {
    return true;
  }
  if (!(target instanceof Element) || onPage(target)) {
    return false;
  }
  return (
    target.closest(inRegion ? "[data-region-view]" : "[data-brain-map]") ===
    null
  );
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

/** Narrower than this, the list stands under the brain rather than beside it. */
const NARROW = "@container brain-whole (width < 60rem)";

const page = stylex.create({
  // The page; inside a region, the dive is drawn over it while Grasp thinks.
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
  // The legend, the drawing filling the rest, and what it could not draw one by one; the dive over
  // them while Grasp thinks.
  column: {
    position: "relative",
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
    // What came in has no counts in the list: its sources are all on the Sources page.
    return (
      <Text color="muted" key={each.region} size="xs">
        {each.region === "stem"
          ? t`${name} holds more sources than the drawing has room for, so it draws a sample of them. Sources lists them all.`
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
  // Grasp's thinking, played over the page.
  const atlas = atlasOf(ws, brain);
  const thinking = useBrainThinking({
    ws,
    brain,
    atlas,
    think: search.think,
    still: reduce,
  });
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
  // The dive is fetched and drawn from the first thought on; before that, nothing of it is.
  const [dove, setDove] = useState(false);
  if (!dove && thinking.thought !== undefined) {
    setDove(true);
  }

  // Going anywhere in the brain puts the picture of an answer's thinking away.
  const go = (next: BrainView) => {
    thinking.putAway();
    void navigate({ search: searchOf(next) });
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

  const onKey = (event: KeyboardEvent) => {
    if (keyIsElsewhere(event)) {
      return;
    }
    const out =
      thinking.thought === undefined
        ? stepOut(view)
        : aboutView(thinking.about);
    const onNote =
      region === undefined ? undefined : noteLinkOf(event)?.dataset.noteLink;
    if (event.key === "Escape" && out) {
      go(out);
    } else if (event.key === "Enter" && onNote !== undefined) {
      // Enter on a note's link opens the note, which the link has chosen already.
      event.preventDefault();
      open(onNote);
    } else if (event.key === "Enter" && !keyOnControl(event)) {
      enter();
    } else if (
      ARROWS.has(event.key) &&
      thinking.thought === undefined &&
      !arrowIsElsewhere(event, region !== undefined)
    ) {
      event.preventDefault();
      arrow(event.key === "ArrowRight" || event.key === "ArrowDown", onNote);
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
  // Grasp's thinking: a dive into the brain over the drawing, or over the region, which rests under it.
  // A dive that fails to load or draw leaves the page as it is, without the dive.
  const dive = dove ? (
    <CatchBoundary
      errorComponent={() => null}
      getResetKey={() => "dive"}
      onCatch={(error) => {
        void reportError("render", error);
      }}
    >
      <Suspense fallback={null}>
        <ThinkingDive
          clear={{ ...CLEAR, right: diveClearOf(chatLayout) }}
          onOpen={open}
          still={reduce}
          thought={thinking.thought}
        />
      </Suspense>
    </CatchBoundary>
  ) : null;
  return (
    <div {...stylex.props(page.whole)}>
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
            {dive}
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
        <>
          <RegionView
            admin={admin}
            atlas={atlas}
            chosen={note === undefined ? undefined : notes.get(note)}
            hrefOf={hrefOf}
            key={region.id}
            marks={marks}
            notes={notes}
            onChoose={choose}
            onGo={goInto}
            region={region}
          />
          {dive}
        </>
      )}
    </div>
  );
};

export const Route = createFileRoute("/_shell/brain/")({
  validateSearch,
  component: BrainPage,
});
